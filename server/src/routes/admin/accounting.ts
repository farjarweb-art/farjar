import { Prisma, type ExpenseCategory, type RevenueKind } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import type { Permission } from '../../lib/permissions';
import { getSettingValue, setSettingValue } from '../../services/osSettings';
import { toCsv } from './shared';

/**
 * النظام المالي (البند 12 والبند 7/4):
 * - الفاتورة منفصلة عن عرض السعر، ولا يُعد العرض إيرادًا.
 * - الترقيم يُمنح عند الإصدار فقط (لا فجوات من المسودات).
 * - لا حذف لأي سجل مالي معتمد: إلغاء/عكس/إشعار دائن بسبب موثق.
 * - صلاحيات منفصلة: finance.create للإنشاء، finance.approve للاعتماد والعكس.
 * ملاحظة: آلية الترقيم والإلغاء تحتاج مراجعة المحاسب المختص قبل اعتمادها ضريبيًا.
 */
export const accountingRouter = Router();

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const n = (x: Prisma.Decimal | number | null | undefined) => Number(x ?? 0);
const need = (req: Request, perm: Permission) => {
  if (!req.auth!.perms.includes(perm)) throw forbidden(perm === 'finance.approve' ? 'الاعتماد يحتاج صلاحية اعتماد مالي' : 'لا تملك صلاحية إنشاء عملية مالية');
};

export const REVENUE_AR: Record<RevenueKind, string> = {
  INSPECTION: 'إيرادات الفحص',
  REPAIR: 'إيرادات الإصلاح',
  EXECUTION: 'إيرادات التنفيذ',
  MAINTENANCE: 'إيرادات الصيانة',
  SUBSCRIPTION: 'إيرادات الاشتراكات',
  OTHER: 'إيرادات خدمات أخرى',
};
export const EXPENSE_AR: Record<ExpenseCategory, string> = {
  SALARIES: 'رواتب',
  WAGES: 'أجور العمال',
  MATERIALS: 'مواد ومستلزمات',
  EQUIPMENT: 'معدات وأدوات',
  EQUIPMENT_MAINTENANCE: 'صيانة المعدات',
  FUEL_TRANSPORT: 'وقود ومواصلات',
  MARKETING: 'تسويق وإعلانات',
  TELECOM: 'اتصالات وإنترنت',
  RENT_LICENSES: 'إيجارات وتراخيص',
  ADMIN: 'مصروفات إدارية',
  PROJECT: 'مصروفات المشاريع',
  OTHER: 'مصروفات أخرى',
  REFUND: 'استرداد لعميل',
};
const METHODS = ['CASH', 'BANK_TRANSFER', 'CLIQ', 'CARD', 'OTHER'] as const;
const CATEGORIES = Object.keys(EXPENSE_AR) as ExpenseCategory[];
const KINDS = Object.keys(REVENUE_AR) as RevenueKind[];

type Tx = Prisma.TransactionClient;

/** الرصيد المستحق للفاتورة = الإجمالي − إشعارات دائنة معتمدة − مقبوضات غير معكوسة */
async function invoiceBalance(db: Tx | typeof prisma, id: string) {
  const inv = await db.invoice.findUniqueOrThrow({ where: { id }, select: { total: true, status: true } });
  const [paid, credited] = await Promise.all([
    db.receipt.aggregate({ where: { invoiceId: id, status: 'APPROVED' }, _sum: { amount: true } }),
    db.creditNote.aggregate({ where: { invoiceId: id, status: 'APPROVED' }, _sum: { amount: true } }),
  ]);
  const total = n(inv.total);
  const p = n(paid._sum.amount);
  const c = n(credited._sum.amount);
  return { total, paid: p, credited: c, balance: r3(total - p - c), status: inv.status };
}

async function refreshInvoice(db: Tx, id: string) {
  const b = await invoiceBalance(db, id);
  if (b.status === 'DRAFT' || b.status === 'CANCELLED') return b;
  const status = b.balance <= 0.0005 ? 'PAID' : b.paid > 0 ? 'PARTIAL' : 'ISSUED';
  if (status !== b.status) await db.invoice.update({ where: { id }, data: { status } });
  return { ...b, status };
}

async function accountBalance(db: Tx | typeof prisma, accountId: string) {
  const a = await db.finAccount.findUniqueOrThrow({ where: { id: accountId } });
  const [inR, outV] = await Promise.all([
    db.receipt.aggregate({ where: { accountId, status: 'APPROVED' }, _sum: { amount: true } }),
    db.voucher.aggregate({ where: { accountId, status: 'APPROVED' }, _sum: { amount: true } }),
  ]);
  return r3(n(a.openingBalance) + n(inR._sum.amount) - n(outV._sum.amount));
}

// ───────────── الصناديق والحسابات البنكية ─────────────

accountingRouter.get(
  '/accounts',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.finAccount.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }] });
    ok(res, await Promise.all(rows.map(async (a) => ({ ...a, openingBalance: n(a.openingBalance), balance: await accountBalance(prisma, a.id) }))));
  }),
);

const accountInput = z.object({
  name: z.string().trim().min(2, 'اكتب اسم الحساب').max(100),
  kind: z.enum(['CASH', 'BANK']).default('CASH'),
  bankName: z.string().trim().max(100).default(''),
  iban: z.string().trim().max(40).default(''),
  openingBalance: z.coerce.number().min(0).max(100_000_000).default(0),
});

accountingRouter.post(
  '/accounts',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const input = accountInput.parse(req.body);
    const a = await prisma.finAccount.create({ data: input });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'fin_account', entityId: a.id, after: input, ip: clientIp(req) });
    ok(res, a, 201);
  }),
);

accountingRouter.patch(
  '/accounts/:id',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    // الرصيد الافتتاحي لا يُعدل بعد وجود حركات — التصحيح بسند
    const input = accountInput.pick({ name: true, bankName: true, iban: true }).partial().extend({ active: z.boolean().optional() }).parse(req.body);
    const a = await prisma.finAccount.update({ where: { id: req.params.id }, data: input });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'fin_account', entityId: a.id, after: input, ip: clientIp(req) });
    ok(res, a);
  }),
);

// ───────────── الفواتير ─────────────

const itemInput = z.object({
  description: z.string().trim().min(1).max(300),
  qty: z.coerce.number().positive().max(100000),
  unitPrice: z.coerce.number().min(0).max(10_000_000),
});
const invoiceInput = z.object({
  customerId: z.string().min(1, 'اختر العميل'),
  propertyId: z.string().max(40).nullable().optional(),
  projectId: z.string().max(40).nullable().optional(),
  serviceRequestId: z.string().max(40).nullable().optional(),
  quoteId: z.string().max(40).nullable().optional(),
  kind: z.enum(KINDS as [RevenueKind, ...RevenueKind[]]).default('OTHER'),
  dueDate: z.coerce.date().nullable().optional(),
  items: z.array(itemInput).min(1, 'أضف بندًا واحدًا على الأقل').max(100),
  discount: z.coerce.number().min(0).max(10_000_000).default(0),
  taxPercent: z.coerce.number().min(0).max(100).default(0),
  notes: z.string().trim().max(2000).default(''),
});

function totals(items: z.infer<typeof itemInput>[], discount: number, taxPercent: number) {
  const subtotal = r3(items.reduce((a, i) => a + i.qty * i.unitPrice, 0));
  if (discount > subtotal) throw badRequest('الخصم أكبر من المجموع', { discount: 'الخصم أكبر من المجموع' });
  const tax = r3(((subtotal - discount) * taxPercent) / 100);
  return { subtotal, tax, total: r3(subtotal - discount + tax) };
}

const invoiceView = async (inv: Prisma.InvoiceGetPayload<{ include: { customer: { select: { id: true; name: true; phone: true } } } }>) => ({
  ...inv,
  subtotal: n(inv.subtotal),
  discount: n(inv.discount),
  taxPercent: n(inv.taxPercent),
  tax: n(inv.tax),
  total: n(inv.total),
  kindLabel: REVENUE_AR[inv.kind],
  ...(({ total: _t, ...b }) => b)(await invoiceBalance(prisma, inv.id)),
  status: inv.status,
});

accountingRouter.get(
  '/invoices',
  asyncHandler(async (req, res) => {
    const q = z.object({ status: z.string().optional(), customerId: z.string().optional(), projectId: z.string().optional(), q: z.string().trim().optional() }).parse(req.query);
    const rows = await prisma.invoice.findMany({
      where: {
        ...(q.status ? { status: q.status as never } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.q ? { OR: [{ number: { contains: q.q, mode: 'insensitive' } }, { customer: { name: { contains: q.q, mode: 'insensitive' } } }] } : {}),
      },
      include: { customer: { select: { id: true, name: true, phone: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    ok(res, await Promise.all(rows.map(invoiceView)));
  }),
);

/** مسودة فاتورة من عرض سعر مقبول أو من مشروع (البنود تُنسخ ويمكن تعديلها قبل الإصدار) */
accountingRouter.get(
  '/invoices/prefill',
  asyncHandler(async (req, res) => {
    const q = z.object({ projectId: z.string().optional(), quoteId: z.string().optional() }).parse(req.query);
    let quoteId = q.quoteId;
    let project = null as null | { id: string; customerId: string; propertyId: string | null; requestId: string | null; contractValue: Prisma.Decimal; quoteId: string | null; code: string; title: string };
    if (q.projectId) {
      project = await prisma.project.findUnique({ where: { id: q.projectId }, select: { id: true, customerId: true, propertyId: true, requestId: true, contractValue: true, quoteId: true, code: true, title: true } });
      if (!project) throw notFound('المشروع غير موجود');
      quoteId = quoteId ?? project.quoteId ?? undefined;
    }
    const quote = quoteId ? await prisma.serviceQuote.findUnique({ where: { id: quoteId }, include: { request: { select: { customerId: true, propertyId: true } } } }) : null;
    const already = project ? n((await prisma.invoice.aggregate({ where: { projectId: project.id, status: { notIn: ['CANCELLED', 'DRAFT'] } }, _sum: { total: true } }))._sum.total) : 0;
    const items = quote
      ? ((quote.items as { description?: string; name?: string; qty?: number; quantity?: number; unitPrice?: number; price?: number }[]) ?? []).map((i) => ({ description: i.description ?? i.name ?? 'بند', qty: Number(i.qty ?? i.quantity ?? 1), unitPrice: Number(i.unitPrice ?? i.price ?? 0) }))
      : project
        ? [{ description: `${project.title} (${project.code})`, qty: 1, unitPrice: n(project.contractValue) }]
        : [];
    ok(res, {
      customerId: project?.customerId ?? quote?.request.customerId ?? null,
      propertyId: project?.propertyId ?? quote?.request.propertyId ?? null,
      projectId: project?.id ?? null,
      serviceRequestId: project?.requestId ?? quote?.requestId ?? null,
      quoteId: quote?.id ?? null,
      kind: project ? 'EXECUTION' : 'REPAIR',
      items,
      discount: quote ? n(quote.discount) : 0,
      taxPercent: quote ? n(quote.taxPercent) : 0,
      alreadyInvoiced: already,
      contractValue: project ? n(project.contractValue) : quote ? n(quote.total) : null,
    });
  }),
);

accountingRouter.get(
  '/invoices/:id',
  asyncHandler(async (req, res) => {
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id }, include: { customer: { select: { id: true, name: true, phone: true } } } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    const [receipts, credits, vouchers, property, project] = await Promise.all([
      prisma.receipt.findMany({ where: { invoiceId: inv.id }, orderBy: { receivedAt: 'asc' }, include: { account: { select: { name: true } } } }),
      prisma.creditNote.findMany({ where: { invoiceId: inv.id }, orderBy: { createdAt: 'asc' } }),
      prisma.voucher.findMany({ where: { invoiceId: inv.id }, orderBy: { date: 'asc' } }),
      inv.propertyId ? prisma.property.findUnique({ where: { id: inv.propertyId }, select: { id: true, code: true, title: true, address: true } }) : null,
      inv.projectId ? prisma.project.findUnique({ where: { id: inv.projectId }, select: { id: true, code: true, title: true } }) : null,
    ]);
    const users = await prisma.user.findMany({ where: { id: { in: [inv.createdById, inv.issuedById, inv.cancelledById, ...receipts.map((r) => r.recordedById)].filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
    ok(res, {
      ...(await invoiceView(inv)),
      receipts: receipts.map((r) => ({ ...r, amount: n(r.amount) })),
      credits: credits.map((c) => ({ ...c, amount: n(c.amount) })),
      vouchers: vouchers.map((v) => ({ ...v, amount: n(v.amount) })),
      property,
      project,
      users: Object.fromEntries(users.map((u) => [u.id, u.name])),
    });
  }),
);

async function checkLinks(input: z.infer<typeof invoiceInput>) {
  const c = await prisma.customer.findFirst({ where: { id: input.customerId, deletedAt: null }, select: { id: true } });
  if (!c) throw badRequest('العميل غير موجود', { customerId: 'العميل غير موجود' });
  if (input.projectId) {
    const p = await prisma.project.findUnique({ where: { id: input.projectId }, select: { customerId: true } });
    if (!p || p.customerId !== input.customerId) throw badRequest('المشروع لا يخص هذا العميل', { projectId: 'المشروع لا يخص هذا العميل' });
  }
}

accountingRouter.post(
  '/invoices',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const input = invoiceInput.parse(req.body);
    await checkLinks(input);
    const t = totals(input.items, input.discount, input.taxPercent);
    const inv = await prisma.invoice.create({
      data: { ...input, items: input.items, ...t, createdById: req.auth!.sub },
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'invoice', entityId: inv.id, after: { total: t.total, kind: input.kind }, ip: clientIp(req) });
    ok(res, inv, 201);
  }),
);

accountingRouter.put(
  '/invoices/:id',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    if (inv.status !== 'DRAFT') throw conflict('لا تُعدل الفاتورة بعد إصدارها — استخدم إشعارًا دائنًا أو ألغِها بسبب موثق', { code: 'LOCKED' });
    const input = invoiceInput.parse(req.body);
    await checkLinks(input);
    const t = totals(input.items, input.discount, input.taxPercent);
    const updated = await prisma.invoice.update({ where: { id: inv.id }, data: { ...input, items: input.items, ...t } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'invoice', entityId: inv.id, before: { total: n(inv.total) }, after: { total: t.total }, ip: clientIp(req) });
    ok(res, updated);
  }),
);

/** حذف المسودة فقط (لم تأخذ رقمًا بعد) */
accountingRouter.delete(
  '/invoices/:id',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    if (inv.status !== 'DRAFT') throw conflict('لا تُحذف فاتورة صادرة', { code: 'LOCKED' });
    await prisma.invoice.delete({ where: { id: inv.id } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'delete_draft', entity: 'invoice', entityId: inv.id, ip: clientIp(req) });
    ok(res, { deleted: true });
  }),
);

/** الإصدار: يمنح رقمًا تسلسليًا ويقفل القيمة. تحذير إن تجاوزت فواتير المشروع قيمته */
accountingRouter.post(
  '/invoices/:id/issue',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const { allowOver } = z.object({ allowOver: z.boolean().default(false) }).parse(req.body ?? {});
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    if (inv.status !== 'DRAFT') throw conflict('الفاتورة صادرة مسبقًا');
    if (inv.projectId && !allowOver) {
      const p = await prisma.project.findUniqueOrThrow({ where: { id: inv.projectId }, select: { contractValue: true } });
      const before = n((await prisma.invoice.aggregate({ where: { projectId: inv.projectId, status: { notIn: ['CANCELLED', 'DRAFT'] } }, _sum: { total: true } }))._sum.total);
      if (n(p.contractValue) > 0 && before + n(inv.total) > n(p.contractValue) + 0.0005) {
        throw conflict(`مجموع فواتير المشروع (${r3(before + n(inv.total))}) يتجاوز قيمته (${n(p.contractValue)})`, { code: 'OVER_CONTRACT' });
      }
    }
    const updated = await prisma.$transaction(async (tx) => {
      const number = await nextRef(tx, 'INV');
      const u = await tx.invoice.updateMany({ where: { id: inv.id, status: 'DRAFT' }, data: { status: 'ISSUED', number, issueDate: new Date(), issuedById: req.auth!.sub } });
      if (!u.count) throw conflict('الفاتورة صادرة مسبقًا');
      return tx.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'issue', entity: 'invoice', entityId: inv.id, after: { number: updated.number, total: n(updated.total) }, reason: allowOver ? 'تجاوز قيمة المشروع' : null, ip: clientIp(req) });
    ok(res, updated);
  }),
);

/** الإلغاء: بسبب موثق وصلاحية اعتماد، وبعد عكس أي مقبوضات عليها */
accountingRouter.post(
  '/invoices/:id/cancel',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const { reason } = z.object({ reason: z.string().trim().min(5, 'اكتب سبب الإلغاء').max(1000) }).parse(req.body ?? {});
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    if (inv.status === 'DRAFT') throw conflict('المسودة تُحذف ولا تُلغى');
    if (inv.status === 'CANCELLED') throw conflict('الفاتورة ملغاة مسبقًا');
    const paid = await prisma.receipt.count({ where: { invoiceId: inv.id, status: 'APPROVED' } });
    if (paid) throw conflict('على الفاتورة مقبوضات — اعكسها أو حوّلها لدفعة مقدمة أولًا', { code: 'HAS_RECEIPTS' });
    await prisma.invoice.update({ where: { id: inv.id }, data: { status: 'CANCELLED', cancelReason: reason, cancelledById: req.auth!.sub, cancelledAt: new Date() } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'cancel', entity: 'invoice', entityId: inv.id, before: { status: inv.status }, after: { status: 'CANCELLED' }, reason, ip: clientIp(req) });
    ok(res, { cancelled: true });
  }),
);

// ───────────── الإشعارات الدائنة (تسويات) ─────────────

accountingRouter.post(
  '/invoices/:id/credit-notes',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const input = z.object({ amount: z.coerce.number().positive('المبلغ يجب أن يكون أكبر من صفر').max(10_000_000), reason: z.string().trim().min(5, 'اكتب سبب التسوية').max(1000) }).parse(req.body);
    const inv = await prisma.invoice.findUnique({ where: { id: req.params.id } });
    if (!inv) throw notFound('الفاتورة غير موجودة');
    if (inv.status === 'DRAFT' || inv.status === 'CANCELLED') throw conflict('التسوية على فاتورة صادرة فقط');
    const b = await invoiceBalance(prisma, inv.id);
    if (input.amount > b.balance + 0.0005) throw conflict('مبلغ التسوية أكبر من المتبقي على الفاتورة — للمبالغ المدفوعة استخدم سند استرداد', { code: 'OVER_BALANCE' });
    const cn = await prisma.$transaction(async (tx) => tx.creditNote.create({ data: { ...input, invoiceId: inv.id, number: await nextRef(tx, 'CN'), createdById: req.auth!.sub } }));
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'credit_note', entityId: cn.id, after: { invoice: inv.number, amount: input.amount }, reason: input.reason, ip: clientIp(req) });
    ok(res, cn, 201);
  }),
);

accountingRouter.post(
  '/credit-notes/:id/:action(approve|reject)',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const cn = await prisma.creditNote.findUnique({ where: { id: req.params.id } });
    if (!cn) throw notFound('التسوية غير موجودة');
    if (cn.status !== 'PENDING') throw conflict('تم البت في التسوية مسبقًا');
    if (cn.createdById === req.auth!.sub && req.auth!.role !== 'ADMIN') throw forbidden('لا يعتمد المنشئ عمليته — يعتمدها مستخدم آخر');
    const approve = req.params.action === 'approve';
    await prisma.$transaction(async (tx) => {
      if (approve) {
        const b = await invoiceBalance(tx, cn.invoiceId);
        if (n(cn.amount) > b.balance + 0.0005) throw conflict('مبلغ التسوية أكبر من المتبقي حاليًا', { code: 'OVER_BALANCE' });
      }
      await tx.creditNote.update({ where: { id: cn.id }, data: { status: approve ? 'APPROVED' : 'REJECTED', approvedById: req.auth!.sub, approvedAt: new Date() } });
      await refreshInvoice(tx, cn.invoiceId);
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: approve ? 'approve' : 'reject', entity: 'credit_note', entityId: cn.id, ip: clientIp(req) });
    ok(res, { status: approve ? 'APPROVED' : 'REJECTED' });
  }),
);

// ───────────── سندات القبض ─────────────

const receiptInput = z.object({
  customerId: z.string().min(1, 'اختر العميل'),
  invoiceId: z.string().max(40).nullable().optional(),
  accountId: z.string().min(1, 'اختر الصندوق أو الحساب'),
  amount: z.coerce.number().positive('المبلغ يجب أن يكون أكبر من صفر').max(10_000_000),
  method: z.enum(METHODS).default('CASH'),
  reference: z.string().trim().max(100).default(''),
  receivedAt: z.coerce.date().optional(),
  note: z.string().trim().max(1000).default(''),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
  confirmDuplicate: z.boolean().default(false),
});

accountingRouter.get(
  '/receipts',
  asyncHandler(async (req, res) => {
    const q = z.object({ customerId: z.string().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const rows = await prisma.receipt.findMany({
      where: { ...(q.customerId ? { customerId: q.customerId } : {}), ...(q.from || q.to ? { receivedAt: { gte: q.from, lte: q.to } } : {}) },
      include: { customer: { select: { id: true, name: true } }, invoice: { select: { id: true, number: true } }, account: { select: { name: true } } },
      orderBy: { receivedAt: 'desc' },
      take: 300,
    });
    ok(res, rows.map((r) => ({ ...r, amount: n(r.amount) })));
  }),
);

accountingRouter.get(
  '/receipts/:id',
  asyncHandler(async (req, res) => {
    const r = await prisma.receipt.findUnique({ where: { id: req.params.id }, include: { customer: { select: { id: true, name: true, phone: true } }, invoice: { select: { id: true, number: true, total: true } }, account: { select: { name: true, kind: true } } } });
    if (!r) throw notFound('السند غير موجود');
    const by = await prisma.user.findUnique({ where: { id: r.recordedById }, select: { name: true } });
    ok(res, { ...r, amount: n(r.amount), recordedBy: by?.name ?? '—', invoice: r.invoice ? { ...r.invoice, total: n(r.invoice.total) } : null });
  }),
);

accountingRouter.post(
  '/receipts',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const input = receiptInput.parse(req.body);
    // منع التكرار عند الضغط المزدوج: نفس المفتاح يعيد السند نفسه
    if (input.idempotencyKey) {
      const dup = await prisma.receipt.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (dup) { ok(res, { ...dup, amount: n(dup.amount), duplicate: true }); return; }
    }
    // منع تسجيل التحويل نفسه مرتين (نفس المرجع والوسيلة)
    if (input.reference && input.method !== 'CASH' && !input.confirmDuplicate) {
      const same = await prisma.receipt.findFirst({ where: { method: input.method, reference: input.reference, status: 'APPROVED' }, select: { number: true } });
      if (same) throw conflict(`المرجع نفسه مسجل في السند ${same.number}`, { code: 'DUPLICATE_REFERENCE' });
    }
    const acc = await prisma.finAccount.findUnique({ where: { id: input.accountId } });
    if (!acc || !acc.active) throw badRequest('الحساب غير متاح', { accountId: 'الحساب غير متاح' });
    const receipt = await prisma.$transaction(async (tx) => {
      if (input.invoiceId) {
        const inv = await tx.invoice.findUnique({ where: { id: input.invoiceId } });
        if (!inv || inv.customerId !== input.customerId) throw badRequest('الفاتورة لا تخص هذا العميل', { invoiceId: 'الفاتورة لا تخص هذا العميل' });
        if (!['ISSUED', 'PARTIAL'].includes(inv.status)) throw conflict(inv.status === 'PAID' ? 'الفاتورة مدفوعة بالكامل' : 'لا يُقبض على فاتورة غير صادرة أو ملغاة', { code: 'INVOICE_NOT_PAYABLE' });
        // قفل صف الفاتورة لمنع دفعتين متزامنتين تتجاوزان المتبقي
        await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${inv.id} FOR UPDATE`;
        const b = await invoiceBalance(tx, inv.id);
        if (input.amount > b.balance + 0.0005) throw conflict(`المبلغ أكبر من المتبقي (${b.balance}) — سجّل الزيادة دفعة مقدمة`, { code: 'OVERPAY', balance: b.balance });
      }
      const { confirmDuplicate: _c, ...data } = input;
      const r = await tx.receipt.create({
        data: { ...data, invoiceId: input.invoiceId ?? null, advance: !input.invoiceId, receivedAt: input.receivedAt ?? new Date(), number: await nextRef(tx, 'RCV'), recordedById: req.auth!.sub },
      });
      if (input.invoiceId) await refreshInvoice(tx, input.invoiceId);
      return r;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'receipt', entityId: receipt.id, after: { number: receipt.number, amount: input.amount, method: input.method, reference: input.reference }, ip: clientIp(req) });
    ok(res, { ...receipt, amount: n(receipt.amount) }, 201);
  }),
);

/** تخصيص دفعة مقدمة لفاتورة */
accountingRouter.post(
  '/receipts/:id/allocate',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const { invoiceId } = z.object({ invoiceId: z.string().min(1) }).parse(req.body);
    const r = await prisma.receipt.findUnique({ where: { id: req.params.id } });
    if (!r || r.status !== 'APPROVED') throw notFound('السند غير متاح');
    if (r.invoiceId) throw conflict('السند مخصص لفاتورة مسبقًا');
    await prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
      if (!inv || inv.customerId !== r.customerId || !['ISSUED', 'PARTIAL'].includes(inv.status)) throw conflict('الفاتورة غير قابلة للتحصيل', { code: 'INVOICE_NOT_PAYABLE' });
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${inv.id} FOR UPDATE`;
      const b = await invoiceBalance(tx, inv.id);
      if (n(r.amount) > b.balance + 0.0005) throw conflict(`الدفعة أكبر من المتبقي (${b.balance})`, { code: 'OVERPAY' });
      await tx.receipt.update({ where: { id: r.id }, data: { invoiceId: inv.id, advance: false } });
      await refreshInvoice(tx, inv.id);
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'allocate', entity: 'receipt', entityId: r.id, after: { invoiceId }, ip: clientIp(req) });
    ok(res, { allocated: true });
  }),
);

/** عكس سند قبض (لا حذف) — بسبب موثق وصلاحية اعتماد */
accountingRouter.post(
  '/receipts/:id/reverse',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const { reason } = z.object({ reason: z.string().trim().min(5, 'اكتب سبب العكس').max(1000) }).parse(req.body ?? {});
    const r = await prisma.receipt.findUnique({ where: { id: req.params.id } });
    if (!r) throw notFound('السند غير موجود');
    if (r.status !== 'APPROVED') throw conflict('السند معكوس مسبقًا');
    await prisma.$transaction(async (tx) => {
      const u = await tx.receipt.updateMany({ where: { id: r.id, status: 'APPROVED' }, data: { status: 'REVERSED', reversedById: req.auth!.sub, reverseReason: reason, reversedAt: new Date() } });
      if (!u.count) throw conflict('السند معكوس مسبقًا');
      if (r.invoiceId) await refreshInvoice(tx, r.invoiceId);
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'reverse', entity: 'receipt', entityId: r.id, before: { status: 'APPROVED', amount: n(r.amount) }, after: { status: 'REVERSED' }, reason, ip: clientIp(req) });
    ok(res, { reversed: true });
  }),
);

// ───────────── سندات الصرف والمصروفات ─────────────

const voucherInput = z.object({
  category: z.enum(CATEGORIES as [ExpenseCategory, ...ExpenseCategory[]]),
  amount: z.coerce.number().positive('المبلغ يجب أن يكون أكبر من صفر').max(10_000_000),
  accountId: z.string().min(1, 'اختر الصندوق أو الحساب'),
  date: z.coerce.date().optional(),
  description: z.string().trim().min(3, 'اكتب سبب الصرف').max(1000),
  reference: z.string().trim().max(100).default(''),
  projectId: z.string().max(40).nullable().optional(),
  supplierId: z.string().max(40).nullable().optional(),
  employeeId: z.string().max(40).nullable().optional(),
  customerId: z.string().max(40).nullable().optional(),
  invoiceId: z.string().max(40).nullable().optional(),
  recurring: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

const voucherView = (v: Prisma.VoucherGetPayload<{ include: { account: { select: { name: true } }; project: { select: { id: true; code: true } }; supplier: { select: { name: true } } } }>) => ({
  ...v,
  amount: n(v.amount),
  categoryLabel: EXPENSE_AR[v.category],
});
const voucherInclude = { account: { select: { name: true } }, project: { select: { id: true, code: true } }, supplier: { select: { name: true } } } as const;

accountingRouter.get(
  '/vouchers',
  asyncHandler(async (req, res) => {
    const q = z.object({ status: z.string().optional(), category: z.string().optional(), projectId: z.string().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const rows = await prisma.voucher.findMany({
      where: {
        ...(q.status ? { status: q.status as never } : {}),
        ...(q.category ? { category: q.category as never } : {}),
        ...(q.projectId ? { projectId: q.projectId } : {}),
        ...(q.from || q.to ? { date: { gte: q.from, lte: q.to } } : {}),
      },
      include: voucherInclude,
      orderBy: { date: 'desc' },
      take: 300,
    });
    ok(res, rows.map(voucherView));
  }),
);

accountingRouter.get(
  '/vouchers/:id',
  asyncHandler(async (req, res) => {
    const v = await prisma.voucher.findUnique({ where: { id: req.params.id }, include: voucherInclude });
    if (!v) throw notFound('السند غير موجود');
    const users = await prisma.user.findMany({ where: { id: { in: [v.createdById, v.approvedById, v.reversedById].filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
    const [customer, employee] = await Promise.all([
      v.customerId ? prisma.customer.findUnique({ where: { id: v.customerId }, select: { id: true, name: true } }) : null,
      v.employeeId ? prisma.employee.findUnique({ where: { id: v.employeeId }, select: { id: true, name: true, code: true } }) : null,
    ]);
    ok(res, { ...voucherView(v), customer, employee, users: Object.fromEntries(users.map((u) => [u.id, u.name])) });
  }),
);

async function checkVoucherLinks(input: Partial<z.infer<typeof voucherInput>>) {
  if (input.category === 'REFUND') {
    if (!input.customerId) throw badRequest('الاسترداد يحتاج العميل', { customerId: 'اختر العميل' });
    if (!input.invoiceId) throw badRequest('الاسترداد يُربط بفاتورة', { invoiceId: 'اختر الفاتورة' });
  }
  if (input.invoiceId) {
    const inv = await prisma.invoice.findUnique({ where: { id: input.invoiceId }, select: { customerId: true } });
    if (!inv || (input.customerId && inv.customerId !== input.customerId)) throw badRequest('الفاتورة لا تخص العميل', { invoiceId: 'الفاتورة لا تخص العميل' });
  }
  if (input.projectId && !(await prisma.project.findUnique({ where: { id: input.projectId }, select: { id: true } }))) throw badRequest('المشروع غير موجود', { projectId: 'المشروع غير موجود' });
}

accountingRouter.post(
  '/vouchers',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const input = voucherInput.parse(req.body);
    if (input.idempotencyKey) {
      const dup = await prisma.voucher.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: voucherInclude });
      if (dup) { ok(res, { ...voucherView(dup), duplicate: true }); return; }
    }
    await checkVoucherLinks(input);
    const v = await prisma.$transaction(async (tx) =>
      tx.voucher.create({ data: { ...input, date: input.date ?? new Date(), number: await nextRef(tx, 'PAY'), createdById: req.auth!.sub }, include: voucherInclude }),
    );
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'voucher', entityId: v.id, after: { number: v.number, amount: input.amount, category: input.category }, ip: clientIp(req) });
    ok(res, voucherView(v), 201);
  }),
);

/** التعديل قبل الاعتماد فقط */
accountingRouter.put(
  '/vouchers/:id',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const v = await prisma.voucher.findUnique({ where: { id: req.params.id } });
    if (!v) throw notFound('السند غير موجود');
    if (v.status !== 'PENDING') throw conflict('لا يُعدل سند بعد اعتماده أو رفضه — اعكسه وأنشئ سندًا جديدًا', { code: 'LOCKED' });
    const { idempotencyKey: _k, ...input } = voucherInput.parse(req.body);
    await checkVoucherLinks(input);
    const u = await prisma.voucher.update({ where: { id: v.id }, data: input, include: voucherInclude });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'voucher', entityId: v.id, before: { amount: n(v.amount), date: v.date.toISOString() }, after: { amount: input.amount, date: (input.date ?? v.date).toISOString() }, ip: clientIp(req) });
    ok(res, voucherView(u));
  }),
);

accountingRouter.post(
  '/vouchers/:id/approve',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const { allowOverdraft } = z.object({ allowOverdraft: z.boolean().default(false) }).parse(req.body ?? {});
    const v = await prisma.voucher.findUnique({ where: { id: req.params.id } });
    if (!v) throw notFound('السند غير موجود');
    if (v.status !== 'PENDING') throw conflict('تم البت في السند مسبقًا');
    if (v.createdById === req.auth!.sub && req.auth!.role !== 'ADMIN') throw forbidden('لا يعتمد المنشئ سنده — يعتمده مستخدم آخر');
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "FinAccount" WHERE id = ${v.accountId} FOR UPDATE`;
      const bal = await accountBalance(tx, v.accountId);
      if (bal < n(v.amount) - 0.0005 && !allowOverdraft) throw conflict(`رصيد الحساب (${bal}) لا يكفي`, { code: 'INSUFFICIENT_FUNDS', balance: bal });
      if (v.category === 'REFUND' && v.invoiceId) {
        // الاسترداد لا يتجاوز ما دُفع فعلًا على الفاتورة
        const b = await invoiceBalance(tx, v.invoiceId);
        const refunded = n((await tx.voucher.aggregate({ where: { invoiceId: v.invoiceId, category: 'REFUND', status: 'APPROVED' }, _sum: { amount: true } }))._sum.amount);
        if (refunded + n(v.amount) > b.paid + 0.0005) throw conflict('الاسترداد أكبر من المبلغ المحصل على الفاتورة', { code: 'OVER_REFUND' });
      }
      const u = await tx.voucher.updateMany({ where: { id: v.id, status: 'PENDING' }, data: { status: 'APPROVED', approvedById: req.auth!.sub, approvedAt: new Date() } });
      if (!u.count) throw conflict('تم البت في السند مسبقًا');
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'approve', entity: 'voucher', entityId: v.id, after: { amount: n(v.amount) }, reason: allowOverdraft ? 'اعتماد رغم عدم كفاية الرصيد' : null, ip: clientIp(req) });
    ok(res, { status: 'APPROVED' });
  }),
);

accountingRouter.post(
  '/vouchers/:id/reject',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const { reason } = z.object({ reason: z.string().trim().min(3, 'اكتب السبب').max(1000) }).parse(req.body ?? {});
    const u = await prisma.voucher.updateMany({ where: { id: req.params.id, status: 'PENDING' }, data: { status: 'REJECTED', rejectReason: reason, approvedById: req.auth!.sub, approvedAt: new Date() } });
    if (!u.count) throw conflict('السند غير قابل للرفض');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'reject', entity: 'voucher', entityId: req.params.id, reason, ip: clientIp(req) });
    ok(res, { status: 'REJECTED' });
  }),
);

accountingRouter.post(
  '/vouchers/:id/reverse',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const { reason } = z.object({ reason: z.string().trim().min(5, 'اكتب سبب العكس').max(1000) }).parse(req.body ?? {});
    const v = await prisma.voucher.findUnique({ where: { id: req.params.id } });
    if (!v) throw notFound('السند غير موجود');
    if (v.payrollRunId) throw conflict('سند رواتب — يُعالج من مسير الرواتب');
    const u = await prisma.voucher.updateMany({ where: { id: v.id, status: 'APPROVED' }, data: { status: 'REVERSED', reversedById: req.auth!.sub, reverseReason: reason, reversedAt: new Date() } });
    if (!u.count) throw conflict('يُعكس السند المعتمد فقط');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'reverse', entity: 'voucher', entityId: v.id, before: { status: 'APPROVED', amount: n(v.amount) }, after: { status: 'REVERSED' }, reason, ip: clientIp(req) });
    ok(res, { reversed: true });
  }),
);

/** توليد المصروفات المتكررة لشهر معين كسندات بانتظار الاعتماد (لا تكرار لنفس الشهر) */
accountingRouter.post(
  '/vouchers/recurring/run',
  asyncHandler(async (req, res) => {
    need(req, 'finance.create');
    const { period } = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/, 'الصيغة YYYY-MM') }).parse(req.body ?? {});
    const templates = await prisma.voucher.findMany({ where: { recurring: true, recurringOfId: null, status: 'APPROVED' } });
    let created = 0;
    for (const t of templates) {
      try {
        await prisma.$transaction(async (tx) =>
          tx.voucher.create({
            data: {
              number: await nextRef(tx, 'PAY'), category: t.category, amount: t.amount, accountId: t.accountId, date: new Date(`${period}-01T09:00:00Z`),
              description: `${t.description} — ${period}`, projectId: t.projectId, supplierId: t.supplierId, employeeId: t.employeeId,
              recurringOfId: t.id, period, createdById: req.auth!.sub,
            },
          }),
        );
        created++;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'recurring_run', entity: 'voucher', after: { period, created } });
    ok(res, { created });
  }),
);

// ───────────── التقارير المالية ─────────────

const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** الربح المحاسبي (فواتير صادرة − تسويات − مصروفات معتمدة) والتدفق النقدي (مقبوضات − مدفوعات) والذمم */
accountingRouter.get(
  '/reports/summary',
  asyncHandler(async (req, res) => {
    const now = new Date();
    const q = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const to = q.to ?? now;
    const from = q.from ?? new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - 11, 1));
    const [invoices, credits, receipts, vouchers] = await Promise.all([
      prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL', 'PAID'] }, issueDate: { gte: from, lte: to } }, select: { kind: true, total: true, issueDate: true } }),
      prisma.creditNote.findMany({ where: { status: 'APPROVED', approvedAt: { gte: from, lte: to } }, select: { amount: true, approvedAt: true, invoice: { select: { kind: true } } } }),
      prisma.receipt.findMany({ where: { status: 'APPROVED', receivedAt: { gte: from, lte: to } }, select: { amount: true, receivedAt: true, advance: true } }),
      prisma.voucher.findMany({ where: { status: 'APPROVED', date: { gte: from, lte: to } }, select: { amount: true, date: true, category: true } }),
    ]);
    const byKind: Record<string, number> = Object.fromEntries(KINDS.map((k) => [k, 0]));
    const byCat: Record<string, number> = Object.fromEntries(CATEGORIES.map((k) => [k, 0]));
    const months: Record<string, { revenue: number; expenses: number; collected: number; paidOut: number }> = {};
    const m = (k: string) => (months[k] ??= { revenue: 0, expenses: 0, collected: 0, paidOut: 0 });
    for (const i of invoices) { byKind[i.kind] += n(i.total); m(monthKey(i.issueDate!)).revenue += n(i.total); }
    for (const c of credits) { byKind[c.invoice.kind] -= n(c.amount); m(monthKey(c.approvedAt!)).revenue -= n(c.amount); }
    for (const r of receipts) m(monthKey(r.receivedAt)).collected += n(r.amount);
    for (const v of vouchers) {
      byCat[v.category] += n(v.amount);
      m(monthKey(v.date)).paidOut += n(v.amount);
      if (v.category === 'REFUND') m(monthKey(v.date)).revenue -= n(v.amount);
      else m(monthKey(v.date)).expenses += n(v.amount);
    }
    const revenue = r3(Object.values(byKind).reduce((a, x) => a + x, 0) - byCat.REFUND);
    const expenses = r3(Object.entries(byCat).filter(([k]) => k !== 'REFUND').reduce((a, [, x]) => a + x, 0));
    const collected = r3(receipts.reduce((a, r) => a + n(r.amount), 0));
    const paidOut = r3(vouchers.reduce((a, v) => a + n(v.amount), 0));

    // الذمم المستحقة مع أعمار الديون
    const open = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] } }, select: { id: true, number: true, issueDate: true, dueDate: true, customer: { select: { id: true, name: true } } } });
    const aging = { current: 0, d30: 0, d60: 0, d90: 0 };
    const receivables: { id: string; number: string | null; customer: { id: string; name: string }; balance: number; days: number }[] = [];
    for (const i of open) {
      const b = await invoiceBalance(prisma, i.id);
      const days = Math.max(0, Math.floor((now.getTime() - (i.dueDate ?? i.issueDate ?? now).getTime()) / 86400000));
      if (days <= 0) aging.current += b.balance; else if (days <= 30) aging.d30 += b.balance; else if (days <= 60) aging.d60 += b.balance; else aging.d90 += b.balance;
      receivables.push({ id: i.id, number: i.number, customer: i.customer, balance: b.balance, days });
    }
    const advances = r3(n((await prisma.receipt.aggregate({ where: { status: 'APPROVED', advance: true, invoiceId: null }, _sum: { amount: true } }))._sum.amount));

    // الموازنة مقابل الفعلي (موازنة شهرية لكل تصنيف من الإعدادات)
    const budget = (await getSettingValue<Record<string, number>>('fin.monthlyBudget')) ?? {};
    const monthsCount = Math.max(1, Object.keys(months).length);
    ok(res, {
      from, to,
      revenue, expenses, profit: r3(revenue - expenses),
      collected, paidOut, netCash: r3(collected - paidOut),
      revenueByKind: KINDS.map((k) => ({ key: k, label: REVENUE_AR[k], amount: r3(byKind[k]) })),
      expensesByCategory: CATEGORIES.map((k) => ({ key: k, label: EXPENSE_AR[k], amount: r3(byCat[k]), budget: budget[k] != null ? r3(budget[k] * monthsCount) : null })),
      months: Object.entries(months).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ month: k, revenue: r3(v.revenue), expenses: r3(v.expenses), profit: r3(v.revenue - v.expenses), collected: r3(v.collected), paidOut: r3(v.paidOut) })),
      receivables: receivables.sort((a, b) => b.balance - a.balance).slice(0, 50),
      receivablesTotal: r3(receivables.reduce((a, x) => a + x.balance, 0)),
      aging: { current: r3(aging.current), d30: r3(aging.d30), d60: r3(aging.d60), d90: r3(aging.d90) },
      advances,
      payroll: r3(byCat.SALARIES + byCat.WAGES),
      note: 'التقارير تشغيلية وتحتاج مراجعة المحاسب المختص قبل اعتمادها محاسبيًا أو ضريبيًا',
    });
  }),
);

accountingRouter.put(
  '/budget',
  asyncHandler(async (req, res) => {
    need(req, 'finance.approve');
    const input = z.record(z.enum(CATEGORIES as [ExpenseCategory, ...ExpenseCategory[]]), z.coerce.number().min(0).max(10_000_000)).parse(req.body);
    await setSettingValue('fin.monthlyBudget', input);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'budget', after: input });
    ok(res, input);
  }),
);
accountingRouter.get('/budget', asyncHandler(async (_req, res) => ok(res, (await getSettingValue<Record<string, number>>('fin.monthlyBudget')) ?? {})));

/** تصدير السجلات المالية CSV (بصلاحية تصدير البيانات، ومُسجل في سجل التدقيق) */
accountingRouter.get(
  '/export/:kind(invoices|receipts|vouchers)',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('data.export')) throw forbidden('التصدير يحتاج صلاحية تصدير البيانات');
    const kind = req.params.kind;
    let csv = '';
    if (kind === 'invoices') {
      const rows = await prisma.invoice.findMany({ where: { status: { not: 'DRAFT' } }, include: { customer: { select: { name: true } } }, orderBy: { issueDate: 'asc' } });
      csv = toCsv(['الرقم', 'التاريخ', 'العميل', 'النوع', 'المجموع', 'الخصم', 'الضريبة', 'الإجمالي', 'الحالة', 'سبب الإلغاء'], rows.map((i) => [i.number, i.issueDate?.toISOString().slice(0, 10), i.customer.name, REVENUE_AR[i.kind], n(i.subtotal), n(i.discount), n(i.tax), n(i.total), i.status, i.cancelReason ?? '']));
    } else if (kind === 'receipts') {
      const rows = await prisma.receipt.findMany({ include: { customer: { select: { name: true } }, invoice: { select: { number: true } }, account: { select: { name: true } } }, orderBy: { receivedAt: 'asc' } });
      csv = toCsv(['الرقم', 'التاريخ', 'العميل', 'الفاتورة', 'الحساب', 'الوسيلة', 'المرجع', 'المبلغ', 'الحالة', 'سبب العكس'], rows.map((r) => [r.number, r.receivedAt.toISOString().slice(0, 10), r.customer.name, r.invoice?.number ?? 'دفعة مقدمة', r.account.name, r.method, r.reference, n(r.amount), r.status, r.reverseReason ?? '']));
    } else {
      const rows = await prisma.voucher.findMany({ include: { account: { select: { name: true } }, project: { select: { code: true } } }, orderBy: { date: 'asc' } });
      csv = toCsv(['الرقم', 'التاريخ', 'التصنيف', 'الوصف', 'الحساب', 'المشروع', 'المبلغ', 'الحالة'], rows.map((v) => [v.number, v.date.toISOString().slice(0, 10), EXPENSE_AR[v.category], v.description, v.account.name, v.project?.code ?? '', n(v.amount), v.status]));
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'export', entity: kind, ip: clientIp(req) });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind}.csv"`);
    res.send(csv);
  }),
);

export const accountingLabels = { REVENUE_AR, EXPENSE_AR };
