import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { audit, changes } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { pageArgs, paged, paginationSchema } from '../../lib/pagination';
import { normalizePhone } from '../../lib/phone';
import { prisma } from '../../lib/prisma';
import { RELATION_AR, createProperty, newQrToken } from '../../services/properties.service';
import { SR_STATUS_AR } from '../../services/siteServices.service';

/** ملفات العقارات (FARJAR OS — المرحلة الأولى): لكل عقار ملف مستقل وسجل تاريخي كامل */
export const propertiesRouter = Router();

const RELATIONS = ['OWNER', 'TENANT', 'REPRESENTATIVE', 'MANAGER', 'BOOKING_ONLY'] as const;
const num = z.coerce.number().finite();

const propertyInput = z.object({
  title: z.string().trim().max(160).optional(),
  type: z.string().trim().min(2, 'اختر نوع العقار').max(60),
  usage: z.string().trim().max(60).default(''),
  city: z.string().trim().max(60).default(''),
  area: z.string().trim().max(120).default(''),
  address: z.string().trim().max(400).default(''),
  lat: num.min(-90).max(90).nullable().optional(),
  lng: num.min(-180).max(180).nullable().optional(),
  locationConsent: z.boolean().optional(),
  sizeSqm: num.min(0).max(1_000_000).nullable().optional(),
  floors: z.coerce.number().int().min(0).max(200).nullable().optional(),
  ageYears: z.coerce.number().int().min(0).max(300).nullable().optional(),
  ownerName: z.string().trim().max(160).default(''),
  notes: z.string().trim().max(3000).default(''),
});

const listSelect = {
  id: true,
  code: true,
  title: true,
  type: true,
  city: true,
  area: true,
  status: true,
  lastVisitAt: true,
  createdAt: true,
  contacts: { where: { revokedAt: null }, select: { relation: true, isPrimary: true, customer: { select: { id: true, name: true, phone: true } } } },
  _count: { select: { serviceRequests: true } },
} satisfies Prisma.PropertySelect;

propertiesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = paginationSchema
      .extend({ q: z.string().trim().max(100).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), customerId: z.string().max(40).optional() })
      .parse(req.query);
    const phone = q.q ? normalizePhone(q.q) : null;
    const where: Prisma.PropertyWhereInput = {
      status: q.status ?? 'ACTIVE',
      ...(q.customerId ? { contacts: { some: { customerId: q.customerId, revokedAt: null } } } : {}),
      ...(q.q
        ? {
            OR: [
              { code: { contains: q.q, mode: 'insensitive' } },
              { title: { contains: q.q, mode: 'insensitive' } },
              { address: { contains: q.q, mode: 'insensitive' } },
              { area: { contains: q.q, mode: 'insensitive' } },
              { contacts: { some: { customer: { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, ...(phone ? [{ phone }] : [])] } } } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.property.findMany({ where, select: listSelect, orderBy: { updatedAt: 'desc' }, ...pageArgs(q) }),
      prisma.property.count({ where }),
    ]);
    ok(res, paged(items, total, q));
  }),
);

/** إنشاء ملف عقار من الإدارة (مع جهة اتصال اختيارية) */
propertiesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = propertyInput.extend({ customerId: z.string().max(40).optional(), relation: z.enum(RELATIONS).default('OWNER') }).parse(req.body);
    const { customerId, relation, ...p } = body;
    if (customerId && !(await prisma.customer.findFirst({ where: { id: customerId, deletedAt: null } }))) throw notFound('العميل غير موجود');
    const created = await createProperty(prisma, p, customerId ? { customerId, relation } : undefined, req.auth!.sub);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'property', entityId: created.id, after: { code: created.code, title: created.title }, ip: clientIp(req) });
    ok(res, created, 201);
  }),
);

/** فتح العقار برمز QR من الموظفين */
propertiesRouter.get(
  '/by-qr/:token',
  asyncHandler(async (req, res) => {
    const p = await prisma.property.findUnique({ where: { qrToken: req.params.token }, select: { id: true } });
    if (!p) throw notFound('الرمز غير صالح أو تم تجديده');
    await prisma.propertyAccessLog.create({ data: { propertyId: p.id, via: 'qr', actorType: 'admin', actorId: req.auth!.sub, ip: clientIp(req) } });
    ok(res, { id: p.id });
  }),
);

/** ملف العقار الكامل + السجل التاريخي */
propertiesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const p = await prisma.property.findUnique({
      where: { id: req.params.id },
      include: {
        contacts: { orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }], include: { customer: { select: { id: true, name: true, phone: true, email: true } } } },
        serviceRequests: {
          where: { deletedAt: null },
          orderBy: { scheduledAt: 'desc' },
          select: {
            id: true, number: true, ref: true, status: true, statusReason: true, scheduledAt: true, services: true, problems: true, total: true, finalTotal: true, createdAt: true,
            technician: { select: { name: true } },
            report: { select: { published: true, publishedAt: true, findings: true, recommendations: true } },
            quotes: { select: { id: true, number: true, title: true, total: true, status: true, sentAt: true } },
          },
        },
      },
    });
    if (!p) throw notFound('العقار غير موجود');
    const timeline = p.serviceRequests.flatMap((r) => [
      { at: r.scheduledAt, kind: 'visit', title: `زيارة #${r.number} — ${SR_STATUS_AR[r.status]}`, ref: r.id },
      ...(r.report?.publishedAt ? [{ at: r.report.publishedAt, kind: 'report', title: `تقرير فني للزيارة #${r.number}`, ref: r.id }] : []),
      ...r.quotes.filter((q) => q.sentAt).map((q) => ({ at: q.sentAt!, kind: 'quote', title: `عرض سعر #${q.number} ${q.title}`, ref: r.id })),
    ]);
    // المشاريع والضمانات المرتبطة بالعقار
    const projects = await prisma.project.findMany({
      where: { propertyId: p.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, code: true, title: true, status: true, createdAt: true, closedAt: true, warranties: { select: { id: true, workType: true, endDate: true, status: true } } },
    });
    for (const pr of projects) {
      timeline.push({ at: pr.createdAt, kind: 'project', title: `مشروع ${pr.code} — ${pr.title}`, ref: pr.id });
      if (pr.closedAt) timeline.push({ at: pr.closedAt, kind: 'project', title: `تسليم وإغلاق ${pr.code}`, ref: pr.id });
    }
    timeline.sort((a, b) => +new Date(b.at) - +new Date(a.at));
    await prisma.propertyAccessLog.create({ data: { propertyId: p.id, via: 'admin', actorType: 'admin', actorId: req.auth!.sub, ip: clientIp(req) } });
    ok(res, { ...p, contacts: p.contacts.map((c) => ({ ...c, relationLabel: RELATION_AR[c.relation] })), timeline, projects, statusLabels: SR_STATUS_AR });
  }),
);

propertiesRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const input = propertyInput.partial().extend({ reason: z.string().trim().max(300).optional() }).parse(req.body);
    const before = await prisma.property.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('العقار غير موجود');
    if (before.status === 'ARCHIVED') throw conflict('العقار مؤرشف — أعد تفعيله أولًا');
    const { reason, ...data } = input;
    const updated = await prisma.property.update({ where: { id: before.id }, data });
    const diff = changes(before as unknown as Record<string, unknown>, data as Record<string, unknown>);
    if (diff.changed) await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'property', entityId: before.id, before: diff.before, after: diff.after, reason, ip: clientIp(req) });
    ok(res, updated);
  }),
);

/** أرشفة بدل الحذف (البند 3/3) */
propertiesRouter.post(
  '/:id/archive',
  asyncHandler(async (req, res) => {
    const { reason, restore } = z.object({ reason: z.string().trim().min(3, 'اكتب سبب الأرشفة').max(300), restore: z.boolean().default(false) }).parse(req.body);
    const p = await prisma.property.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('العقار غير موجود');
    const updated = await prisma.property.update({
      where: { id: p.id },
      data: restore ? { status: 'ACTIVE', archivedAt: null } : { status: 'ARCHIVED', archivedAt: new Date() },
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: restore ? 'restore' : 'archive', entity: 'property', entityId: p.id, before: { status: p.status }, after: { status: updated.status }, reason, ip: clientIp(req) });
    ok(res, updated);
  }),
);

/** إضافة أو تعديل جهة اتصال وصلاحياتها على العقار */
propertiesRouter.put(
  '/:id/contacts',
  asyncHandler(async (req, res) => {
    const body = z
      .object({
        customerId: z.string().max(40).optional(),
        phone: z.string().trim().max(30).optional(),
        relation: z.enum(RELATIONS),
        isPrimary: z.boolean().default(false),
        canBook: z.boolean().default(true),
        canViewReports: z.boolean().default(true),
        canApproveQuotes: z.boolean().default(true),
      })
      .parse(req.body);
    const p = await prisma.property.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('العقار غير موجود');
    let customerId = body.customerId;
    if (!customerId && body.phone) {
      const phone = normalizePhone(body.phone);
      if (!phone) throw badRequest('رقم الهاتف غير صحيح', { field: 'phone' });
      const c = await prisma.customer.findUnique({ where: { phone } });
      if (!c || c.deletedAt) throw notFound('لا يوجد عميل بهذا الرقم — أنشئ حسابه أولًا');
      customerId = c.id;
    }
    if (!customerId) throw badRequest('اختر العميل', { field: 'customerId' });
    const flags = { relation: body.relation, isPrimary: body.isPrimary, canBook: body.canBook, canViewReports: body.canViewReports, canApproveQuotes: body.canApproveQuotes };
    // مفوض الحجز فقط لا يرى التقارير ولا يوافق على العروض
    if (body.relation === 'BOOKING_ONLY') Object.assign(flags, { canViewReports: false, canApproveQuotes: false });
    const link = await prisma.$transaction(async (tx) => {
      if (flags.isPrimary) await tx.propertyContact.updateMany({ where: { propertyId: p.id }, data: { isPrimary: false } });
      return tx.propertyContact.upsert({
        where: { propertyId_customerId: { propertyId: p.id, customerId: customerId! } },
        create: { propertyId: p.id, customerId: customerId!, ...flags },
        update: { ...flags, revokedAt: null },
      });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'contact_set', entity: 'property', entityId: p.id, after: { customerId, ...flags }, ip: clientIp(req) });
    ok(res, link);
  }),
);

/** سحب صلاحية جهة اتصال (يبقى أثرها في السجل) */
propertiesRouter.delete(
  '/:id/contacts/:contactId',
  asyncHandler(async (req, res) => {
    const link = await prisma.propertyContact.findFirst({ where: { id: req.params.contactId, propertyId: req.params.id } });
    if (!link) throw notFound('جهة الاتصال غير موجودة');
    await prisma.propertyContact.update({ where: { id: link.id }, data: { revokedAt: new Date(), isPrimary: false } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'contact_revoke', entity: 'property', entityId: link.propertyId, before: { customerId: link.customerId, relation: link.relation }, ip: clientIp(req) });
    ok(res, { revoked: true });
  }),
);

/** تجديد رمز QR (يُلغي الرمز القديم فورًا) */
propertiesRouter.post(
  '/:id/qr/rotate',
  asyncHandler(async (req, res) => {
    const p = await prisma.property.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('العقار غير موجود');
    const updated = await prisma.property.update({ where: { id: p.id }, data: { qrToken: newQrToken(), qrRotatedAt: new Date() } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'qr_rotate', entity: 'property', entityId: p.id, ip: clientIp(req) });
    ok(res, { qrToken: updated.qrToken });
  }),
);

/** سجل فتح ملف العقار (QR والإدارة) */
propertiesRouter.get(
  '/:id/access-log',
  asyncHandler(async (req, res) => {
    ok(res, await prisma.propertyAccessLog.findMany({ where: { propertyId: req.params.id }, orderBy: { createdAt: 'desc' }, take: 100 }));
  }),
);

/** دمج عقارين مكررين: الزيارات وجهات الاتصال تنتقل، والمكرر يُؤرشف مع حفظ نسخته */
propertiesRouter.post(
  '/merge',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('records.merge')) throw forbidden('دمج السجلات يحتاج صلاحية خاصة');
    const { keepId, mergeId, reason } = z.object({ keepId: z.string().max(40), mergeId: z.string().max(40), reason: z.string().trim().min(3, 'اكتب سبب الدمج').max(300) }).parse(req.body);
    if (keepId === mergeId) throw badRequest('اختر عقارين مختلفين');
    const [keep, dup] = await Promise.all([prisma.property.findUnique({ where: { id: keepId } }), prisma.property.findUnique({ where: { id: mergeId }, include: { contacts: true } })]);
    if (!keep || !dup) throw notFound('العقار غير موجود');
    await prisma.$transaction(async (tx) => {
      await tx.serviceRequest.updateMany({ where: { propertyId: dup.id }, data: { propertyId: keep.id } });
      for (const c of dup.contacts) {
        const exists = await tx.propertyContact.findUnique({ where: { propertyId_customerId: { propertyId: keep.id, customerId: c.customerId } } });
        if (exists) await tx.propertyContact.update({ where: { id: c.id }, data: { revokedAt: new Date() } });
        else await tx.propertyContact.update({ where: { id: c.id }, data: { propertyId: keep.id, isPrimary: false } });
      }
      await tx.property.update({ where: { id: dup.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), notes: `${dup.notes}\n[مدموج في ${keep.code}]`.trim() } });
      await tx.mergeLog.create({ data: { entity: 'property', keptId: keep.id, mergedId: dup.id, snapshot: JSON.parse(JSON.stringify(dup)), reason, actorId: req.auth!.sub } });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'merge', entity: 'property', entityId: keep.id, before: { mergedId: dup.id, code: dup.code }, reason, ip: clientIp(req) });
    ok(res, { merged: true, keptId: keep.id });
  }),
);
