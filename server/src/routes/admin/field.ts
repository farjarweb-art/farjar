import { Router } from 'express';
import type { Prisma, ServiceRequestStatus } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { asyncHandler, badRequest, conflict, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { notify } from '../../services/notifications.service';
import { SR_STATUS_AR, logEvent } from '../../services/siteServices.service';
import { assertVisitAccess } from './inspection';

/**
 * واجهة الفني الميدانية (تابلت/هاتف): زياراته فقط، بلا أسعار أو بيانات مالية (البند 28/2).
 * يسجل: في الطريق، الوصول وبدء الفحص، انتهاء الفحص، أو تعذّر التنفيذ مع السبب.
 */
export const fieldRouter = Router();

const visitSelect = {
  id: true, number: true, ref: true, status: true, statusReason: true, scheduledAt: true, name: true, phone: true, phone2: true, customerId: true,
  area: true, address: true, lat: true, lng: true, propertyType: true, description: true, problemLocation: true, notes: true, adminNotes: true,
  services: true, problems: true, devices: true, urgency: true,
  technician: { select: { id: true, name: true } },
  property: { select: { id: true, code: true, title: true, sizeSqm: true, floors: true, ageYears: true } },
  inspectionReports: { where: { status: { not: 'SUPERSEDED' } }, select: { id: true, number: true, version: true, status: true, completion: true } },
} satisfies Prisma.ServiceRequestSelect;

/** هل هذا الحساب مربوط بسجل فني؟ (لتوضيح سبب عدم ظهور الزيارات) */
fieldRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const all = req.auth!.perms.includes('visits.all') || req.auth!.perms.includes('services.requests');
    const tech = await prisma.technician.findUnique({ where: { userId: req.auth!.sub }, select: { id: true, name: true, active: true } });
    ok(res, { all, linked: Boolean(tech), active: tech?.active ?? false, name: tech?.name ?? null });
  }),
);

fieldRouter.get(
  '/visits',
  asyncHandler(async (req, res) => {
    const { scope } = z.object({ scope: z.enum(['today', 'upcoming', 'done', 'all']).default('upcoming') }).parse(req.query);
    const all = req.auth!.perms.includes('visits.all') || req.auth!.perms.includes('services.requests');
    const tech = await prisma.technician.findUnique({ where: { userId: req.auth!.sub } });
    if (!all && !tech) {
      ok(res, []);
      return;
    }
    const startOfDay = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Amman' }) + 'T00:00:00+03:00');
    const endOfDay = new Date(startOfDay.getTime() + 86400_000);
    const where: Prisma.ServiceRequestWhereInput = {
      deletedAt: null,
      ...(all ? {} : { technicianId: tech!.id }),
      ...(scope === 'today' ? { scheduledAt: { gte: startOfDay, lt: endOfDay } } : {}),
      ...(scope === 'upcoming' ? { status: { notIn: ['CANCELLED', 'CLOSED', 'REPORT_SENT', 'WORK_DONE'] } } : {}),
      ...(scope === 'done' ? { status: { in: ['INSPECTED', 'REPORT_IN_PROGRESS', 'REPORT_IN_REVIEW', 'REPORT_SENT'] } } : {}),
    };
    const rows = await prisma.serviceRequest.findMany({ where, select: visitSelect, orderBy: { scheduledAt: scope === 'done' ? 'desc' : 'asc' }, take: 100 });
    ok(res, rows.map((r) => ({ ...r, statusLabel: SR_STATUS_AR[r.status] })));
  }),
);

fieldRouter.get(
  '/visits/:id',
  asyncHandler(async (req, res) => {
    await assertVisitAccess(req, req.params.id);
    const r = await prisma.serviceRequest.findFirst({ where: { id: req.params.id, deletedAt: null }, select: visitSelect });
    if (!r) throw notFound('الزيارة غير موجودة');
    const templates = await prisma.inspectionTemplate.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, slug: true } });
    ok(res, { ...r, statusLabel: SR_STATUS_AR[r.status], templates });
  }),
);

type FieldStatus = 'EN_ROUTE' | 'VISIT_IN_PROGRESS' | 'INSPECTED' | 'VISIT_FAILED';

/** تنفيذ انتقال حالة الزيارة من الفني (من الأزرار أو من مسح QR العقار) */
async function moveVisit(req: import('express').Request, id: string, status: FieldStatus, note: string): Promise<boolean> {
  const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { id }, include: { inspectionReports: { where: { status: { in: ['DRAFT', 'CHANGES_REQUESTED'] } } } } });
  if (r.status === status) return false;
  if (!NEXT[status].includes(r.status)) throw conflict(`لا يمكن الانتقال من "${SR_STATUS_AR[r.status]}" إلى "${SR_STATUS_AR[status]}"`);
  if (status === 'VISIT_FAILED' && note.length < 3) throw badRequest('اكتب سبب تعذّر تنفيذ الزيارة', { field: 'note' });
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.serviceRequest.update({ where: { id: r.id }, data: { status, statusReason: status === 'VISIT_FAILED' ? note : null } });
    await logEvent(tx, r.id, { kind: 'status', from: r.status, to: status, note: note || undefined, actorId: req.auth!.sub, actorName: req.auth!.name });
    const report = r.inspectionReports[0];
    if (report) {
      if (status === 'VISIT_IN_PROGRESS') await tx.inspectionReport.update({ where: { id: report.id }, data: { arrivedAt: report.arrivedAt ?? now, startedAt: report.startedAt ?? now } });
      if (status === 'INSPECTED') await tx.inspectionReport.update({ where: { id: report.id }, data: { finishedAt: now } });
    }
  });
  if (status === 'EN_ROUTE') {
    await notify(prisma, [{ type: 'CUSTOMER', customerId: r.customerId, phone: r.phone }], { title: 'فريق فرجار في الطريق إليك', body: `زيارة #${r.number}`, link: `/account/services/${r.id}`, whatsapp: true });
  }
  await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'field_status', entity: 'service_request', entityId: r.id, before: { status: r.status }, after: { status }, reason: note || null });
  return true;
}

/** انتقالات الفني المسموحة */
const NEXT: Record<string, ServiceRequestStatus[]> = {
  EN_ROUTE: ['CONFIRMED', 'TECH_ASSIGNED', 'PENDING_CONFIRMATION', 'CONTACTED'],
  VISIT_IN_PROGRESS: ['TECH_ASSIGNED', 'EN_ROUTE', 'CONFIRMED'],
  INSPECTED: ['VISIT_IN_PROGRESS'],
  VISIT_FAILED: ['TECH_ASSIGNED', 'EN_ROUTE', 'CONFIRMED', 'VISIT_IN_PROGRESS'],
};

fieldRouter.post(
  '/visits/:id/status',
  asyncHandler(async (req, res) => {
    const { status, note } = z.object({ status: z.enum(['EN_ROUTE', 'VISIT_IN_PROGRESS', 'INSPECTED', 'VISIT_FAILED']), note: z.string().trim().max(1000).default('') }).parse(req.body);
    await assertVisitAccess(req, req.params.id);
    await moveVisit(req, req.params.id, status, note);
    ok(res, { status });
  }),
);

/** أجهزة الشركة المتاحة للاختيار في التقرير (الجهاز المستخدم فعليًا) */
fieldRouter.get(
  '/equipment',
  asyncHandler(async (_req, res) => {
    ok(res, await prisma.equipment.findMany({ where: { status: { in: ['AVAILABLE', 'IN_USE'] } }, select: { id: true, code: true, name: true, type: true }, orderBy: { name: 'asc' } }));
  }),
);

// ───────────── ملفات العملاء والعقارات للفني (ضمن زياراته المسندة فقط) ─────────────

/** null = وصول كامل (مشرف/خدمة عملاء)، وإلا معرف الفني — الوصول فقط لما يخص زياراته غير الملغاة */
async function techScope(req: import('express').Request) {
  const p = req.auth!.perms;
  if (p.includes('visits.all') || p.includes('services.requests')) return null;
  const tech = await prisma.technician.findUnique({ where: { userId: req.auth!.sub }, select: { id: true } });
  return tech?.id ?? '__none__';
}
const assignedWhere = (techId: string | null): Prisma.ServiceRequestWhereInput => ({ deletedAt: null, status: { not: 'CANCELLED' }, ...(techId ? { technicianId: techId } : {}) });
const reportsSelect = { where: { status: { not: 'SUPERSEDED' } }, select: { id: true, number: true, version: true, status: true, completion: true, submittedAt: true, approvedAt: true } } as const;

/** عملائي: العملاء الذين لديّ زيارات عندهم */
fieldRouter.get(
  '/customers',
  asyncHandler(async (req, res) => {
    const techId = await techScope(req);
    const { q } = z.object({ q: z.string().trim().max(60).optional() }).parse(req.query);
    const visits = await prisma.serviceRequest.findMany({
      where: { ...assignedWhere(techId), ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { phone: { contains: q.replace(/\D/g, '').slice(-9) || q } }, { area: { contains: q, mode: 'insensitive' } }] } : {}) },
      select: { id: true, customerId: true, scheduledAt: true, status: true, propertyId: true, customer: { select: { id: true, name: true, phone: true, deletedAt: true } }, area: true },
      orderBy: { scheduledAt: 'desc' },
      take: 400,
    });
    const now = Date.now();
    const map = new Map<string, { id: string; name: string; phone: string; area: string; visits: number; properties: Set<string>; nextVisit: Date | null; lastVisit: Date | null }>();
    for (const v of visits) {
      if (!v.customer || v.customer.deletedAt) continue;
      const c = map.get(v.customerId) ?? { id: v.customer.id, name: v.customer.name, phone: v.customer.phone, area: v.area, visits: 0, properties: new Set<string>(), nextVisit: null, lastVisit: null };
      c.visits++;
      if (v.propertyId) c.properties.add(v.propertyId);
      if (v.scheduledAt.getTime() >= now) { if (!c.nextVisit || v.scheduledAt < c.nextVisit) c.nextVisit = v.scheduledAt; } else if (!c.lastVisit || v.scheduledAt > c.lastVisit) c.lastVisit = v.scheduledAt;
      map.set(v.customerId, c);
    }
    ok(res, [...map.values()].map(({ properties, ...c }) => ({ ...c, properties: properties.size })).sort((a, b) => (a.nextVisit?.getTime() ?? Infinity) - (b.nextVisit?.getTime() ?? Infinity)));
  }),
);

/** ملف العميل للفني: بيانات التواصل، العقارات والزيارات المسندة — بلا بيانات مالية */
fieldRouter.get(
  '/customers/:id',
  asyncHandler(async (req, res) => {
    const techId = await techScope(req);
    const visits = await prisma.serviceRequest.findMany({
      where: { ...assignedWhere(techId), customerId: req.params.id },
      select: { id: true, number: true, status: true, scheduledAt: true, services: true, area: true, address: true, propertyId: true, property: { select: { id: true, code: true, title: true, type: true, area: true, address: true } }, inspectionReports: reportsSelect },
      orderBy: { scheduledAt: 'desc' },
    });
    // لا زيارة مسندة لهذا العميل = لا وصول (نفس الرد كغير الموجود)
    if (techId && !visits.length) throw notFound('العميل غير موجود');
    const c = await prisma.customer.findFirst({ where: { id: req.params.id, deletedAt: null }, select: { id: true, name: true, phone: true, email: true, companyName: true } });
    if (!c) throw notFound('العميل غير موجود');
    const props = new Map<string, NonNullable<(typeof visits)[number]['property']>>();
    for (const v of visits) if (v.property) props.set(v.property.id, v.property);
    if (!techId) {
      const links = await prisma.propertyContact.findMany({ where: { customerId: c.id, revokedAt: null }, select: { property: { select: { id: true, code: true, title: true, type: true, area: true, address: true } } } });
      for (const l of links) props.set(l.property.id, l.property);
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'field_view', entity: 'customer', entityId: c.id });
    ok(res, { ...c, properties: [...props.values()], visits: visits.map((v) => ({ ...v, statusLabel: SR_STATUS_AR[v.status] })) });
  }),
);

/** ملف العقار للفني: بياناته وزياراته المسندة وتقاريرها */
fieldRouter.get(
  '/properties/:id',
  asyncHandler(async (req, res) => {
    const techId = await techScope(req);
    const visits = await prisma.serviceRequest.findMany({
      where: { ...assignedWhere(techId), propertyId: req.params.id },
      select: { id: true, number: true, status: true, scheduledAt: true, services: true, customerId: true, customer: { select: { id: true, name: true, phone: true } }, inspectionReports: reportsSelect },
      orderBy: { scheduledAt: 'desc' },
    });
    if (techId && !visits.length) throw notFound('العقار غير موجود');
    const p = await prisma.property.findUnique({
      where: { id: req.params.id },
      select: { id: true, code: true, title: true, type: true, usage: true, city: true, area: true, address: true, lat: true, lng: true, sizeSqm: true, floors: true, ageYears: true, notes: true, status: true },
    });
    if (!p) throw notFound('العقار غير موجود');
    await prisma.propertyAccessLog.create({ data: { propertyId: p.id, via: 'field', actorType: 'admin', actorId: req.auth!.sub } });
    ok(res, { ...p, visits: visits.map((v) => ({ ...v, statusLabel: SR_STATUS_AR[v.status] })) });
  }),
);

/** مسح QR العقار من الفني: يفتح ملف العقار فقط إن كان له زيارة مسندة فيه */
fieldRouter.get(
  '/by-qr/:token',
  asyncHandler(async (req, res) => {
    const techId = await techScope(req);
    const p = await prisma.property.findUnique({ where: { qrToken: req.params.token }, select: { id: true } });
    if (!p) throw notFound('الرمز غير صالح أو تم تجديده');
    if (techId && !(await prisma.serviceRequest.count({ where: { ...assignedWhere(techId), propertyId: p.id } }))) throw notFound('لا توجد لك زيارة مسندة في هذا العقار');
    await prisma.propertyAccessLog.create({ data: { propertyId: p.id, via: 'qr', actorType: 'admin', actorId: req.auth!.sub } });
    if (!techId) {
      ok(res, { id: p.id, visitId: null, checkedIn: false });
      return;
    }
    // الفني عند العميل: زيارته الجارية أو المجدولة اليوم في هذا العقار ← تسجيل الوصول تلقائيًا (إثبات حضور)
    const startOfDay = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Amman' }) + 'T00:00:00+03:00');
    const visits = await prisma.serviceRequest.findMany({
      where: { ...assignedWhere(techId), propertyId: p.id, status: { in: [...NEXT.VISIT_IN_PROGRESS, 'VISIT_IN_PROGRESS'] } },
      select: { id: true, status: true, scheduledAt: true },
      orderBy: { scheduledAt: 'asc' },
    });
    const now = Date.now();
    const visit = visits.find((v) => v.status === 'VISIT_IN_PROGRESS') ?? [...visits].sort((a, b) => Math.abs(a.scheduledAt.getTime() - now) - Math.abs(b.scheduledAt.getTime() - now))[0];
    let checkedIn = false;
    if (visit && visit.status !== 'VISIT_IN_PROGRESS' && visit.scheduledAt >= startOfDay && visit.scheduledAt < new Date(startOfDay.getTime() + 86400_000)) {
      checkedIn = await moveVisit(req, visit.id, 'VISIT_IN_PROGRESS', 'تأكيد الوصول بمسح رمز العقار عند العميل');
    }
    ok(res, { id: p.id, visitId: visit?.id ?? null, checkedIn, visitStatus: checkedIn ? 'VISIT_IN_PROGRESS' : visit?.status ?? null });
  }),
);
