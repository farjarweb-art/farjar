import { Prisma, type ProjectStatus } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit, changes } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import { memoryUpload, uploadGuard } from '../../middleware/upload';
import { notify } from '../../services/notifications.service';
import { projectCosts } from '../../services/projectCosts';
import { logEvent } from '../../services/siteServices.service';
import { POLICIES, validateAndStore } from '../../services/upload.service';

/**
 * المشاريع وأوامر العمل (FARJAR OS — المرحلة الثالثة):
 * عرض سعر مقبول ← أمر عمل ← تعيين الفريق ← المواد والمعدات ← التنفيذ ← فحص الجودة ← استلام العميل ← الإغلاق.
 */
export const projectsRouter = Router();

const canManage = (req: Request) => req.auth!.perms.includes('projects.manage');
const n = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));

export const PROJECT_STATUS_AR: Record<ProjectStatus, string> = {
  PLANNED: 'أمر عمل جديد',
  AWAITING_PAYMENT: 'بانتظار الدفعة',
  READY: 'جاهز للتنفيذ',
  IN_PROGRESS: 'قيد التنفيذ',
  QUALITY_CHECK: 'فحص الجودة',
  AWAITING_HANDOVER: 'بانتظار استلام العميل',
  CLOSED: 'مغلق',
  ON_HOLD: 'متوقف مؤقتًا',
  CANCELLED: 'ملغى',
};

/** قائمة فحص الجودة الافتراضية (البند ثامنًا/4) */
export const QC_ITEMS = [
  { key: 'spec', label: 'مطابقة العمل للمواصفات وعرض السعر' },
  { key: 'materials', label: 'جودة المواد' },
  { key: 'workmanship', label: 'جودة التنفيذ' },
  { key: 'cleanup', label: 'النظافة بعد انتهاء العمل' },
  { key: 'notes', label: 'معالجة الملاحظات' },
  { key: 'photos', label: 'توثيق الصور قبل وبعد' },
];

/** العامل والفني بدون صلاحية الإدارة يرون مشاريعهم فقط (ضمن الفريق أو لديهم مهام) */
async function assertProjectAccess(req: Request, projectId: string) {
  const p = await prisma.project.findUnique({ where: { id: projectId } });
  if (!p) throw notFound('المشروع غير موجود');
  if (canManage(req) || req.auth!.perms.includes('finance.view')) return p;
  const mine = p.managerId === req.auth!.sub || p.teamIds.includes(req.auth!.sub) || (await prisma.projectTask.count({ where: { projectId, assigneeId: req.auth!.sub } })) > 0;
  if (!mine) throw notFound('المشروع غير موجود');
  return p;
}

projectsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = z.object({ status: z.string().max(30).optional(), q: z.string().trim().max(100).optional(), propertyId: z.string().max(40).optional(), customerId: z.string().max(40).optional() }).parse(req.query);
    const mineOnly = !canManage(req) && !req.auth!.perms.includes('finance.view');
    const me = req.auth!.sub;
    const rows = await prisma.project.findMany({
      where: {
        ...(q.status ? { status: q.status as ProjectStatus } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.q ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }] } : {}),
        ...(mineOnly ? { OR: [{ managerId: me }, { teamIds: { has: me } }, { tasks: { some: { assigneeId: me } } }] } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: { _count: { select: { tasks: true } }, tasks: { select: { status: true, dueDate: true } } },
    });
    const now = Date.now();
    ok(
      res,
      rows.map(({ tasks, ...p }) => ({
        ...p,
        contractValue: mineOnly ? undefined : n(p.contractValue),
        estimatedCost: mineOnly ? undefined : n(p.estimatedCost),
        statusLabel: PROJECT_STATUS_AR[p.status],
        overdueTasks: tasks.filter((t) => t.status !== 'DONE' && t.dueDate && +t.dueDate < now).length,
        doneTasks: tasks.filter((t) => t.status === 'DONE').length,
      })),
    );
  }),
);

/**
 * إنشاء أمر عمل: من عرض سعر مقبول (الحالة المعتادة)، أو يدويًا باستثناء إداري موثق (البند 22/5).
 * عرض السعر الواحد لا يُنشئ أكثر من مشروع (البند 22/29).
 */
projectsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('إنشاء المشاريع يحتاج صلاحية إدارة المشاريع');
    const input = z
      .object({
        quoteId: z.string().max(40).optional(),
        customerId: z.string().max(40).optional(),
        propertyId: z.string().max(40).optional(),
        title: z.string().trim().min(3).max(200).optional(),
        contractValue: z.coerce.number().min(0).max(100_000_000).optional(),
        estimatedCost: z.coerce.number().min(0).max(100_000_000).default(0),
        managerId: z.string().max(40).nullable().optional(),
        teamIds: z.array(z.string().max(40)).max(30).default([]),
        startDate: z.coerce.date().nullable().optional(),
        dueDate: z.coerce.date().nullable().optional(),
        description: z.string().trim().max(5000).default(''),
        createException: z.string().trim().max(500).optional(),
      })
      .parse(req.body);
    let data: Prisma.ProjectUncheckedCreateInput;
    if (input.quoteId) {
      const quote = await prisma.serviceQuote.findUnique({ where: { id: input.quoteId }, include: { request: true } });
      if (!quote) throw notFound('عرض السعر غير موجود');
      if (quote.status !== 'ACCEPTED' && (input.createException ?? '').length < 5) {
        throw badRequest('لا يُنشأ أمر عمل قبل موافقة العميل على العرض — أو اكتب الاستثناء الإداري وسببه', { code: 'QUOTE_NOT_ACCEPTED', field: 'createException' });
      }
      const existing = await prisma.project.findUnique({ where: { quoteId: quote.id } });
      if (existing) throw conflict('أُنشئ مشروع لهذا العرض مسبقًا', { projectId: existing.id });
      data = {
        code: '',
        title: input.title ?? `${quote.title || 'أعمال إصلاح'} — طلب #${quote.request.number}`,
        customerId: quote.request.customerId,
        propertyId: quote.request.propertyId,
        requestId: quote.requestId,
        quoteId: quote.id,
        contractValue: quote.total,
        createException: quote.status === 'ACCEPTED' ? null : input.createException,
      };
    } else {
      if ((input.createException ?? '').length < 5) throw badRequest('المشروع بدون عرض سعر مقبول يحتاج استثناءً إداريًا موثقًا', { field: 'createException' });
      if (!input.customerId || !input.title) throw badRequest('اختر العميل واكتب عنوان المشروع');
      data = { code: '', title: input.title, customerId: input.customerId, propertyId: input.propertyId ?? null, contractValue: new Prisma.Decimal(input.contractValue ?? 0), createException: input.createException };
    }
    let created;
    try {
      created = await prisma.$transaction(async (tx) => {
        const code = await nextRef(tx, 'PRJ');
        const p = await tx.project.create({
          data: {
            ...data,
            code,
            estimatedCost: new Prisma.Decimal(input.estimatedCost),
            managerId: input.managerId ?? null,
            teamIds: input.teamIds,
            startDate: input.startDate ?? null,
            dueDate: input.dueDate ?? null,
            description: input.description,
            createdById: req.auth!.sub,
          },
        });
        if (p.requestId) await logEvent(tx, p.requestId, { kind: 'work', note: `أمر عمل ${code}: ${p.title}`, actorId: req.auth!.sub, actorName: req.auth!.name });
        return p;
      });
    } catch (e) {
      // ضغط متكرر متزامن على "إنشاء مشروع" لنفس العرض
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw conflict('أُنشئ مشروع لهذا العرض مسبقًا');
      throw e;
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'project', entityId: created.id, after: { code: created.code, value: n(created.contractValue) }, reason: created.createException, ip: clientIp(req) });
    ok(res, { id: created.id, code: created.code }, 201);
  }),
);

projectsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const base = await assertProjectAccess(req, req.params.id);
    const p = await prisma.project.findUniqueOrThrow({
      where: { id: base.id },
      include: {
        tasks: { orderBy: [{ status: 'asc' }, { dueDate: 'asc' }] },
        photos: { orderBy: { createdAt: 'asc' } },
        checks: { orderBy: { createdAt: 'desc' } },
        handover: true,
        warranties: { orderBy: { createdAt: 'asc' } },
        reworks: { orderBy: { createdAt: 'desc' } },
        movements: { orderBy: { createdAt: 'desc' }, include: { material: { select: { name: true, unit: true } } } },
      },
    });
    const [customer, property, quote, users] = await Promise.all([
      prisma.customer.findUnique({ where: { id: p.customerId }, select: { id: true, name: true, phone: true } }),
      p.propertyId ? prisma.property.findUnique({ where: { id: p.propertyId }, select: { id: true, code: true, title: true, area: true } }) : null,
      p.quoteId ? prisma.serviceQuote.findUnique({ where: { id: p.quoteId }, select: { id: true, number: true, version: true, title: true, total: true, items: true, paymentTerms: true, warranty: true } }) : null,
      prisma.user.findMany({ where: { deletedAt: null, active: true }, select: { id: true, name: true, jobRole: true } }),
    ]);
    const showMoney = canManage(req) || req.auth!.perms.includes('finance.view');
    ok(res, {
      ...p,
      contractValue: showMoney ? n(p.contractValue) : undefined,
      estimatedCost: showMoney ? n(p.estimatedCost) : undefined,
      statusLabel: PROJECT_STATUS_AR[p.status],
      customer,
      property,
      quote: quote && showMoney ? { ...quote, total: n(quote.total) } : quote ? { id: quote.id, number: quote.number, title: quote.title, items: quote.items } : null,
      users,
      reworks: p.reworks.map((r) => ({ ...r, cost: showMoney ? n(r.cost) : undefined })),
      movements: p.movements.map((m) => ({ ...m, qty: n(m.qty), unitCost: showMoney ? n(m.unitCost) : undefined })),
      costs: showMoney ? await projectCosts(p.id) : null,
      qcTemplate: QC_ITEMS,
      statusLabels: PROJECT_STATUS_AR,
    });
  }),
);

const ORDER: ProjectStatus[] = ['PLANNED', 'AWAITING_PAYMENT', 'READY', 'IN_PROGRESS', 'QUALITY_CHECK', 'AWAITING_HANDOVER'];

projectsRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('لا تملك صلاحية تعديل المشاريع');
    const input = z
      .object({
        title: z.string().trim().min(3).max(200).optional(),
        status: z.enum(['PLANNED', 'AWAITING_PAYMENT', 'READY', 'IN_PROGRESS', 'QUALITY_CHECK', 'AWAITING_HANDOVER', 'ON_HOLD', 'CANCELLED']).optional(),
        estimatedCost: z.coerce.number().min(0).max(100_000_000).optional(),
        managerId: z.string().max(40).nullable().optional(),
        teamIds: z.array(z.string().max(40)).max(30).optional(),
        startDate: z.coerce.date().nullable().optional(),
        dueDate: z.coerce.date().nullable().optional(),
        progress: z.coerce.number().int().min(0).max(100).optional(),
        description: z.string().trim().max(5000).optional(),
        supervisorNotes: z.string().trim().max(5000).optional(),
        reason: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('المشروع غير موجود');
    if (p.status === 'CLOSED' || p.status === 'CANCELLED') throw conflict('المشروع مغلق');
    if (input.status === 'CANCELLED' && (input.reason ?? '').length < 3) throw badRequest('اكتب سبب إلغاء المشروع', { field: 'reason' });
    const { reason, estimatedCost, ...rest } = input;
    const data: Prisma.ProjectUpdateInput = { ...rest, ...(estimatedCost !== undefined ? { estimatedCost: new Prisma.Decimal(estimatedCost) } : {}) };
    const updated = await prisma.project.update({ where: { id: p.id }, data });
    const d = changes(p as unknown as Record<string, unknown>, { ...rest, ...(estimatedCost !== undefined ? { estimatedCost } : {}) });
    if (d.changed) await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'project', entityId: p.id, before: d.before, after: d.after, reason: reason ?? null });
    // إشعار الفريق عند التعيين
    const newcomers = (rest.teamIds ?? []).filter((x) => !p.teamIds.includes(x));
    if (rest.managerId && rest.managerId !== p.managerId) newcomers.push(rest.managerId);
    if (newcomers.length) await notify(prisma, newcomers.map((userId) => ({ type: 'USER' as const, userId })), { title: `تم تعيينك في المشروع ${p.code}`, body: p.title, link: `/admin/projects/${p.id}` });
    ok(res, { id: updated.id, status: updated.status, statusLabel: PROJECT_STATUS_AR[updated.status], order: ORDER });
  }),
);

// ───── المهام ─────

const taskInput = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(3000).default(''),
  assigneeId: z.string().max(40).nullable().optional(),
  startDate: z.coerce.date().nullable().optional(),
  dueDate: z.coerce.date().nullable().optional(),
  priority: z.coerce.number().int().min(1).max(5).default(3),
});

projectsRouter.post(
  '/:id/tasks',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('إنشاء المهام للمدير أو المشرف');
    const input = taskInput.parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('المشروع غير موجود');
    const t = await prisma.projectTask.create({ data: { ...input, assigneeId: input.assigneeId ?? null, projectId: p.id } });
    if (t.assigneeId) await notify(prisma, [{ type: 'USER', userId: t.assigneeId }], { title: `مهمة جديدة — ${p.code}`, body: t.title, link: `/admin/projects/${p.id}` });
    ok(res, t, 201);
  }),
);

/** تحديث المهمة: المسؤول عنها يحدّث حالتها ونتيجتها، والمشرف يضيف ملاحظته */
projectsRouter.patch(
  '/:id/tasks/:taskId',
  asyncHandler(async (req, res) => {
    const input = taskInput
      .partial()
      .extend({ status: z.enum(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']).optional(), result: z.string().trim().max(3000).optional(), supervisorNote: z.string().trim().max(3000).optional() })
      .parse(req.body);
    await assertProjectAccess(req, req.params.id);
    const t = await prisma.projectTask.findFirst({ where: { id: req.params.taskId, projectId: req.params.id } });
    if (!t) throw notFound('المهمة غير موجودة');
    if (!canManage(req)) {
      if (t.assigneeId !== req.auth!.sub) throw forbidden('هذه المهمة ليست مسندة إليك');
      // الموظف يحدّث الحالة والنتيجة فقط
      const allowed = ['status', 'result'];
      if (Object.keys(input).some((k) => !allowed.includes(k))) throw forbidden('يمكنك تحديث حالة المهمة ونتيجتها فقط');
    }
    const updated = await prisma.projectTask.update({
      where: { id: t.id },
      data: { ...input, ...(input.status === 'DONE' && t.status !== 'DONE' ? { completedAt: new Date() } : input.status && input.status !== 'DONE' ? { completedAt: null } : {}) },
    });
    ok(res, updated);
  }),
);

// ───── الصور ─────

projectsRouter.post(
  '/:id/photos',
  uploadGuard(40),
  memoryUpload(8, 8).array('photos', 8),
  asyncHandler(async (req, res) => {
    const p = await assertProjectAccess(req, req.params.id);
    const stage = z.enum(['BEFORE', 'DURING', 'AFTER']).parse(req.body?.stage);
    const stored = await validateAndStore(req.files as Express.Multer.File[] | undefined, POLICIES.photos, 'projects/photos');
    if (!stored.length) throw badRequest('أرفق صورة');
    const caption = String(req.body?.caption ?? '').slice(0, 300);
    await prisma.projectPhoto.createMany({ data: stored.map((f) => ({ projectId: p.id, stage, url: f.url, publicId: f.publicId, caption, byId: req.auth!.sub })) });
    ok(res, { added: stored.length }, 201);
  }),
);

// ───── الجودة والاستلام والإغلاق ─────

projectsRouter.post(
  '/:id/quality-check',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('فحص الجودة للمشرف');
    const input = z
      .object({ items: z.array(z.object({ key: z.string().max(40), label: z.string().max(200), ok: z.boolean(), note: z.string().max(500).default('') })).min(1).max(30), note: z.string().trim().max(2000).default('') })
      .parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('المشروع غير موجود');
    const passed = input.items.every((i) => i.ok);
    await prisma.$transaction(async (tx) => {
      await tx.qualityCheck.create({ data: { projectId: p.id, items: input.items, passed, note: input.note, supervisorId: req.auth!.sub } });
      await tx.project.update({ where: { id: p.id }, data: { status: passed ? 'AWAITING_HANDOVER' : 'IN_PROGRESS', ...(passed ? { progress: 100 } : {}) } });
    });
    if (passed) {
      await notify(prisma, [{ type: 'CUSTOMER', customerId: p.customerId }], { title: `الأعمال جاهزة للاستلام — ${p.code}`, body: 'راجع العمل وأكّد الاستلام من حسابك.', link: '/account?tab=projects', whatsapp: true });
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: passed ? 'qc_pass' : 'qc_fail', entity: 'project', entityId: p.id, after: { passed } });
    ok(res, { passed });
  }),
);

/** محضر استلام موقّع في الموقع (والعميل يستطيع التأكيد من حسابه) */
projectsRouter.post(
  '/:id/handover',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('لا تملك الصلاحية');
    const input = z.object({ signedName: z.string().trim().min(3, 'اكتب اسم المستلم').max(160), note: z.string().trim().max(2000).default('') }).parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id }, include: { handover: true } });
    if (!p) throw notFound('المشروع غير موجود');
    if (p.handover) throw conflict('سُجّل استلام هذا المشروع مسبقًا');
    await prisma.handover.create({ data: { projectId: p.id, accepted: true, method: 'onsite', signedName: input.signedName, note: input.note, byId: req.auth!.sub, ip: clientIp(req) } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'handover', entity: 'project', entityId: p.id, after: { signedName: input.signedName } });
    ok(res, { accepted: true });
  }),
);

projectsRouter.post(
  '/:id/warranties',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('لا تملك الصلاحية');
    const input = z
      .object({ workType: z.string().trim().min(3).max(200), startDate: z.coerce.date(), months: z.coerce.number().int().min(1).max(240), terms: z.string().trim().min(5, 'اكتب شروط الضمان').max(3000), exclusions: z.string().trim().max(2000).default('') })
      .parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('المشروع غير موجود');
    if (!['AWAITING_HANDOVER', 'CLOSED', 'QUALITY_CHECK', 'IN_PROGRESS'].includes(p.status)) throw badRequest('الضمان يُصدر لعمل منفذ — المشروع لم يبدأ بعد');
    const end = new Date(input.startDate);
    end.setMonth(end.getMonth() + input.months);
    const w = await prisma.warranty.create({ data: { projectId: p.id, workType: input.workType, startDate: input.startDate, endDate: end, terms: input.terms, exclusions: input.exclusions } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'warranty', entity: 'project', entityId: p.id, after: { workType: w.workType, endDate: w.endDate.toISOString() } });
    ok(res, w, 201);
  }),
);

/** تسجيل إعادة عمل (من ضمان أو ملاحظة) — تكلفة الأخطاء وجودة الفريق */
projectsRouter.post(
  '/:id/reworks',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('لا تملك الصلاحية');
    const input = z
      .object({ description: z.string().trim().min(3).max(2000), cause: z.string().trim().max(1000).default(''), cost: z.coerce.number().min(0).max(1_000_000).default(0), warrantyId: z.string().max(40).nullable().optional(), teamIds: z.array(z.string().max(40)).max(20).default([]) })
      .parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('المشروع غير موجود');
    if (input.warrantyId && !(await prisma.warranty.findFirst({ where: { id: input.warrantyId, projectId: p.id } }))) throw badRequest('الضمان غير مرتبط بهذا المشروع');
    const r = await prisma.rework.create({ data: { ...input, cost: new Prisma.Decimal(input.cost), warrantyId: input.warrantyId ?? null, projectId: p.id, createdById: req.auth!.sub } });
    ok(res, { ...r, cost: n(r.cost) }, 201);
  }),
);

/** الإغلاق: لا يُغلق قبل فحص جودة ناجح واستلام العميل — أو باستثناء موثق بموافقة المسؤول (البند 22/8) */
projectsRouter.post(
  '/:id/close',
  asyncHandler(async (req, res) => {
    if (!canManage(req)) throw forbidden('لا تملك الصلاحية');
    const { exception } = z.object({ exception: z.string().trim().max(500).optional() }).parse(req.body);
    const p = await prisma.project.findUnique({ where: { id: req.params.id }, include: { handover: true, checks: { orderBy: { createdAt: 'desc' }, take: 1 }, tasks: { where: { status: { not: 'DONE' } }, select: { id: true } } } });
    if (!p) throw notFound('المشروع غير موجود');
    if (p.status === 'CLOSED') throw conflict('المشروع مغلق مسبقًا');
    const missing: string[] = [];
    if (!p.checks[0]?.passed) missing.push('فحص جودة ناجح');
    if (!p.handover?.accepted) missing.push('استلام العميل');
    if (p.tasks.length) missing.push(`${p.tasks.length} مهمة غير منجزة`);
    if (missing.length && (exception ?? '').length < 5) throw badRequest(`شروط الإغلاق غير مكتملة: ${missing.join('، ')} — أو اكتب الاستثناء الموثق`, { code: 'CLOSE_CONDITIONS', missing, field: 'exception' });
    await prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id: p.id }, data: { status: 'CLOSED', closedAt: new Date(), actualEndDate: p.actualEndDate ?? new Date(), closedById: req.auth!.sub, closeException: missing.length ? exception : null } });
      if (p.requestId) await logEvent(tx, p.requestId, { kind: 'work', note: `أُغلق المشروع ${p.code}`, actorId: req.auth!.sub, actorName: req.auth!.name });
      if (p.propertyId) await tx.property.update({ where: { id: p.propertyId }, data: { lastVisitAt: new Date() } });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'close', entity: 'project', entityId: p.id, reason: missing.length ? exception : null, after: { missing } });
    ok(res, { status: 'CLOSED' });
  }),
);
