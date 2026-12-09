import { Prisma, type LeadSource, type LeadStage, type LostReason } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, notFound, ok } from '../../lib/http';
import { normalizePhone } from '../../lib/phone';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import { LOST_AR, SOURCE_AR, STAGE_AR, STAGE_ORDER } from '../../services/crm.service';

/** التسويق والمبيعات CRM (البند 13) — بصلاحية crm.manage */
export const crmRouter = Router();

const n = (x: Prisma.Decimal | number | null | undefined) => Number(x ?? 0);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const SOURCES = Object.keys(SOURCE_AR) as [LeadSource, ...LeadSource[]];
const STAGES = STAGE_ORDER as [LeadStage, ...LeadStage[]];
const LOSTS = Object.keys(LOST_AR) as [LostReason, ...LostReason[]];

crmRouter.get('/meta', asyncHandler(async (_req, res) => ok(res, { stages: STAGE_ORDER.map((k) => ({ key: k, label: STAGE_AR[k] })), sources: SOURCE_AR, lostReasons: LOST_AR })));

// ───────────── العملاء المحتملون ─────────────

crmRouter.get(
  '/leads',
  asyncHandler(async (req, res) => {
    const q = z.object({ stage: z.string().optional(), source: z.string().optional(), ownerId: z.string().optional(), q: z.string().trim().optional(), due: z.enum(['true']).optional(), campaignId: z.string().optional() }).parse(req.query);
    const rows = await prisma.lead.findMany({
      where: {
        ...(q.stage ? { stage: q.stage as LeadStage } : {}),
        ...(q.source ? { source: q.source as LeadSource } : {}),
        ...(q.ownerId ? { ownerId: q.ownerId === 'me' ? req.auth!.sub : q.ownerId } : {}),
        ...(q.campaignId ? { campaignId: q.campaignId } : {}),
        ...(q.due ? { nextFollowUpAt: { lte: new Date() }, stage: { notIn: ['WON', 'LOST'] } } : {}),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      include: { campaign: { select: { id: true, name: true } } },
      orderBy: [{ updatedAt: 'desc' }],
      take: 500,
    });
    const owners = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.ownerId).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
    ok(res, rows.map((l) => ({ ...l, expectedValue: n(l.expectedValue), stageLabel: STAGE_AR[l.stage], sourceLabel: SOURCE_AR[l.source], owner: owners.find((o) => o.id === l.ownerId) ?? null, overdue: Boolean(l.nextFollowUpAt && l.nextFollowUpAt < new Date() && !['WON', 'LOST'].includes(l.stage)) })));
  }),
);

const leadInput = z.object({
  name: z.string().trim().min(2, 'اكتب الاسم').max(120),
  phone: z.string().trim().min(7, 'اكتب الهاتف').max(30),
  email: z.string().trim().max(120).default(''),
  source: z.enum(SOURCES).default('OTHER'),
  campaignId: z.string().max(40).nullable().optional(),
  serviceInterest: z.string().trim().max(200).default(''),
  area: z.string().trim().max(100).default(''),
  ownerId: z.string().max(40).nullable().optional(),
  nextFollowUpAt: z.coerce.date().nullable().optional(),
  expectedValue: z.coerce.number().min(0).max(10_000_000).default(0),
  notes: z.string().trim().max(3000).default(''),
});

crmRouter.post(
  '/leads',
  asyncHandler(async (req, res) => {
    const input = leadInput.parse(req.body);
    const phone = normalizePhone(input.phone);
    if (!phone) throw badRequest('رقم الهاتف غير صحيح', { phone: 'رقم الهاتف غير صحيح' });
    // منع تكرار العميل المحتمل المفتوح نفسه
    const dup = await prisma.lead.findFirst({ where: { phone, stage: { notIn: ['WON', 'LOST'] } }, select: { id: true, code: true } });
    if (dup) throw conflict(`يوجد عميل محتمل مفتوح بهذا الرقم (${dup.code})`, { code: 'DUPLICATE_LEAD', id: dup.id });
    const customer = await prisma.customer.findUnique({ where: { phone }, select: { id: true } });
    const lead = await prisma.$transaction(async (tx) => {
      const l = await tx.lead.create({ data: { ...input, phone, code: await nextRef(tx, 'LD'), ownerId: input.ownerId ?? req.auth!.sub, customerId: customer?.id ?? null } });
      await tx.leadActivity.create({ data: { leadId: l.id, kind: 'SYSTEM', text: 'أُضيف يدويًا', toStage: 'NEW', byId: req.auth!.sub } });
      return l;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'lead', entityId: lead.id, after: { code: lead.code, source: lead.source }, ip: clientIp(req) });
    ok(res, lead, 201);
  }),
);

crmRouter.get(
  '/leads/:id',
  asyncHandler(async (req, res) => {
    const l = await prisma.lead.findUnique({ where: { id: req.params.id }, include: { campaign: true, activities: { orderBy: { createdAt: 'desc' } } } });
    if (!l) throw notFound('العميل المحتمل غير موجود');
    const [customer, request, users] = await Promise.all([
      l.customerId ? prisma.customer.findUnique({ where: { id: l.customerId }, select: { id: true, name: true, phone: true } }) : null,
      l.serviceRequestId ? prisma.serviceRequest.findUnique({ where: { id: l.serviceRequestId }, select: { id: true, number: true, status: true } }) : null,
      prisma.user.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    ok(res, { ...l, expectedValue: n(l.expectedValue), stageLabel: STAGE_AR[l.stage], sourceLabel: SOURCE_AR[l.source], customer, request, users });
  }),
);

crmRouter.patch(
  '/leads/:id',
  asyncHandler(async (req, res) => {
    const input = leadInput.partial().extend({
      stage: z.enum(STAGES).optional(),
      lostReason: z.enum(LOSTS).nullable().optional(),
      lostNote: z.string().trim().max(1000).nullable().optional(),
      note: z.string().trim().max(2000).optional(),
    }).parse(req.body);
    const l = await prisma.lead.findUnique({ where: { id: req.params.id } });
    if (!l) throw notFound('العميل المحتمل غير موجود');
    const { note, ...data } = input;
    if (data.phone) {
      const p = normalizePhone(data.phone);
      if (!p) throw badRequest('رقم الهاتف غير صحيح', { phone: 'رقم الهاتف غير صحيح' });
      data.phone = p;
    }
    const stageChange = data.stage && data.stage !== l.stage;
    // سبب الخسارة إلزامي عند عدم إتمام البيع
    if (data.stage === 'LOST' && !data.lostReason && !l.lostReason) throw badRequest('اختر سبب عدم إتمام الصفقة', { lostReason: 'اختر السبب' });
    const updated = await prisma.$transaction(async (tx) => {
      const u = await tx.lead.update({
        where: { id: l.id },
        data: {
          ...data,
          ...(stageChange && data.stage === 'WON' ? { wonAt: new Date(), lostAt: null, lostReason: null } : {}),
          ...(stageChange && data.stage === 'LOST' ? { lostAt: new Date() } : {}),
          ...(stageChange && data.stage !== 'LOST' && data.stage !== 'WON' ? { lostReason: null, lostNote: null } : {}),
        },
      });
      if (stageChange || note) {
        await tx.leadActivity.create({ data: { leadId: l.id, kind: stageChange ? 'STAGE' : 'NOTE', text: [note, data.stage === 'LOST' && data.lostReason ? `السبب: ${LOST_AR[data.lostReason]}` : ''].filter(Boolean).join(' — '), ...(stageChange ? { fromStage: l.stage, toStage: data.stage } : {}), byId: req.auth!.sub } });
      }
      return u;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'lead', entityId: l.id, before: { stage: l.stage }, after: { stage: updated.stage }, reason: data.lostNote ?? null, ip: clientIp(req) });
    ok(res, updated);
  }),
);

crmRouter.post(
  '/leads/:id/activities',
  asyncHandler(async (req, res) => {
    const input = z.object({ kind: z.enum(['NOTE', 'CALL', 'WHATSAPP']), text: z.string().trim().min(2, 'اكتب الملاحظة').max(2000), nextFollowUpAt: z.coerce.date().nullable().optional() }).parse(req.body);
    const l = await prisma.lead.findUnique({ where: { id: req.params.id }, select: { id: true, stage: true } });
    if (!l) throw notFound('العميل المحتمل غير موجود');
    const a = await prisma.$transaction(async (tx) => {
      const act = await tx.leadActivity.create({ data: { leadId: l.id, kind: input.kind, text: input.text, byId: req.auth!.sub } });
      await tx.lead.update({ where: { id: l.id }, data: { ...(input.nextFollowUpAt !== undefined ? { nextFollowUpAt: input.nextFollowUpAt } : {}), ...(l.stage === 'NEW' && input.kind !== 'NOTE' ? { stage: 'CONTACTED' } : {}) } });
      return act;
    });
    ok(res, a, 201);
  }),
);

// ───────────── الحملات ─────────────

const campaignInput = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,40}$/, 'رمز لاتيني بدون مسافات'),
  source: z.enum(SOURCES).default('PAID_CAMPAIGN'),
  startDate: z.coerce.date().nullable().optional(),
  endDate: z.coerce.date().nullable().optional(),
  budget: z.coerce.number().min(0).max(10_000_000).default(0),
  spend: z.coerce.number().min(0).max(10_000_000).default(0),
  notes: z.string().trim().max(2000).default(''),
  active: z.boolean().default(true),
});

crmRouter.get(
  '/campaigns',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.campaign.findMany({ orderBy: { createdAt: 'desc' }, include: { _count: { select: { leads: true } } } });
    const won = await prisma.lead.groupBy({ by: ['campaignId'], where: { stage: 'WON', campaignId: { not: null } }, _count: true });
    ok(res, rows.map((c) => {
      const w = won.find((x) => x.campaignId === c.id)?._count ?? 0;
      return { ...c, budget: n(c.budget), spend: n(c.spend), sourceLabel: SOURCE_AR[c.source], won: w, cac: w ? r3(n(c.spend) / w) : null };
    }));
  }),
);

crmRouter.post(
  '/campaigns',
  asyncHandler(async (req, res) => {
    const input = campaignInput.parse(req.body);
    try {
      const c = await prisma.campaign.create({ data: input });
      await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'campaign', entityId: c.id, after: { code: c.code } });
      ok(res, c, 201);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('الرمز مستخدم', { code: 'الرمز مستخدم لحملة أخرى' });
      throw e;
    }
  }),
);

crmRouter.patch(
  '/campaigns/:id',
  asyncHandler(async (req, res) => {
    const input = campaignInput.omit({ code: true }).partial().parse(req.body);
    const c = await prisma.campaign.update({ where: { id: req.params.id }, data: input });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'campaign', entityId: c.id, after: input as Prisma.InputJsonValue });
    ok(res, c);
  }),
);

// ───────────── مؤشرات التسويق ─────────────

/** المؤشرات تُبنى على النتائج (حجوزات، مبيعات، تحصيل) لا على المشاهدات */
crmRouter.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const now = new Date();
    const q = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }).parse(req.query);
    const from = q.from ?? new Date(now.getTime() - 90 * 86400000);
    const to = q.to ?? now;
    const range = { gte: from, lte: to };
    const [leads, newCustomers, bookings, campaigns] = await Promise.all([
      prisma.lead.findMany({ where: { createdAt: range }, select: { id: true, source: true, stage: true, lostReason: true, campaignId: true, serviceInterest: true, customerId: true, expectedValue: true } }),
      prisma.customer.count({ where: { createdAt: range, deletedAt: null } }),
      prisma.serviceRequest.count({ where: { createdAt: range, deletedAt: null } }),
      prisma.campaign.findMany(),
    ]);
    const won = leads.filter((l) => l.stage === 'WON');
    const lost = leads.filter((l) => l.stage === 'LOST');
    // الإيراد المحصل من عملاء كل مصدر (سندات قبض معتمدة في الفترة)
    const customerIds = [...new Set(leads.map((l) => l.customerId).filter((x): x is string => Boolean(x)))];
    const receipts = customerIds.length ? await prisma.receipt.groupBy({ by: ['customerId'], where: { customerId: { in: customerIds }, status: 'APPROVED', receivedAt: range }, _sum: { amount: true } }) : [];
    const collectedOf = (ids: (string | null)[]) => r3(receipts.filter((r) => ids.includes(r.customerId)).reduce((a, r) => a + n(r._sum.amount), 0));
    const bySource = (Object.keys(SOURCE_AR) as LeadSource[]).map((s) => {
      const ls = leads.filter((l) => l.source === s);
      const w = ls.filter((l) => l.stage === 'WON');
      return { key: s, label: SOURCE_AR[s], leads: ls.length, won: w.length, conversion: ls.length ? r1((w.length / ls.length) * 100) : 0, sales: r3(w.reduce((a, l) => a + n(l.expectedValue), 0)), collected: collectedOf(ls.map((l) => l.customerId)) };
    }).filter((x) => x.leads > 0);
    const byCampaign = campaigns.map((c) => {
      const ls = leads.filter((l) => l.campaignId === c.id);
      const w = ls.filter((l) => l.stage === 'WON');
      return { id: c.id, name: c.name, code: c.code, leads: ls.length, won: w.length, spend: n(c.spend), cac: w.length ? r3(n(c.spend) / w.length) : null, sales: r3(w.reduce((a, l) => a + n(l.expectedValue), 0)), collected: collectedOf(ls.map((l) => l.customerId)) };
    }).filter((x) => x.leads > 0 || x.spend > 0).sort((a, b) => b.won - a.won || b.sales - a.sales);
    const services = new Map<string, { leads: number; won: number }>();
    for (const l of leads) {
      const k = l.serviceInterest.split('،')[0]?.trim() || 'غير محدد';
      const s = services.get(k) ?? { leads: 0, won: 0 };
      s.leads++;
      if (l.stage === 'WON') s.won++;
      services.set(k, s);
    }
    const totalSpend = campaigns.reduce((a, c) => a + n(c.spend), 0);
    ok(res, {
      from, to,
      leads: leads.length,
      newCustomers,
      bookings,
      won: won.length,
      lost: lost.length,
      open: leads.length - won.length - lost.length,
      conversion: leads.length ? r1((won.length / leads.length) * 100) : 0,
      sales: r3(won.reduce((a, l) => a + n(l.expectedValue), 0)),
      cac: won.length ? r3(totalSpend / won.length) : null,
      funnel: STAGE_ORDER.map((s) => ({ key: s, label: STAGE_AR[s], count: leads.filter((l) => l.stage === s).length })),
      bySource,
      byCampaign,
      topServices: [...services.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.won - a.won || b.leads - a.leads).slice(0, 10),
      lostReasons: (Object.keys(LOST_AR) as LostReason[]).map((k) => ({ key: k, label: LOST_AR[k], count: lost.filter((l) => l.lostReason === k).length })).filter((x) => x.count > 0),
      note: 'المؤشرات مبنية على العملاء والحجوزات والمبيعات والتحصيل — لا على المشاهدات أو الإعجابات',
    });
  }),
);

// ───────────── سجل الإشعارات الخارجية ─────────────

crmRouter.get(
  '/deliveries',
  asyncHandler(async (req, res) => {
    const { status } = z.object({ status: z.string().optional() }).parse(req.query);
    ok(res, await prisma.notificationDelivery.findMany({ where: status ? { status: status as never } : {}, orderBy: { createdAt: 'desc' }, take: 200 }));
  }),
);

/** إعادة محاولة رسالة فاشلة يدويًا (نفس السجل — لا تكرار) */
crmRouter.post(
  '/deliveries/:id/retry',
  asyncHandler(async (req, res) => {
    const u = await prisma.notificationDelivery.updateMany({ where: { id: req.params.id, status: 'FAILED' }, data: { attempts: 0, nextTryAt: new Date(), status: 'PENDING' } });
    if (!u.count) throw conflict('تُعاد محاولة الرسائل الفاشلة فقط');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'retry', entity: 'notification_delivery', entityId: req.params.id });
    ok(res, { queued: true });
  }),
);
