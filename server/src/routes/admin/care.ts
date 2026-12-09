import { Prisma, type CareStatus } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import { notify } from '../../services/notifications.service';

/**
 * FARJAR CARE (البند التاسع): باقات الصيانة الدورية وعقودها وجدول زياراتها.
 * - شروط الباقة تُحفظ في العقد كما وقت التعاقد (تعديل الباقة لا يغير العقود القائمة).
 * - الإلغاء لا يتم دون سبب، ويُحفظ أثره المالي والتعاقدي (البند 22/32).
 */
export const careRouter = Router();

const n = (x: Prisma.Decimal | number | null | undefined) => Number(x ?? 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const CARE_STATUS_AR: Record<CareStatus, string> = { DRAFT: 'بانتظار التفعيل', ACTIVE: 'نشط', SUSPENDED: 'معلق', EXPIRED: 'منتهي', CANCELLED: 'ملغى', RENEWED: 'مُجدد' };
const addMonths = (d: Date, m: number) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + m);
  return x;
};

// ───────────── الباقات ─────────────

const planInput = z.object({
  name: z.string().trim().min(2, 'اكتب اسم الباقة').max(100),
  description: z.string().trim().max(2000).default(''),
  visitsPerYear: z.coerce.number().int().min(1, 'زيارة واحدة على الأقل').max(52),
  included: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
  excluded: z.array(z.string().trim().min(1).max(200)).max(40).default([]),
  limits: z.string().trim().max(2000).default(''),
  price: z.coerce.number().min(0).max(1_000_000),
  durationMonths: z.coerce.number().int().min(1).max(60).default(12),
  renewalTerms: z.string().trim().max(2000).default(''),
  cancellationTerms: z.string().trim().max(2000).default(''),
  priority: z.enum(['STANDARD', 'HIGH', 'URGENT']).default('STANDARD'),
  eligibleTypes: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  showOnHome: z.boolean().default(true),
  active: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(1000).default(0),
});

careRouter.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.carePlan.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }], include: { _count: { select: { contracts: true } } } });
    ok(res, rows.map((p) => ({ ...p, price: n(p.price) })));
  }),
);

careRouter.post(
  '/plans',
  asyncHandler(async (req, res) => {
    const input = planInput.parse(req.body);
    if (!input.excluded.length && !input.limits) throw badRequest('حدّد غير المشمول أو حدود الاستفادة — لا يُفترض أن كل إصلاح مشمول', { excluded: 'أضف غير المشمول' });
    const p = await prisma.carePlan.create({ data: input });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'care_plan', entityId: p.id, after: { name: p.name, price: input.price } });
    ok(res, p, 201);
  }),
);

careRouter.patch(
  '/plans/:id',
  asyncHandler(async (req, res) => {
    const input = planInput.partial().parse(req.body);
    const before = await prisma.carePlan.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('الباقة غير موجودة');
    const p = await prisma.carePlan.update({ where: { id: before.id }, data: input });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'care_plan', entityId: p.id, before: { price: n(before.price), visitsPerYear: before.visitsPerYear }, after: input as Prisma.InputJsonValue });
    ok(res, p);
  }),
);

// ───────────── العقود ─────────────

async function contractFinance(id: string) {
  const invoices = await prisma.invoice.findMany({ where: { careContractId: id, status: { not: 'CANCELLED' } }, select: { id: true, number: true, status: true, total: true, dueDate: true } });
  const issued = invoices.filter((i) => i.status !== 'DRAFT');
  const ids = issued.map((i) => i.id);
  const [paid, credited] = await Promise.all([
    prisma.receipt.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
    prisma.creditNote.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
  ]);
  const invoiced = r3(issued.reduce((a, i) => a + n(i.total), 0) - n(credited._sum.amount));
  return { invoices: invoices.map((i) => ({ ...i, total: n(i.total) })), invoiced, paid: r3(n(paid._sum.amount)), outstanding: r3(invoiced - n(paid._sum.amount)) };
}

careRouter.get(
  '/contracts',
  asyncHandler(async (req, res) => {
    const q = z.object({ status: z.string().optional(), customerId: z.string().optional(), q: z.string().trim().optional() }).parse(req.query);
    const rows = await prisma.careContract.findMany({
      where: {
        ...(q.status ? { status: q.status as CareStatus } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { customer: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      },
      include: { customer: { select: { id: true, name: true, phone: true } }, plan: { select: { name: true } }, visits: { select: { status: true, dueDate: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const now = new Date();
    ok(res, rows.map(({ visits, ...c }) => ({
      ...c,
      value: n(c.value),
      statusLabel: CARE_STATUS_AR[c.status],
      visitsTotal: visits.filter((v) => v.status !== 'CANCELLED').length,
      visitsDone: visits.filter((v) => v.status === 'DONE').length,
      visitsOverdue: visits.filter((v) => (v.status === 'SCHEDULED' || v.status === 'BOOKED') && v.dueDate < now).length,
      daysLeft: Math.ceil((c.endDate.getTime() - now.getTime()) / 86400000),
    })));
  }),
);

careRouter.get(
  '/contracts/:id',
  asyncHandler(async (req, res) => {
    const c = await prisma.careContract.findUnique({ where: { id: req.params.id }, include: { customer: { select: { id: true, name: true, phone: true, email: true } }, plan: true, visits: { orderBy: [{ dueDate: 'asc' }] } } });
    if (!c) throw notFound('العقد غير موجود');
    const [properties, fin, renewal, users] = await Promise.all([
      prisma.property.findMany({ where: { id: { in: c.propertyIds } }, select: { id: true, code: true, title: true, area: true, address: true } }),
      contractFinance(c.id),
      prisma.careContract.findUnique({ where: { renewalOfId: c.id }, select: { id: true, number: true, status: true } }),
      prisma.user.findMany({ where: { id: { in: [c.createdById, c.cancelledById].filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } }),
    ]);
    const previous = c.renewalOfId ? await prisma.careContract.findUnique({ where: { id: c.renewalOfId }, select: { id: true, number: true } }) : null;
    const active = c.visits.filter((v) => v.status !== 'CANCELLED');
    ok(res, {
      ...c,
      value: n(c.value),
      plan: { ...c.plan, price: n(c.plan.price) },
      statusLabel: CARE_STATUS_AR[c.status],
      properties,
      finance: fin,
      renewal,
      previous,
      visitsTotal: active.length,
      visitsDone: active.filter((v) => v.status === 'DONE').length,
      visitsRemaining: active.filter((v) => v.status === 'SCHEDULED' || v.status === 'BOOKED').length,
      users: Object.fromEntries(users.map((u) => [u.id, u.name])),
    });
  }),
);

const contractInput = z.object({
  customerId: z.string().min(1, 'اختر العميل'),
  planId: z.string().min(1, 'اختر الباقة'),
  propertyIds: z.array(z.string().min(1)).min(1, 'اختر عقارًا واحدًا على الأقل').max(50),
  startDate: z.coerce.date(),
  value: z.coerce.number().min(0).max(10_000_000).optional(),
  notes: z.string().trim().max(3000).default(''),
});

async function assertProperties(customerId: string, propertyIds: string[], eligible: string[]) {
  const links = await prisma.propertyContact.findMany({ where: { customerId, propertyId: { in: propertyIds }, revokedAt: null }, include: { property: { select: { id: true, type: true, status: true, title: true } } } });
  if (links.length !== new Set(propertyIds).size) throw badRequest('عقار غير مرتبط بالعميل', { propertyIds: 'اختر من عقارات العميل' });
  const bad = links.find((l) => l.property.status !== 'ACTIVE' || (eligible.length && !eligible.includes(l.property.type)));
  if (bad) throw badRequest(`العقار «${bad.property.title}» غير مؤهل لهذه الباقة`, { propertyIds: 'نوع العقار غير مؤهل' });
}

const snapshot = (p: Prisma.CarePlanGetPayload<object>) => JSON.parse(JSON.stringify({ ...p, price: n(p.price) })) as Prisma.InputJsonValue;

careRouter.post(
  '/contracts',
  asyncHandler(async (req, res) => {
    const input = contractInput.parse(req.body);
    const plan = await prisma.carePlan.findUnique({ where: { id: input.planId } });
    if (!plan || !plan.active) throw badRequest('الباقة غير متاحة', { planId: 'الباقة غير متاحة' });
    await assertProperties(input.customerId, input.propertyIds, plan.eligibleTypes);
    const c = await prisma.$transaction(async (tx) =>
      tx.careContract.create({
        data: {
          number: await nextRef(tx, 'CARE'), customerId: input.customerId, planId: plan.id, planSnapshot: snapshot(plan), propertyIds: [...new Set(input.propertyIds)],
          startDate: input.startDate, endDate: addMonths(input.startDate, plan.durationMonths), value: input.value ?? n(plan.price) * new Set(input.propertyIds).size, notes: input.notes, createdById: req.auth!.sub,
        },
      }),
    );
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'care_contract', entityId: c.id, after: { number: c.number, value: n(c.value) }, ip: clientIp(req) });
    ok(res, c, 201);
  }),
);

/** التفعيل: يولّد جدول الزيارات موزعًا على مدة العقد لكل عقار */
careRouter.post(
  '/contracts/:id/activate',
  asyncHandler(async (req, res) => {
    const c = await prisma.careContract.findUnique({ where: { id: req.params.id } });
    if (!c) throw notFound('العقد غير موجود');
    if (c.status !== 'DRAFT') throw conflict('العقد مفعّل مسبقًا');
    const plan = c.planSnapshot as { visitsPerYear: number; durationMonths: number; name: string };
    const count = Math.max(1, Math.round((plan.visitsPerYear * plan.durationMonths) / 12));
    const span = c.endDate.getTime() - c.startDate.getTime();
    await prisma.$transaction(async (tx) => {
      const u = await tx.careContract.updateMany({ where: { id: c.id, status: 'DRAFT' }, data: { status: 'ACTIVE', activatedAt: new Date() } });
      if (!u.count) throw conflict('العقد مفعّل مسبقًا');
      const rows: Prisma.CareVisitCreateManyInput[] = [];
      for (const propertyId of c.propertyIds) for (let i = 0; i < count; i++) rows.push({ contractId: c.id, propertyId, seq: i + 1, dueDate: new Date(c.startDate.getTime() + ((i + 0.5) * span) / count) });
      await tx.careVisit.createMany({ data: rows });
      if (c.renewalOfId) await tx.careContract.updateMany({ where: { id: c.renewalOfId, status: { in: ['ACTIVE', 'EXPIRED'] } }, data: { status: 'RENEWED' } });
    });
    await notify(prisma, [{ type: 'CUSTOMER', customerId: c.customerId }], { title: 'تفعيل اشتراك FARJAR CARE', body: `تم تفعيل اشتراكك ${c.number} — يمكنك متابعة جدول الزيارات الدورية من حسابك.`, link: '/account?tab=care' });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'activate', entity: 'care_contract', entityId: c.id, after: { visits: count * c.propertyIds.length }, ip: clientIp(req) });
    ok(res, { activated: true, visits: count * c.propertyIds.length });
  }),
);

careRouter.post(
  '/contracts/:id/:action(suspend|resume)',
  asyncHandler(async (req, res) => {
    const suspend = req.params.action === 'suspend';
    const { reason } = z.object({ reason: z.string().trim().max(1000).default('') }).parse(req.body ?? {});
    if (suspend && reason.length < 3) throw badRequest('اكتب سبب التعليق', { reason: 'اكتب السبب' });
    const u = await prisma.careContract.updateMany({ where: { id: req.params.id, status: suspend ? 'ACTIVE' : 'SUSPENDED' }, data: { status: suspend ? 'SUSPENDED' : 'ACTIVE', suspendReason: suspend ? reason : null } });
    if (!u.count) throw conflict(suspend ? 'يُعلق العقد النشط فقط' : 'العقد ليس معلقًا');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: req.params.action, entity: 'care_contract', entityId: req.params.id, reason: reason || null, ip: clientIp(req) });
    ok(res, { status: suspend ? 'SUSPENDED' : 'ACTIVE' });
  }),
);

/** الإلغاء: سبب إلزامي، ويُحفظ الأثر المالي (المفوتر، المحصل، المستحق) والتعاقدي (الزيارات المنفذة والمتبقية) */
careRouter.post(
  '/contracts/:id/cancel',
  asyncHandler(async (req, res) => {
    const input = z.object({
      reason: z.string().trim().min(5, 'اكتب سبب الإلغاء'),
      effectiveDate: z.coerce.date().optional(),
      refundDue: z.coerce.number().min(0).max(10_000_000).default(0),
      settlementNote: z.string().trim().min(3, 'اكتب التسوية المالية المتفق عليها (حتى لو لا يوجد مبلغ)').max(2000),
    }).parse(req.body ?? {});
    const c = await prisma.careContract.findUnique({ where: { id: req.params.id }, include: { visits: true } });
    if (!c) throw notFound('العقد غير موجود');
    if (['CANCELLED', 'RENEWED', 'EXPIRED'].includes(c.status)) throw conflict('لا يُلغى عقد منتهٍ أو ملغى');
    const fin = await contractFinance(c.id);
    if (input.refundDue > fin.paid + 0.0005) throw badRequest('المبلغ المسترد أكبر من المحصل', { refundDue: `المحصل ${fin.paid}` });
    const done = c.visits.filter((v) => v.status === 'DONE').length;
    const remaining = c.visits.filter((v) => v.status === 'SCHEDULED' || v.status === 'BOOKED').length;
    const effect = {
      effectiveDate: (input.effectiveDate ?? new Date()).toISOString(),
      value: n(c.value),
      invoiced: fin.invoiced,
      paid: fin.paid,
      outstanding: fin.outstanding,
      refundDue: input.refundDue,
      visitsDone: done,
      visitsCancelled: remaining,
      settlementNote: input.settlementNote,
      openInvoices: fin.invoices.filter((i) => i.status === 'ISSUED' || i.status === 'PARTIAL').map((i) => i.number),
    };
    await prisma.$transaction(async (tx) => {
      const u = await tx.careContract.updateMany({ where: { id: c.id, status: c.status }, data: { status: 'CANCELLED', cancelReason: input.reason, cancelledAt: new Date(), cancelledById: req.auth!.sub, cancellation: effect } });
      if (!u.count) throw conflict('تغيرت حالة العقد — أعد المحاولة');
      await tx.careVisit.updateMany({ where: { contractId: c.id, status: { in: ['SCHEDULED', 'BOOKED'] } }, data: { status: 'CANCELLED', note: 'أُلغي مع العقد' } });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'cancel', entity: 'care_contract', entityId: c.id, before: { status: c.status }, after: effect, reason: input.reason, ip: clientIp(req) });
    ok(res, { cancelled: true, effect });
  }),
);

/** التجديد: عقد جديد (مسودة) يبدأ بعد انتهاء الحالي بشروط الباقة الحالية — مرة واحدة لكل عقد */
careRouter.post(
  '/contracts/:id/renew',
  asyncHandler(async (req, res) => {
    const c = await prisma.careContract.findUnique({ where: { id: req.params.id } });
    if (!c) throw notFound('العقد غير موجود');
    if (!['ACTIVE', 'EXPIRED'].includes(c.status)) throw conflict('يُجدد العقد النشط أو المنتهي فقط');
    const plan = await prisma.carePlan.findUniqueOrThrow({ where: { id: c.planId } });
    const start = c.endDate > new Date() ? c.endDate : new Date();
    try {
      const r = await prisma.$transaction(async (tx) =>
        tx.careContract.create({
          data: { number: await nextRef(tx, 'CARE'), customerId: c.customerId, planId: plan.id, planSnapshot: snapshot(plan), propertyIds: c.propertyIds, startDate: start, endDate: addMonths(start, plan.durationMonths), value: n(plan.price) * c.propertyIds.length, renewalOfId: c.id, createdById: req.auth!.sub, notes: `تجديد للعقد ${c.number}` },
        }),
      );
      await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'renew', entity: 'care_contract', entityId: c.id, after: { renewal: r.number }, ip: clientIp(req) });
      ok(res, r, 201);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('يوجد تجديد لهذا العقد مسبقًا');
      throw e;
    }
  }),
);

/** فاتورة اشتراك (مسودة في النظام المالي) — لا تتجاوز مجموع الفواتير قيمة العقد */
careRouter.post(
  '/contracts/:id/invoice',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('finance.create')) throw forbidden('إنشاء الفاتورة يحتاج صلاحية مالية');
    const { amount, dueDate } = z.object({ amount: z.coerce.number().positive().max(10_000_000).optional(), dueDate: z.coerce.date().nullable().optional() }).parse(req.body ?? {});
    const c = await prisma.careContract.findUnique({ where: { id: req.params.id } });
    if (!c) throw notFound('العقد غير موجود');
    if (c.status === 'CANCELLED') throw conflict('العقد ملغى');
    const already = n((await prisma.invoice.aggregate({ where: { careContractId: c.id, status: { not: 'CANCELLED' } }, _sum: { total: true } }))._sum.total);
    const value = amount ?? r3(n(c.value) - already);
    if (value <= 0 || already + value > n(c.value) + 0.0005) throw conflict(`فواتير العقد (${already}) تغطي قيمته`, { code: 'OVER_CONTRACT' });
    const plan = c.planSnapshot as { name: string };
    const inv = await prisma.invoice.create({
      data: {
        customerId: c.customerId, propertyId: c.propertyIds[0] ?? null, careContractId: c.id, kind: 'SUBSCRIPTION', dueDate: dueDate ?? c.startDate,
        items: [{ description: `اشتراك FARJAR CARE — ${plan.name} (${c.number})`, qty: 1, unitPrice: value }], subtotal: value, total: value, createdById: req.auth!.sub,
      },
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'invoice', entityId: inv.id, after: { careContract: c.number, total: value }, ip: clientIp(req) });
    ok(res, inv, 201);
  }),
);

// ───────────── الزيارات الدورية ─────────────

careRouter.get(
  '/visits',
  asyncHandler(async (req, res) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const until = new Date(Date.now() + days * 86400000);
    const rows = await prisma.careVisit.findMany({
      where: { status: { in: ['SCHEDULED', 'BOOKED'] }, dueDate: { lte: until }, contract: { status: 'ACTIVE' } },
      include: { contract: { select: { id: true, number: true, customer: { select: { id: true, name: true, phone: true } } } } },
      orderBy: { dueDate: 'asc' },
      take: 300,
    });
    const props = await prisma.property.findMany({ where: { id: { in: rows.map((r) => r.propertyId) } }, select: { id: true, code: true, title: true, area: true } });
    const now = new Date();
    ok(res, rows.map((v) => ({ ...v, property: props.find((p) => p.id === v.propertyId) ?? null, overdue: v.dueDate < now })));
  }),
);

careRouter.patch(
  '/visits/:id',
  asyncHandler(async (req, res) => {
    const input = z.object({
      status: z.enum(['SCHEDULED', 'BOOKED', 'DONE', 'MISSED', 'CANCELLED']).optional(),
      dueDate: z.coerce.date().optional(),
      serviceRequestId: z.string().max(40).nullable().optional(),
      note: z.string().trim().max(1000).optional(),
    }).parse(req.body);
    const v = await prisma.careVisit.findUnique({ where: { id: req.params.id }, include: { contract: { select: { status: true, customerId: true } } } });
    if (!v) throw notFound('الزيارة غير موجودة');
    if (v.contract.status !== 'ACTIVE') throw conflict('العقد غير نشط');
    if ((input.status === 'DONE' || input.status === 'MISSED' || input.status === 'CANCELLED' || input.dueDate) && !input.note && !input.serviceRequestId) {
      throw badRequest('اكتب ملاحظة أو اربط طلب الزيارة', { note: 'مطلوب' });
    }
    if (input.serviceRequestId) {
      const sr = await prisma.serviceRequest.findUnique({ where: { id: input.serviceRequestId }, select: { customerId: true, propertyId: true } });
      if (!sr || sr.propertyId !== v.propertyId) throw badRequest('الطلب لا يخص عقار الزيارة', { serviceRequestId: 'طلب غير مطابق' });
    }
    const u = await prisma.careVisit.update({ where: { id: v.id }, data: { ...input, ...(input.status === 'DONE' ? { doneAt: new Date() } : {}) } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'care_visit', entityId: v.id, before: { status: v.status, dueDate: v.dueDate.toISOString() }, after: { status: u.status, dueDate: u.dueDate.toISOString() }, reason: input.note ?? null });
    if (input.status === 'BOOKED' || (input.dueDate && +input.dueDate !== +v.dueDate)) {
      await notify(prisma, [{ type: 'CUSTOMER', customerId: v.contract.customerId }], { title: 'زيارة الصيانة الدورية', body: `موعد زيارتك الدورية: ${u.dueDate.toLocaleDateString('ar-JO', { timeZone: 'Asia/Amman' })}`, link: '/account?tab=care' });
    }
    ok(res, u);
  }),
);
