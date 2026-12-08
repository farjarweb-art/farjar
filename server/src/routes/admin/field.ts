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
  id: true, number: true, ref: true, status: true, statusReason: true, scheduledAt: true, name: true, phone: true, phone2: true,
  area: true, address: true, lat: true, lng: true, propertyType: true, description: true, problemLocation: true, notes: true, adminNotes: true,
  services: true, problems: true, devices: true, urgency: true,
  technician: { select: { id: true, name: true } },
  property: { select: { id: true, code: true, title: true, sizeSqm: true, floors: true, ageYears: true } },
  inspectionReports: { where: { status: { not: 'SUPERSEDED' } }, select: { id: true, number: true, version: true, status: true, completion: true } },
} satisfies Prisma.ServiceRequestSelect;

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
    const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: req.params.id }, include: { inspectionReports: { where: { status: { in: ['DRAFT', 'CHANGES_REQUESTED'] } } } } });
    if (r.status === status) {
      ok(res, { status });
      return;
    }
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
