import { Prisma, type ServiceRequestStatus } from '@prisma/client';
import { advanceLeadForCustomer } from '../../services/crm.service';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { asyncHandler, badRequest, conflict, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { ammanToUtc } from '../../lib/time';
import { memoryUpload, uploadGuard } from '../../middleware/upload';
import { notify } from '../../services/notifications.service';
import { effectiveTotal, onsiteOptions, priceOnsite } from '../../services/servicePricing';
import { CLIENT_TYPE_AR, REQUEST_TYPE_AR, SR_FLOW, SR_STATUS_AR, SR_SIDE_STATUSES, VISITED, advanceStatus, logEvent } from '../../services/siteServices.service';
import { POLICIES, deleteStored, validateAndStore, validateFile } from '../../services/upload.service';
import { dateField, timeField } from '../../validators/common';

/** إدارة طلبات المعاينات والصيانة: الحالة، الفني، الموعد، سجل الأعمال، التقرير الفني، وعروض أسعار الإصلاح */
export const serviceRequestsAdminRouter = Router();

const STATUSES = [...SR_FLOW, 'CANCELLED', 'POSTPONED', 'VISIT_FAILED'] as unknown as [ServiceRequestStatus, ...ServiceRequestStatus[]];
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const actor = (req: Request) => ({ id: req.auth!.sub, name: req.auth!.name });

async function load(id: string) {
  const r = await prisma.serviceRequest.findFirst({ where: { id, deletedAt: null } });
  if (!r) throw notFound('الطلب غير موجود');
  return r;
}

async function tellCustomer(r: { id: string; customerId: string; phone: string; number: number }, title: string, body: string) {
  await notify(prisma, [{ type: 'CUSTOMER', customerId: r.customerId, phone: r.phone }], { title, body, link: `/account/services/${r.id}`, whatsapp: true });
}

const listQuery = z.object({
  status: z.enum(STATUSES).optional().or(z.literal('').transform(() => undefined)),
  q: z.string().trim().max(100).optional(),
  technicianId: z.string().max(40).optional().or(z.literal('').transform(() => undefined)),
  from: dateField.optional().or(z.literal('').transform(() => undefined)),
  to: dateField.optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function listWhere(q: z.infer<typeof listQuery>): Prisma.ServiceRequestWhereInput {
  const num = q.q && /^\d+$/.test(q.q) ? Number(q.q) : null;
  return {
    deletedAt: null,
    ...(q.status ? { status: q.status } : {}),
    ...(q.technicianId ? { technicianId: q.technicianId } : {}),
    ...(q.from || q.to ? { scheduledAt: { ...(q.from ? { gte: ammanToUtc(q.from, '00:00') } : {}), ...(q.to ? { lt: new Date(ammanToUtc(q.to, '00:00').getTime() + 86400_000) } : {}) } } : {}),
    ...(q.q
      ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }, { ref: { contains: q.q.toUpperCase() } }, ...(num != null && num < 2 ** 31 ? [{ number: num }] : [])] }
      : {}),
  };
}

serviceRequestsAdminRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = listQuery.parse(req.query);
    const where = listWhere(q);
    const [items, total, counts] = await Promise.all([
      prisma.serviceRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: { id: true, number: true, ref: true, status: true, requestType: true, name: true, phone: true, clientType: true, zoneName: true, tier: true, services: true, scheduledAt: true, total: true, needsApproval: true, urgency: true, finalTotal: true, createdAt: true, technician: { select: { id: true, name: true } } },
      }),
      prisma.serviceRequest.count({ where }),
      prisma.serviceRequest.groupBy({ by: ['status'], where: { deletedAt: null }, _count: true }),
    ]);
    ok(res, {
      items: items.map((r) => ({ ...r, total: effectiveTotal(r), finalTotal: undefined, statusLabel: SR_STATUS_AR[r.status], requestTypeLabel: REQUEST_TYPE_AR[r.requestType] })),
      total,
      page: q.page,
      pageSize: q.pageSize,
      statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
    });
  }),
);

/** الإيرادات والطلبات: رسوم الزيارات (المحجوزة والمنجزة) وقيمة أعمال الإصلاح المعتمدة */
serviceRequestsAdminRouter.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const q = z.object({ from: dateField.optional(), to: dateField.optional() }).parse(req.query);
    const createdAt = q.from || q.to ? { ...(q.from ? { gte: ammanToUtc(q.from, '00:00') } : {}), ...(q.to ? { lt: new Date(ammanToUtc(q.to, '00:00').getTime() + 86400_000) } : {}) } : undefined;
    const base = { deletedAt: null, ...(createdAt ? { createdAt } : {}) };
    const [cancelled, byStatus, quotes, rows] = await Promise.all([
      prisma.serviceRequest.count({ where: { ...base, status: 'CANCELLED' } }),
      prisma.serviceRequest.groupBy({ by: ['status'], where: base, _count: true }),
      prisma.serviceQuote.aggregate({ where: { status: 'ACCEPTED', request: base }, _sum: { total: true }, _count: true }),
      prisma.serviceRequest.findMany({ where: { ...base, status: { not: 'CANCELLED' } }, select: { services: true, total: true, finalTotal: true, status: true } }),
    ]);
    // الإجمالي الفعلي بعد تعديلات الموقع (أجهزة إضافية / خصم)
    const visitedRows = rows.filter((r) => VISITED.includes(r.status));
    const sum = (list: typeof rows) => r3(list.reduce((n, r) => n + effectiveTotal(r), 0));
    const booked = { _count: rows.length, total: sum(rows) };
    const visited = { _count: visitedRows.length, total: sum(visitedRows) };
    const byService = new Map<string, { name: string; count: number; total: number }>();
    for (const r of rows) {
      const main = (r.services as { id: string; name: string }[])[0];
      if (!main) continue;
      const e = byService.get(main.id) ?? { name: main.name, count: 0, total: 0 };
      e.count += 1;
      e.total = r3(e.total + effectiveTotal(r));
      byService.set(main.id, e);
    }
    ok(res, {
      requests: booked._count,
      bookedFees: booked.total,
      visits: visited._count,
      visitFees: visited.total,
      cancelled,
      repairsApproved: quotes._count,
      repairsValue: Number(quotes._sum.total ?? 0),
      byStatus: byStatus.map((s) => ({ status: s.status, label: SR_STATUS_AR[s.status], count: s._count })),
      byService: [...byService.values()].sort((a, b) => b.count - a.count),
    });
  }),
);

serviceRequestsAdminRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const r = await prisma.serviceRequest.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        media: { orderBy: { createdAt: 'asc' } },
        events: { orderBy: { createdAt: 'desc' } },
        report: true,
        quotes: { orderBy: [{ number: 'asc' }, { version: 'asc' }] },
        inspectionReports: { orderBy: { version: 'desc' }, select: { id: true, number: true, version: true, status: true, score: true, grade: true, hasCritical: true, completion: true, approvedAt: true } },
        property: { select: { id: true, code: true, title: true } },
        technician: { select: { id: true, name: true, phone: true } },
        customer: { select: { id: true, name: true, phone: true, email: true, companyName: true } },
      },
    });
    if (!r) throw notFound('الطلب غير موجود');
    const [history, technicians] = await Promise.all([
      prisma.serviceRequest.findMany({
        where: { customerId: r.customerId, deletedAt: null, id: { not: r.id } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, number: true, status: true, services: true, total: true, createdAt: true },
      }),
      prisma.technician.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, specialty: true, userId: true } }),
    ]);
    const projects = await prisma.project.findMany({ where: { quoteId: { in: r.quotes.map((q) => q.id) } }, select: { id: true, code: true, quoteId: true } });
    const onsite = await onsiteOptions((r.services as { id: string }[])[0]?.id, (r.devices as { id: string }[]).map((d) => d.id));
    ok(res, {
      ...r,
      total: Number(r.total),
      manualDiscount: Number(r.manualDiscount),
      finalTotal: r.finalTotal == null ? null : Number(r.finalTotal),
      onsiteOptions: onsite.map(({ accessories, ...o }) => ({ ...o, accessoryNames: accessories.map((a) => a.name) })),
      statusLabel: SR_STATUS_AR[r.status],
      requestTypeLabel: REQUEST_TYPE_AR[r.requestType],
      clientTypeLabel: CLIENT_TYPE_AR[r.clientType],
      events: r.events.map((e) => ({ ...e, fromStatusLabel: e.fromStatus ? SR_STATUS_AR[e.fromStatus] : null, toStatusLabel: e.toStatus ? SR_STATUS_AR[e.toStatus] : null })),
      quotes: r.quotes.map((q) => ({ ...q, subtotal: Number(q.subtotal), discount: Number(q.discount), taxPercent: Number(q.taxPercent), visitFeeDeduction: Number(q.visitFeeDeduction), total: Number(q.total), project: projects.find((p) => p.quoteId === q.id) ?? null })),
      history: history.map((h) => ({ ...h, total: Number(h.total), statusLabel: SR_STATUS_AR[h.status] })),
      technicians: technicians.map(({ userId, ...t }) => ({ ...t, hasLogin: Boolean(userId) })),
      statuses: STATUSES.map((s) => ({ value: s, label: SR_STATUS_AR[s] })),
    });
  }),
);

const patchInput = z.object({
  status: z.enum(STATUSES).optional(),
  technicianId: z.string().max(40).nullable().optional(),
  date: dateField.optional(),
  time: timeField.optional(),
  adminNotes: z.string().trim().max(3000).nullable().optional(),
  note: z.string().trim().max(1000).optional(),
  /** تجاوز تنبيه تعارض موعد الفني بعد رؤيته */
  allowConflict: z.boolean().default(false),
});

/** زيارات أخرى للفني نفسه تتقاطع مع هذا الموعد (ساعتان قبله وبعده) */
async function techConflicts(technicianId: string, at: Date, exceptId: string) {
  const win = 110 * 60 * 1000; // أقل من الفاصل بين فترتين متتاليتين (ساعتان)
  return prisma.serviceRequest.findMany({
    where: {
      id: { not: exceptId },
      technicianId,
      deletedAt: null,
      status: { notIn: ['CANCELLED', 'POSTPONED', 'VISIT_FAILED', 'CLOSED'] },
      scheduledAt: { gt: new Date(at.getTime() - win), lt: new Date(at.getTime() + win) },
    },
    select: { id: true, number: true, scheduledAt: true, name: true },
  });
}

serviceRequestsAdminRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const input = patchInput.parse(req.body);
    const r = await load(req.params.id);
    if ((input.date && !input.time) || (!input.date && input.time)) throw badRequest('حدد التاريخ والوقت معًا');
    if (input.status && SR_SIDE_STATUSES.includes(input.status) && input.status !== r.status && (input.note ?? '').length < 3) {
      throw badRequest('اكتب سبب الإلغاء أو التأجيل أو تعذّر التنفيذ', { field: 'note' });
    }
    if (input.technicianId !== undefined && input.technicianId && input.technicianId !== r.technicianId && !req.auth!.perms.includes('visits.assign') && !req.auth!.perms.includes('services.requests')) {
      throw badRequest('لا تملك صلاحية توزيع الزيارات');
    }
    // منع تعارض مواعيد الفني نفسه دون تنبيه واضح (البند 22/1)
    const techId = input.technicianId === undefined ? r.technicianId : input.technicianId;
    const at = input.date && input.time ? ammanToUtc(input.date, input.time) : r.scheduledAt;
    if (techId && !input.allowConflict && (input.technicianId !== undefined || input.date)) {
      const clash = await techConflicts(techId, at, r.id);
      if (clash.length) throw conflict(`للفني زيارة أخرى قريبة من هذا الموعد: #${clash.map((c) => c.number).join('، #')}`, { code: 'TECH_CONFLICT', clashes: clash });
    }
    const a = actor(req);
    const messages: string[] = [];
    let assignedUserId: string | null = null;
    await prisma.$transaction(async (tx) => {
      let status = r.status;
      if (input.technicianId !== undefined && input.technicianId !== r.technicianId) {
        const tech = input.technicianId ? await tx.technician.findFirst({ where: { id: input.technicianId, active: true } }) : null;
        if (input.technicianId && !tech) throw badRequest('الفني غير موجود أو غير فعال');
        await tx.serviceRequest.update({ where: { id: r.id }, data: { technicianId: tech?.id ?? null } });
        await logEvent(tx, r.id, { kind: 'technician', note: tech ? `تعيين الفني: ${tech.name}` : 'إلغاء تعيين الفني', actorId: a.id, actorName: a.name });
        // تعيين الفني ينقل الطلب لمرحلة "تم تعيين الفني" إن كان قبلها (دون تجاوز اختيار المدير للحالة)
        if (tech && !input.status) status = await advanceStatus(tx, { id: r.id, status }, 'TECH_ASSIGNED', a);
        if (tech) messages.push(`تم تعيين الفني ${tech.name} لزيارتك.`);
        assignedUserId = tech?.userId ?? null;
      }
      if (input.date && input.time) {
        const at = ammanToUtc(input.date, input.time);
        if (at.getTime() !== r.scheduledAt.getTime()) {
          await tx.serviceRequest.update({ where: { id: r.id }, data: { scheduledAt: at } });
          const when = at.toLocaleString('ar-JO', { timeZone: 'Asia/Amman', dateStyle: 'full', timeStyle: 'short' });
          await logEvent(tx, r.id, { kind: 'schedule', note: `موعد الزيارة: ${when}`, actorId: a.id, actorName: a.name });
          messages.push(`موعد زيارتك: ${when}`);
        }
      }
      if (input.status && input.status !== status) {
        await tx.serviceRequest.update({ where: { id: r.id }, data: { status: input.status, statusReason: SR_SIDE_STATUSES.includes(input.status) ? input.note ?? null : null } });
        await logEvent(tx, r.id, { kind: 'status', from: status, to: input.status, note: input.note, actorId: a.id, actorName: a.name });
        messages.push(`حالة طلبك: ${SR_STATUS_AR[input.status]}`);
      } else if (input.note) {
        await logEvent(tx, r.id, { kind: 'note', note: input.note, actorId: a.id, actorName: a.name });
      }
      if (input.adminNotes !== undefined) await tx.serviceRequest.update({ where: { id: r.id }, data: { adminNotes: input.adminNotes || null } });
    });
    if (messages.length) await tellCustomer(r, `طلب المعاينة #${r.number}`, messages.join('\n'));
    if (assignedUserId) {
      await notify(prisma, [{ type: 'USER', userId: assignedUserId }], { title: `زيارة جديدة مسندة لك — #${r.number}`, body: `${r.name} — ${r.area}`, link: `/admin/field/${r.id}` });
    }
    await audit({
      actorType: 'admin', actorId: a.id, action: 'update', entity: 'service_request', entityId: r.id, meta: input as Prisma.InputJsonValue,
      before: { status: r.status, technicianId: r.technicianId, scheduledAt: r.scheduledAt.toISOString() },
      reason: input.note ?? null,
    });
    ok(res, { id: r.id });
  }),
);

/** تسجيل أعمال الإصلاح والصيانة المنفذة */
serviceRequestsAdminRouter.post(
  '/:id/work',
  asyncHandler(async (req, res) => {
    const { note } = z.object({ note: z.string().trim().min(3, 'اكتب ما تم تنفيذه').max(2000) }).parse(req.body);
    const r = await load(req.params.id);
    const a = actor(req);
    await prisma.$transaction(async (tx) => {
      await logEvent(tx, r.id, { kind: 'work', note, actorId: a.id, actorName: a.name });
      if (r.status === 'REPAIR_APPROVED') await advanceStatus(tx, r, 'REPAIR_IN_PROGRESS', a);
    });
    ok(res, { saved: true }, 201);
  }),
);

// ───── التقرير الفني ─────

/** تعديل الطلب في الموقع: أجهزة استُخدمت ميدانيًا بسعرها المعياري + خصم يدوي اختياري. السعر المعتمد وقت الحجز يبقى كما هو */
const adjustInput = z.object({
  deviceIds: z.array(z.string().max(40)).max(30).default([]),
  manualDiscount: z.coerce.number({ invalid_type_error: 'أدخل مبلغ خصم صحيح' }).min(0, 'الخصم لا يكون سالبًا').max(100_000).default(0),
  note: z.string().trim().max(500).optional(),
});

serviceRequestsAdminRouter.put(
  '/:id/adjustment',
  asyncHandler(async (req, res) => {
    const input = adjustInput.parse(req.body);
    const r = await load(req.params.id);
    if (r.status === 'CANCELLED') throw badRequest('لا يمكن تعديل طلب ملغي');
    const p = await priceOnsite(r, input.deviceIds, input.manualDiscount);
    const a = actor(req);
    const changed = p.devices.length > 0 || p.discount > 0;
    await prisma.$transaction(async (tx) => {
      await tx.serviceRequest.update({
        where: { id: r.id },
        data: {
          onsiteDevices: p.devices as Prisma.InputJsonValue,
          manualDiscount: new Prisma.Decimal(p.discount),
          finalTotal: changed ? new Prisma.Decimal(p.finalTotal) : null,
          adjustmentNote: input.note || null,
          adjustedAt: changed ? new Date() : null,
          adjustedByName: changed ? a.name : null,
        },
      });
      const parts = [p.devices.filter((d) => !d.auto).length ? `أجهزة: ${p.devices.map((d) => d.name).join('، ')} (+${p.added} د.أ)` : '', p.discount ? `خصم ${p.discount} د.أ` : ''].filter(Boolean);
      await logEvent(tx, r.id, { kind: 'adjustment', note: changed ? `تعديل في الموقع — ${parts.join(' · ')} — الإجمالي النهائي ${p.finalTotal} د.أ` : 'إلغاء تعديلات الموقع — العودة للسعر المعتمد', actorId: a.id, actorName: a.name });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'onsite_adjustment', entity: 'service_request', entityId: r.id, meta: { devices: p.devices.map((d) => d.id), discount: p.discount, finalTotal: p.finalTotal } });
    ok(res, { ...p, finalTotal: changed ? p.finalTotal : null });
  }),
);

const reportInput = z.object({
  findings: z.string().trim().max(10_000).default(''),
  devicesUsed: z.string().trim().max(2000).default(''),
  recommendations: z.string().trim().max(10_000).default(''),
  repairsNeeded: z.string().trim().max(10_000).default(''),
  /** إحداثيات الموقع من جهاز الفني (تظهر في التقرير النهائي) */
  gpsLat: z.number().min(-90).max(90).nullable().optional(),
  gpsLng: z.number().min(-180).max(180).nullable().optional(),
  gpsAccuracy: z.number().min(0).max(100_000).nullable().optional(),
  gpsAt: z.coerce.date().nullable().optional(),
  publish: z.boolean().optional(),
});

serviceRequestsAdminRouter.put(
  '/:id/report',
  asyncHandler(async (req, res) => {
    const { publish, ...input } = reportInput.parse(req.body);
    const r = await load(req.params.id);
    if (publish && !input.findings) throw badRequest('اكتب النتائج والملاحظات الفنية قبل إرسال التقرير');
    const a = actor(req);
    const report = await prisma.$transaction(async (tx) => {
      const existing = await tx.serviceReport.findUnique({ where: { requestId: r.id } });
      const publishing = !!publish && !existing?.published;
      const saved = await tx.serviceReport.upsert({
        where: { requestId: r.id },
        create: { requestId: r.id, ...input, published: !!publish, publishedAt: publish ? new Date() : null },
        update: { ...input, ...(publish !== undefined ? { published: publish, publishedAt: publish ? existing?.publishedAt ?? new Date() : null } : {}) },
      });
      if (!existing) await advanceStatus(tx, r, 'REPORT_IN_PROGRESS', a);
      if (publishing) {
        await logEvent(tx, r.id, { kind: 'report', note: 'إرسال التقرير الفني للعميل', actorId: a.id, actorName: a.name });
        const current = (await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.id }, select: { status: true } })).status;
        await advanceStatus(tx, { id: r.id, status: current }, 'REPORT_SENT', a);
      }
      return { saved, publishing };
    });
    if (report.publishing) await tellCustomer(r, `التقرير الفني جاهز — طلب #${r.number}`, 'يمكنك الاطلاع على التقرير الفني وتحميله من حسابك.');
    ok(res, report.saved);
  }),
);

const reportUpload = memoryUpload(8, 10).array('photos', 10);

serviceRequestsAdminRouter.post(
  '/:id/media',
  uploadGuard(85),
  reportUpload,
  asyncHandler(async (req, res) => {
    const r = await load(req.params.id);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw badRequest('اختر صورة واحدة على الأقل');
    files.forEach((f) => validateFile(f, POLICIES.photos));
    const stored = await validateAndStore(files, POLICIES.photos, 'services/reports');
    await prisma.serviceRequestMedia.createMany({ data: stored.map((f) => ({ requestId: r.id, kind: f.kind, purpose: 'report', url: f.url, publicId: f.publicId, originalName: f.originalName })) });
    ok(res, await prisma.serviceRequestMedia.findMany({ where: { requestId: r.id }, orderBy: { createdAt: 'asc' } }), 201);
  }),
);

/** مستندات المشروع (مخططات، تصاميم، تقارير، جداول كميات) — تظهر للعميل في طلبه */
const docUpload = memoryUpload(20, 6).array('files', 6);

serviceRequestsAdminRouter.post(
  '/:id/documents',
  uploadGuard(100),
  docUpload,
  asyncHandler(async (req, res) => {
    const r = await load(req.params.id);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length) throw badRequest('اختر ملفًا واحدًا على الأقل');
    files.forEach((f) => validateFile(f, POLICIES.technical));
    const title = z.string().trim().max(120).optional().parse(req.body?.title || undefined);
    const stored = await validateAndStore(files, POLICIES.technical, 'services/documents');
    const a = actor(req);
    await prisma.$transaction(async (tx) => {
      await tx.serviceRequestMedia.createMany({
        data: stored.map((f) => ({ requestId: r.id, kind: f.kind, purpose: 'document', url: f.url, publicId: f.publicId, originalName: title ? `${title} — ${f.originalName}` : f.originalName })),
      });
      await logEvent(tx, r.id, { kind: 'note', note: `إرفاق مستندات للعميل: ${title ?? stored.map((f) => f.originalName).join('، ')}`, actorId: a.id, actorName: a.name });
    });
    await tellCustomer(r, `مستندات جديدة — طلب #${r.number}`, `أرفقنا ${stored.length} ملف${title ? ` (${title})` : ''} في طلبك. يمكنك تحميلها من حسابك.`);
    ok(res, { saved: stored.length }, 201);
  }),
);

serviceRequestsAdminRouter.delete(
  '/:id/media/:mediaId',
  asyncHandler(async (req, res) => {
    const m = await prisma.serviceRequestMedia.findFirst({ where: { id: req.params.mediaId, requestId: req.params.id, purpose: { in: ['report', 'document'] } } });
    if (!m) throw notFound('الصورة غير موجودة');
    await prisma.serviceRequestMedia.delete({ where: { id: m.id } });
    await deleteStored(m.publicId, m.kind);
    ok(res, { deleted: true });
  }),
);

// ───── عروض أسعار الإصلاح ─────

const quoteInput = z.object({
  /** نوع العرض: دراسة، تصميم، تصنيع وتركيب، إصلاح… */
  title: z.string().trim().max(120).default(''),
  items: z
    .array(
      z.object({
        description: z.string().trim().min(2, 'اكتب وصف البند').max(400),
        qty: z.coerce.number().positive('الكمية أكبر من صفر').max(100_000),
        unitPrice: z.coerce.number().min(0).max(1_000_000),
        /** مواد / أجور تنفيذ / أخرى — لتحليل التكلفة */
        kind: z.enum(['MATERIAL', 'LABOR', 'OTHER']).optional(),
        unit: z.string().trim().max(20).optional(),
      }),
    )
    .min(1, 'أضف بندًا واحدًا على الأقل')
    .max(60),
  notes: z.string().trim().max(3000).default(''),
  validUntil: dateField.nullable().optional(),
  /** خصم رسوم الزيارة (الافتراضي حسب سياسة الخدمة المحفوظة في الطلب) */
  deductVisitFee: z.boolean().optional(),
  discount: z.coerce.number().min(0).max(1_000_000).default(0),
  taxPercent: z.coerce.number().min(0).max(50).default(0),
  durationDays: z.coerce.number().int().min(0).max(3650).nullable().optional(),
  paymentTerms: z.string().trim().max(1000).default(''),
  warranty: z.string().trim().max(1000).default(''),
  exclusions: z.string().trim().max(1000).default(''),
  reportId: z.string().max(40).nullable().optional(),
  send: z.boolean().optional(),
});

function quoteTotals(r: { total: Prisma.Decimal; finalTotal: Prisma.Decimal | null; visitFeePolicy: string }, input: z.infer<typeof quoteInput>) {
  const items = input.items.map((i) => ({ ...i, qty: r3(i.qty), unitPrice: r3(i.unitPrice) }));
  const subtotal = r3(items.reduce((n, i) => n + i.qty * i.unitPrice, 0));
  const deduct = input.deductVisitFee ?? r.visitFeePolicy === 'DEDUCTIBLE';
  const discount = Math.min(r3(input.discount), subtotal);
  const visitFeeDeduction = deduct ? Math.min(effectiveTotal(r), subtotal - discount) : 0;
  const net = subtotal - discount - visitFeeDeduction;
  const total = r3(net * (1 + input.taxPercent / 100));
  return { items, subtotal, discount, visitFeeDeduction: r3(visitFeeDeduction), total };
}

const quoteData = (input: z.infer<typeof quoteInput>, t: ReturnType<typeof quoteTotals>) => ({
  title: input.title,
  items: t.items,
  subtotal: t.subtotal,
  discount: t.discount,
  visitFeeDeduction: t.visitFeeDeduction,
  total: t.total,
  taxPercent: input.taxPercent,
  notes: input.notes,
  durationDays: input.durationDays ?? null,
  paymentTerms: input.paymentTerms,
  warranty: input.warranty,
  exclusions: input.exclusions,
  reportId: input.reportId ?? null,
  validUntil: input.validUntil ? ammanToUtc(input.validUntil, '23:59') : null,
});

const canApproveQuotes = (req: Request) => req.auth!.perms.includes('quotes.approve');

/** إرسال نسخة معتمدة: تُجمَّد نسختها كما رآها العميل */
async function sendQuote(req: Request, r: { id: string; status: ServiceRequestStatus; customerId: string; phone: string; number: number }, quote: { id: string; number: number; version: number; title: string; total: Prisma.Decimal | number }) {
  const a = actor(req);
  await prisma.$transaction(async (tx) => {
    const q = await tx.serviceQuote.findUniqueOrThrow({ where: { id: quote.id } });
    const { sentSnapshot: _s, ...frozen } = q;
    await tx.serviceQuote.update({ where: { id: quote.id }, data: { status: 'SENT', sentAt: new Date(), sentSnapshot: JSON.parse(JSON.stringify(frozen)) } });
    await logEvent(tx, r.id, { kind: 'quote', note: `إرسال عرض السعر رقم ${quote.number}${quote.version > 1 ? ` (نسخة ${quote.version})` : ''}${quote.title ? ` — ${quote.title}` : ''} — ${Number(quote.total)} د.أ`, actorId: a.id, actorName: a.name });
    await advanceStatus(tx, r, 'AWAITING_APPROVAL', a);
  });
  await advanceLeadForCustomer(r.customerId, 'PROPOSAL_SENT', `أُرسل عرض سعر بقيمة ${Number(quote.total)} د.أ`, Number(quote.total));
  await tellCustomer(r, `${quote.title || 'عرض سعر'} — طلب #${r.number}`, `أرسلنا لك عرض سعر${quote.title ? ` (${quote.title})` : ''} بقيمة ${Number(quote.total)} د.أ. راجعه ووافق عليه أو ارفضه من حسابك.`);
}

/** الإرسال يحتاج نسخة معتمدة للإرسال، أو موظفًا يملك صلاحية الاعتماد */
function assertSendable(req: Request, status: string) {
  if (status === 'APPROVED_TO_SEND') return;
  if (status === 'DRAFT' && canApproveQuotes(req)) return;
  throw badRequest('عرض السعر يحتاج اعتمادًا قبل الإرسال', { code: 'NEEDS_APPROVAL' });
}

serviceRequestsAdminRouter.post(
  '/:id/quotes',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('quotes.manage') && !req.auth!.perms.includes('services.requests')) throw badRequest('لا تملك صلاحية إنشاء عروض الأسعار');
    const input = quoteInput.parse(req.body);
    const r = await load(req.params.id);
    if (r.status === 'CANCELLED') throw badRequest('الطلب ملغي');
    if (input.send) assertSendable(req, 'DRAFT');
    const t = quoteTotals(r, input);
    const quote = await prisma.$transaction(async (tx) => {
      const last = await tx.serviceQuote.findFirst({ where: { requestId: r.id }, orderBy: { number: 'desc' }, select: { number: true } });
      return tx.serviceQuote.create({ data: { requestId: r.id, number: (last?.number ?? 0) + 1, ...quoteData(input, t), createdById: req.auth!.sub } });
    });
    if (input.send) await sendQuote(req, r, quote);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create_quote', entity: 'service_request', entityId: r.id, meta: { quote: quote.number, total: t.total } });
    ok(res, { id: quote.id, number: quote.number, version: quote.version, ...t }, 201);
  }),
);

/**
 * تعديل العرض: المسودة تُعدَّل مباشرة. بعد الإرسال (أو الاعتماد) يُنشأ إصدار جديد بنفس الرقم ويصبح السابق "معدّلًا"،
 * ولا تنتقل موافقة قديمة إلى النسخة الجديدة (البند 22/4).
 */
serviceRequestsAdminRouter.patch(
  '/:id/quotes/:quoteId',
  asyncHandler(async (req, res) => {
    const input = quoteInput.parse(req.body);
    const r = await load(req.params.id);
    const q = await prisma.serviceQuote.findFirst({ where: { id: req.params.quoteId, requestId: r.id } });
    if (!q) throw notFound('عرض السعر غير موجود');
    if (['ACCEPTED', 'CANCELLED', 'REVISED'].includes(q.status)) throw badRequest('لا يمكن تعديل هذا العرض — أنشئ عرضًا جديدًا');
    const t = quoteTotals(r, input);
    let saved;
    if (q.status === 'DRAFT' || q.status === 'PENDING_REVIEW') {
      if (input.send) assertSendable(req, 'DRAFT');
      saved = await prisma.serviceQuote.update({ where: { id: q.id }, data: { ...quoteData(input, t), status: 'DRAFT' } });
    } else {
      saved = await prisma.$transaction(async (tx) => {
        await tx.serviceQuote.update({ where: { id: q.id }, data: { status: 'REVISED' } });
        return tx.serviceQuote.create({
          data: { requestId: r.id, number: q.number, version: q.version + 1, rootId: q.rootId ?? q.id, ...quoteData(input, t), createdById: req.auth!.sub },
        });
      });
      await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'revise_quote', entity: 'service_request', entityId: r.id, before: { quote: q.number, version: q.version, total: Number(q.total) }, after: { version: saved.version, total: t.total } });
      if (input.send) assertSendable(req, 'DRAFT');
    }
    if (input.send) await sendQuote(req, r, saved);
    ok(res, { id: saved.id, version: saved.version, ...t });
  }),
);

/** إرسال للمراجعة / اعتماد للإرسال / إرسال / إلغاء */
serviceRequestsAdminRouter.post(
  '/:id/quotes/:quoteId/:action(submit|approve|send|cancel)',
  asyncHandler(async (req, res) => {
    const r = await load(req.params.id);
    const q = await prisma.serviceQuote.findFirst({ where: { id: req.params.quoteId, requestId: r.id } });
    if (!q) throw notFound('عرض السعر غير موجود');
    const action = req.params.action;
    if (action === 'submit') {
      if (q.status !== 'DRAFT') throw badRequest('العرض ليس مسودة');
      await prisma.serviceQuote.update({ where: { id: q.id }, data: { status: 'PENDING_REVIEW' } });
    } else if (action === 'approve') {
      if (!canApproveQuotes(req)) throw badRequest('اعتماد العروض يحتاج صلاحية خاصة');
      if (!['DRAFT', 'PENDING_REVIEW'].includes(q.status)) throw badRequest('لا يمكن اعتماد هذا العرض');
      await prisma.serviceQuote.update({ where: { id: q.id }, data: { status: 'APPROVED_TO_SEND', reviewedById: req.auth!.sub } });
    } else if (action === 'send') {
      assertSendable(req, q.status);
      await sendQuote(req, r, q);
    } else {
      if (q.status === 'ACCEPTED') throw badRequest('العرض مقبول — لا يُلغى، أنشئ تسوية أو عرضًا جديدًا');
      const { reason } = z.object({ reason: z.string().trim().min(3, 'اكتب سبب الإلغاء').max(300) }).parse(req.body);
      await prisma.serviceQuote.update({ where: { id: q.id }, data: { status: 'CANCELLED' } });
      await logEvent(prisma, r.id, { kind: 'quote', note: `إلغاء عرض السعر رقم ${q.number} — ${reason}`, actorId: req.auth!.sub, actorName: req.auth!.name });
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: `quote_${action}`, entity: 'service_request', entityId: r.id, meta: { quote: q.number, version: q.version } });
    ok(res, { ok: true });
  }),
);

/** سجل موافقات العميل على العرض (كل نسخة) */
serviceRequestsAdminRouter.get(
  '/:id/quotes/:quoteId/approvals',
  asyncHandler(async (req, res) => {
    const rows = await prisma.quoteApproval.findMany({ where: { quote: { requestId: req.params.id, number: (await prisma.serviceQuote.findUniqueOrThrow({ where: { id: req.params.quoteId } })).number } }, orderBy: { createdAt: 'desc' } });
    ok(res, rows.map((x) => ({ ...x, total: Number(x.total) })));
  }),
);

serviceRequestsAdminRouter.delete(
  '/:id/quotes/:quoteId',
  asyncHandler(async (req, res) => {
    const q = await prisma.serviceQuote.findFirst({ where: { id: req.params.quoteId, requestId: req.params.id } });
    if (!q) throw notFound('عرض السعر غير موجود');
    if (q.status !== 'DRAFT' || q.version > 1) throw badRequest('لا يمكن حذف عرض سعر بعد إرساله — يمكن إلغاؤه');
    await prisma.serviceQuote.delete({ where: { id: q.id } });
    ok(res, { deleted: true });
  }),
);
