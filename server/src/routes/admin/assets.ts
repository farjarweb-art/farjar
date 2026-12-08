import { Prisma, type MovementType } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { audit, changes } from '../../lib/audit';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { notify } from '../../services/notifications.service';

/**
 * المعدات والعهد، والمواد والمخزون والموردون (FARJAR OS — المرحلة الثالثة).
 * لا تُعدَّل كمية مادة مباشرة — كل تغيير حركة مخزون موثقة (البند 11/3 و22/9).
 */
export const equipmentRouter = Router();
export const inventoryRouter = Router();

const n = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

// ═══════════ المعدات ═══════════

const equipmentInput = z.object({
  name: z.string().trim().min(2).max(160),
  type: z.string().trim().max(80).default(''),
  manufacturer: z.string().trim().max(120).default(''),
  serial: z.string().trim().max(120).default(''),
  purchaseDate: z.coerce.date().nullable().optional(),
  purchasePrice: z.coerce.number().min(0).max(10_000_000).default(0),
  status: z.enum(['AVAILABLE', 'IN_USE', 'MAINTENANCE', 'RETIRED', 'LOST']).optional(),
  location: z.string().trim().max(160).default(''),
  calibrationDue: z.coerce.date().nullable().optional(),
  notes: z.string().trim().max(3000).default(''),
});

equipmentRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { q } = z.object({ q: z.string().trim().max(100).optional() }).parse(req.query);
    const rows = await prisma.equipment.findMany({
      where: q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { code: { contains: q, mode: 'insensitive' } }, { serial: { contains: q, mode: 'insensitive' } }] } : {},
      orderBy: { code: 'asc' },
      include: { custodies: { where: { returnedAt: null }, take: 1 }, _count: { select: { logs: true } } },
    });
    // عدد مرات الاستخدام في الفحوصات (لمعرفة الأجهزة الأكثر استخدامًا وقيمتها التشغيلية)
    const usage = await prisma.$queryRaw<{ id: string; uses: bigint }[]>`SELECT unnest("equipmentIds") AS id, COUNT(*) AS uses FROM "InspectionReport" WHERE status <> 'SUPERSEDED' GROUP BY 1`;
    const uses = new Map(usage.map((u) => [u.id, Number(u.uses)]));
    const holders = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => r.custodies.map((c) => c.userId)) } }, select: { id: true, name: true } });
    const name = new Map(holders.map((h) => [h.id, h.name]));
    const soon = Date.now() + 30 * 86400_000;
    ok(
      res,
      rows.map(({ custodies, ...e }) => ({
        ...e,
        purchasePrice: n(e.purchasePrice),
        holder: custodies[0] ? { userId: custodies[0].userId, name: name.get(custodies[0].userId) ?? '—', since: custodies[0].issuedAt, confirmed: Boolean(custodies[0].confirmedAt) } : null,
        inspections: uses.get(e.id) ?? 0,
        calibrationSoon: Boolean(e.calibrationDue && +e.calibrationDue < soon),
      })),
    );
  }),
);

equipmentRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const input = equipmentInput.parse(req.body);
    const count = await prisma.equipment.count();
    const e = await prisma.equipment.create({ data: { ...input, purchasePrice: new Prisma.Decimal(input.purchasePrice), code: `EQ-${String(count + 1).padStart(4, '0')}` } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'equipment', entityId: e.id, after: { code: e.code, name: e.name } });
    ok(res, e, 201);
  }),
);

equipmentRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const e = await prisma.equipment.findUnique({ where: { id: req.params.id }, include: { custodies: { orderBy: { issuedAt: 'desc' } }, logs: { orderBy: { date: 'desc' } } } });
    if (!e) throw notFound('الجهاز غير موجود');
    const users = await prisma.user.findMany({ where: { id: { in: e.custodies.flatMap((c) => [c.userId, c.issuedById, c.receivedById].filter((x): x is string => Boolean(x))) } }, select: { id: true, name: true } });
    const reports = await prisma.inspectionReport.findMany({ where: { equipmentIds: { has: e.id }, status: { not: 'SUPERSEDED' } }, select: { id: true, number: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 });
    ok(res, {
      ...e,
      purchasePrice: n(e.purchasePrice),
      logs: e.logs.map((l) => ({ ...l, cost: n(l.cost) })),
      maintenanceCost: r3(e.logs.reduce((a, l) => a + n(l.cost), 0)),
      users: Object.fromEntries(users.map((u) => [u.id, u.name])),
      staff: await prisma.user.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      reports,
    });
  }),
);

equipmentRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const input = equipmentInput.partial().parse(req.body);
    const before = await prisma.equipment.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('الجهاز غير موجود');
    const { purchasePrice, ...rest } = input;
    const e = await prisma.equipment.update({ where: { id: before.id }, data: { ...rest, ...(purchasePrice !== undefined ? { purchasePrice: new Prisma.Decimal(purchasePrice) } : {}) } });
    const d = changes(before as unknown as Record<string, unknown>, input as Record<string, unknown>);
    if (d.changed) await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'equipment', entityId: e.id, before: d.before, after: d.after });
    ok(res, e);
  }),
);

/** تسليم عهدة: لا يُسلَّم الجهاز لموظف آخر قبل استلامه من الأول (البند 22/10) */
equipmentRouter.post(
  '/:id/issue',
  asyncHandler(async (req, res) => {
    const input = z.object({ userId: z.string().max(40), condition: z.string().trim().min(2, 'اكتب حالة الجهاز عند التسليم').max(500), accessories: z.string().trim().max(500).default('') }).parse(req.body);
    const e = await prisma.equipment.findUnique({ where: { id: req.params.id } });
    if (!e) throw notFound('الجهاز غير موجود');
    if (['RETIRED', 'LOST', 'MAINTENANCE'].includes(e.status)) throw conflict('الجهاز غير متاح للتسليم حاليًا');
    const user = await prisma.user.findFirst({ where: { id: input.userId, active: true, deletedAt: null } });
    if (!user) throw notFound('الموظف غير موجود');
    const c = await prisma.$transaction(async (tx) => {
      // لا عهدة مفتوحة أخرى (ومحمي بفهرس فريد جزئي في قاعدة البيانات ضد التزامن)
      const open = await tx.equipmentCustody.findFirst({ where: { equipmentId: e.id, returnedAt: null } });
      if (open) throw conflict('الجهاز ما زال في عهدة موظف آخر — سجّل استلامه أولًا', { code: 'IN_CUSTODY' });
      await tx.equipment.update({ where: { id: e.id }, data: { status: 'IN_USE' } });
      return tx.equipmentCustody.create({ data: { equipmentId: e.id, userId: user.id, issuedCondition: input.condition, accessories: input.accessories, issuedById: req.auth!.sub } });
    }).catch((err) => {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict('الجهاز ما زال في عهدة موظف آخر', { code: 'IN_CUSTODY' });
      throw err;
    });
    await notify(prisma, [{ type: 'USER', userId: user.id }], { title: `استلام عهدة: ${e.name} (${e.code})`, body: 'أكّد استلام العهدة من صفحة عهدتي.', link: '/admin/my-custody' });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'custody_issue', entity: 'equipment', entityId: e.id, after: { userId: user.id, condition: input.condition } });
    ok(res, c, 201);
  }),
);

equipmentRouter.post(
  '/:id/return',
  asyncHandler(async (req, res) => {
    const input = z.object({ condition: z.string().trim().min(2, 'اكتب حالة الجهاز عند الاستلام').max(500), status: z.enum(['AVAILABLE', 'MAINTENANCE', 'LOST']).default('AVAILABLE') }).parse(req.body);
    const open = await prisma.equipmentCustody.findFirst({ where: { equipmentId: req.params.id, returnedAt: null } });
    if (!open) throw conflict('الجهاز ليس في عهدة أحد');
    await prisma.$transaction([
      prisma.equipmentCustody.update({ where: { id: open.id }, data: { returnedAt: new Date(), returnCondition: input.condition, receivedById: req.auth!.sub } }),
      prisma.equipment.update({ where: { id: req.params.id }, data: { status: input.status } }),
    ]);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'custody_return', entity: 'equipment', entityId: req.params.id, after: { condition: input.condition, status: input.status } });
    ok(res, { returned: true });
  }),
);

equipmentRouter.post(
  '/:id/logs',
  asyncHandler(async (req, res) => {
    const input = z.object({ kind: z.enum(['MAINTENANCE', 'FAULT', 'CALIBRATION']), description: z.string().trim().min(3).max(2000), cost: z.coerce.number().min(0).max(1_000_000).default(0), date: z.coerce.date().optional(), nextCalibration: z.coerce.date().nullable().optional() }).parse(req.body);
    const e = await prisma.equipment.findUnique({ where: { id: req.params.id } });
    if (!e) throw notFound('الجهاز غير موجود');
    const log = await prisma.$transaction(async (tx) => {
      if (input.kind === 'CALIBRATION' && input.nextCalibration !== undefined) await tx.equipment.update({ where: { id: e.id }, data: { calibrationDue: input.nextCalibration } });
      if (input.kind === 'FAULT') await tx.equipment.update({ where: { id: e.id }, data: { status: 'MAINTENANCE' } });
      return tx.equipmentLog.create({ data: { equipmentId: e.id, kind: input.kind, description: input.description, cost: new Prisma.Decimal(input.cost), date: input.date ?? new Date(), byId: req.auth!.sub } });
    });
    ok(res, { ...log, cost: n(log.cost) }, 201);
  }),
);

/** عهدة الموظف الحالي — ويؤكد استلامها */
export const myCustodyRouter = Router();
myCustodyRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await prisma.equipmentCustody.findMany({ where: { userId: req.auth!.sub, returnedAt: null }, include: { equipment: { select: { id: true, code: true, name: true, type: true } } }, orderBy: { issuedAt: 'desc' } });
    ok(res, rows);
  }),
);
myCustodyRouter.post(
  '/:id/confirm',
  asyncHandler(async (req, res) => {
    const c = await prisma.equipmentCustody.findFirst({ where: { id: req.params.id, userId: req.auth!.sub, returnedAt: null } });
    if (!c) throw notFound('العهدة غير موجودة');
    await prisma.equipmentCustody.update({ where: { id: c.id }, data: { confirmedAt: c.confirmedAt ?? new Date() } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'custody_confirm', entity: 'equipment', entityId: c.equipmentId });
    ok(res, { confirmed: true });
  }),
);

// ═══════════ الموردون والمواد والمخزون ═══════════

const supplierInput = z.object({
  name: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(40).default(''),
  email: z.string().trim().max(160).default(''),
  category: z.string().trim().max(120).default(''),
  notes: z.string().trim().max(2000).default(''),
  active: z.boolean().default(true),
});

inventoryRouter.get('/suppliers', asyncHandler(async (_req, res) => ok(res, await prisma.supplier.findMany({ orderBy: { name: 'asc' } }))));
inventoryRouter.post(
  '/suppliers',
  asyncHandler(async (req, res) => {
    const s = await prisma.supplier.create({ data: supplierInput.parse(req.body) });
    ok(res, s, 201);
  }),
);
inventoryRouter.patch(
  '/suppliers/:id',
  asyncHandler(async (req, res) => {
    ok(res, await prisma.supplier.update({ where: { id: req.params.id }, data: supplierInput.partial().parse(req.body) }));
  }),
);

const materialInput = z.object({
  name: z.string().trim().min(2).max(160),
  unit: z.string().trim().min(1).max(30),
  sku: z.string().trim().max(60).nullable().optional(),
  minStock: z.coerce.number().min(0).max(10_000_000).default(0),
  supplierId: z.string().max(40).nullable().optional(),
  active: z.boolean().default(true),
});

inventoryRouter.get(
  '/materials',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.material.findMany({ orderBy: { name: 'asc' }, include: { supplier: { select: { name: true } } } });
    ok(res, rows.map((m) => ({ ...m, onHand: n(m.onHand), minStock: n(m.minStock), avgCost: n(m.avgCost), low: n(m.onHand) <= n(m.minStock), value: r3(n(m.onHand) * n(m.avgCost)) })));
  }),
);

inventoryRouter.post(
  '/materials',
  asyncHandler(async (req, res) => {
    const input = materialInput.parse(req.body);
    if (input.sku && (await prisma.material.findUnique({ where: { sku: input.sku } }))) throw conflict('رمز المادة مستخدم', { field: 'sku' });
    const m = await prisma.material.create({ data: { ...input, sku: input.sku || null, minStock: new Prisma.Decimal(input.minStock) } });
    ok(res, m, 201);
  }),
);

/** تعديل بيانات المادة — الكمية لا تُعدَّل من هنا أبدًا */
inventoryRouter.patch(
  '/materials/:id',
  asyncHandler(async (req, res) => {
    if ('onHand' in (req.body ?? {})) throw forbidden('لا تُعدَّل الكمية مباشرة — سجّل حركة مخزون (تسوية جرد)');
    const input = materialInput.partial().parse(req.body);
    const m = await prisma.material.update({ where: { id: req.params.id }, data: { ...input, ...(input.minStock !== undefined ? { minStock: new Prisma.Decimal(input.minStock) } : {}) } });
    ok(res, m);
  }),
);

inventoryRouter.get(
  '/movements',
  asyncHandler(async (req, res) => {
    const { materialId, projectId } = z.object({ materialId: z.string().max(40).optional(), projectId: z.string().max(40).optional() }).parse(req.query);
    const rows = await prisma.stockMovement.findMany({
      where: { ...(materialId ? { materialId } : {}), ...(projectId ? { projectId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 300,
      include: { material: { select: { name: true, unit: true } }, project: { select: { code: true } }, supplier: { select: { name: true } } },
    });
    ok(res, rows.map((x) => ({ ...x, qty: n(x.qty), unitCost: n(x.unitCost) })));
  }),
);

const OUT: MovementType[] = ['ISSUE', 'WASTE'];

/**
 * حركة مخزون: شراء، إضافة، صرف لمشروع، إرجاع، تسوية، إتلاف.
 * الصرف لا يتجاوز المتاح، والصرف والإرجاع مرتبطان بمشروع، والشراء يحدّث متوسط التكلفة.
 */
inventoryRouter.post(
  '/movements',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        materialId: z.string().max(40),
        type: z.enum(['PURCHASE', 'ADD', 'ISSUE', 'RETURN', 'ADJUST', 'WASTE']),
        /** الكمية: موجبة دائمًا، إلا التسوية فقد تكون سالبة (نقص بالجرد) */
        qty: z.coerce.number().refine((x) => x !== 0, 'الكمية لا تساوي صفرًا').refine((x) => Math.abs(x) <= 10_000_000),
        unitCost: z.coerce.number().min(0).max(1_000_000).optional(),
        projectId: z.string().max(40).nullable().optional(),
        supplierId: z.string().max(40).nullable().optional(),
        reference: z.string().trim().max(120).default(''),
        note: z.string().trim().max(1000).default(''),
      })
      .parse(req.body);
    if (input.type !== 'ADJUST' && input.qty < 0) throw badRequest('الكمية يجب أن تكون موجبة', { field: 'qty' });
    if ((input.type === 'ISSUE' || input.type === 'RETURN') && !input.projectId) throw badRequest('الصرف والإرجاع يرتبطان بمشروع', { field: 'projectId' });
    if ((input.type === 'ADJUST' || input.type === 'WASTE') && input.note.length < 3) throw badRequest('اكتب سبب التسوية أو الإتلاف', { field: 'note' });
    if (input.projectId) {
      const p = await prisma.project.findUnique({ where: { id: input.projectId } });
      if (!p) throw notFound('المشروع غير موجود');
      if (p.status === 'CLOSED' || p.status === 'CANCELLED') throw conflict('المشروع مغلق');
    }
    const signed = OUT.includes(input.type) ? -Math.abs(input.qty) : input.type === 'ADJUST' ? input.qty : Math.abs(input.qty);
    const mv = await prisma.$transaction(async (tx) => {
      const m = await tx.material.findUnique({ where: { id: input.materialId } });
      if (!m) throw notFound('المادة غير موجودة');
      const onHand = n(m.onHand);
      if (onHand + signed < -0.0005) throw conflict(`الكمية المتاحة ${onHand} ${m.unit} لا تكفي`, { code: 'INSUFFICIENT_STOCK' });
      // متوسط التكلفة المرجح يتحدث مع الشراء والإضافة
      let avg = n(m.avgCost);
      const cost = input.unitCost ?? avg;
      if ((input.type === 'PURCHASE' || input.type === 'ADD') && input.unitCost !== undefined) {
        avg = onHand + signed > 0 ? r3((onHand * avg + signed * input.unitCost) / (onHand + signed)) : input.unitCost;
      }
      // تحديث شرطي: لا يتغير الرصيد إن تغيّر منذ القراءة (حركتان متزامنتان)
      const upd = await tx.material.updateMany({ where: { id: m.id, onHand: m.onHand }, data: { onHand: new Prisma.Decimal(r3(onHand + signed)), avgCost: new Prisma.Decimal(avg) } });
      if (!upd.count) throw conflict('تغيّر رصيد المادة أثناء التسجيل — أعد المحاولة');
      return tx.stockMovement.create({
        data: {
          materialId: m.id,
          type: input.type,
          qty: new Prisma.Decimal(signed),
          unitCost: new Prisma.Decimal(input.type === 'ISSUE' || input.type === 'WASTE' || input.type === 'RETURN' ? n(m.avgCost) : cost),
          projectId: input.projectId ?? null,
          supplierId: input.supplierId ?? null,
          reference: input.reference,
          note: input.note,
          byId: req.auth!.sub,
        },
      });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: `stock_${input.type.toLowerCase()}`, entity: 'material', entityId: input.materialId, after: { qty: signed, projectId: input.projectId ?? null } });
    ok(res, { ...mv, qty: n(mv.qty), unitCost: n(mv.unitCost) }, 201);
  }),
);
