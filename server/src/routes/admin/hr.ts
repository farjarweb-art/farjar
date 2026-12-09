import { Prisma, type Employee } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit, changes } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import type { Permission } from '../../lib/permissions';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import { memoryUpload, uploadGuard } from '../../middleware/upload';
import { getSettingValue, setSettingValue } from '../../services/osSettings';
import { POLICIES, validateAndStore } from '../../services/upload.service';

/**
 * الموارد البشرية (البند العاشر):
 * - البيانات الشخصية الحساسة لمن يملك hr.manage، والرواتب لمن يملك salaries.view فقط.
 * - التقييمات سجل تاريخي لا يُعدل، والترقية لا تعتمد على النقاط وحدها.
 * - لا خصم تلقائي من الراتب: التأخير يُسجل، والخصم يدوي بسبب ومراجعة.
 */
export const hrRouter = Router();

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const n = (x: Prisma.Decimal | number | null | undefined) => Number(x ?? 0);
const has = (req: Request, ...p: Permission[]) => p.some((x) => req.auth!.perms.includes(x));
const need = (req: Request, ...p: Permission[]) => {
  if (!has(req, ...p)) throw forbidden('لا تملك صلاحية لهذا الإجراء');
};
const dayRe = /^\d{4}-\d{2}-\d{2}$/;

export const DEFAULT_CRITERIA = [
  { key: 'punctuality', label: 'الالتزام بالمواعيد', weight: 10 },
  { key: 'discipline', label: 'الانضباط', weight: 10 },
  { key: 'quality', label: 'جودة العمل الفني', weight: 15 },
  { key: 'safety', label: 'الالتزام بإجراءات السلامة', weight: 15 },
  { key: 'customers', label: 'التعامل مع العملاء', weight: 10 },
  { key: 'equipment', label: 'المحافظة على المعدات', weight: 10 },
  { key: 'speed', label: 'سرعة الإنجاز', weight: 8 },
  { key: 'teamwork', label: 'العمل الجماعي', weight: 8 },
  { key: 'problems', label: 'حل المشكلات', weight: 7 },
  { key: 'rework', label: 'قلة إعادة العمل الناتجة عن الأخطاء', weight: 7 },
];
type Criterion = (typeof DEFAULT_CRITERIA)[number];
const criteria = async () => (await getSettingValue<Criterion[]>('hr.evalCriteria')) ?? DEFAULT_CRITERIA;
const policy = async () => ({ workStart: '08:00', graceMinutes: 10, ...((await getSettingValue<{ workStart: string; graceMinutes: number }>('hr.policy')) ?? {}) });

/** الوقت المحلي في عمّان */
function ammanParts(d: Date) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = (t: string) => f.find((x) => x.type === t)!.value;
  return { day: `${g('year')}-${g('month')}-${g('day')}`, minutes: (Number(g('hour')) % 24) * 60 + Number(g('minute')) };
}
async function lateMinutes(at: Date) {
  const p = await policy();
  const [h, m] = p.workStart.split(':').map(Number);
  const diff = ammanParts(at).minutes - (h * 60 + m);
  return diff > p.graceMinutes ? diff : 0;
}

/** أيام الإجازة (شاملة) دون أيام الجمعة */
function leaveDays(from: string, to: string) {
  let c = 0;
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() !== 5) c++;
  return c;
}

const myEmployee = async (req: Request) => prisma.employee.findUnique({ where: { userId: req.auth!.sub } });

/** تقديم الموظف حسب صلاحية القارئ */
function present(e: Employee, req: Request, self = false) {
  const { nationalId, address, emergencyContact, baseSalary, allowances, dailyWage, ...rest } = e;
  return {
    ...rest,
    ...(has(req, 'hr.manage') || self ? { nationalId, address, emergencyContact } : {}),
    ...(has(req, 'salaries.view') || self ? { baseSalary: n(baseSalary), allowances: n(allowances), dailyWage: n(dailyWage) } : {}),
  };
}

// ───────────── الإعدادات: المستويات ومعايير التقييم وسياسة الدوام ─────────────

hrRouter.get('/levels', asyncHandler(async (_req, res) => ok(res, await prisma.careerLevel.findMany({ orderBy: { rank: 'asc' }, include: { _count: { select: { employees: true } } } }))));

hrRouter.put(
  '/levels/:id',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.object({
      name: z.string().trim().min(2).max(80),
      skills: z.string().max(2000), responsibilities: z.string().max(2000), permissions: z.string().max(2000),
      minScore: z.coerce.number().int().min(0).max(100), training: z.string().max(2000), promotionPoints: z.coerce.number().int().min(0).max(100000), conditions: z.string().max(2000),
    }).parse(req.body);
    const before = await prisma.careerLevel.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('المستوى غير موجود');
    const l = await prisma.careerLevel.update({ where: { id: before.id }, data: input });
    const d = changes(before as unknown as Record<string, unknown>, l as unknown as Record<string, unknown>);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'career_level', entityId: l.id, ...d, ip: clientIp(req) });
    ok(res, l);
  }),
);

hrRouter.get('/criteria', asyncHandler(async (_req, res) => ok(res, await criteria())));
hrRouter.put(
  '/criteria',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.array(z.object({ key: z.string().regex(/^[a-z_]{2,30}$/), label: z.string().trim().min(2).max(80), weight: z.coerce.number().int().min(0).max(100) })).min(1).max(20).parse(req.body);
    if (input.reduce((a, c) => a + c.weight, 0) !== 100) throw badRequest('مجموع الأوزان يجب أن يساوي 100');
    await setSettingValue('hr.evalCriteria', input);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'eval_criteria', after: input });
    ok(res, input);
  }),
);
hrRouter.get('/policy', asyncHandler(async (_req, res) => ok(res, await policy())));
hrRouter.put(
  '/policy',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.object({ workStart: z.string().regex(/^\d{2}:\d{2}$/), graceMinutes: z.coerce.number().int().min(0).max(120) }).parse(req.body);
    await setSettingValue('hr.policy', input);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'hr_policy', after: input });
    ok(res, input);
  }),
);

// ───────────── الخدمة الذاتية للموظف ─────────────

hrRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const e = await myEmployee(req);
    if (!e) { ok(res, null); return; }
    const today = ammanParts(new Date()).day;
    const [att, leaves, level, used] = await Promise.all([
      prisma.attendance.findUnique({ where: { employeeId_day: { employeeId: e.id, day: today } } }),
      prisma.leaveRequest.findMany({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
      e.levelId ? prisma.careerLevel.findUnique({ where: { id: e.levelId } }) : null,
      usedAnnual(e.id, today.slice(0, 4)),
    ]);
    ok(res, { employee: present(e, req, true), today: att, leaves, level, annualUsed: used, annualLeft: e.annualLeaveDays - used });
  }),
);

hrRouter.post(
  '/me/:action(check-in|check-out)',
  asyncHandler(async (req, res) => {
    const e = await myEmployee(req);
    if (!e) throw notFound('لا يوجد ملف موظف مرتبط بحسابك');
    const now = new Date();
    const day = ammanParts(now).day;
    const cur = await prisma.attendance.findUnique({ where: { employeeId_day: { employeeId: e.id, day } } });
    if (req.params.action === 'check-in') {
      if (cur?.checkIn) throw conflict('سُجل حضورك اليوم مسبقًا');
      const late = await lateMinutes(now);
      const a = await prisma.attendance.upsert({
        where: { employeeId_day: { employeeId: e.id, day } },
        create: { employeeId: e.id, day, checkIn: now, status: late ? 'LATE' : 'PRESENT', lateMinutes: late, source: 'self', recordedById: req.auth!.sub },
        update: { checkIn: now, status: late ? 'LATE' : 'PRESENT', lateMinutes: late, source: 'self' },
      });
      ok(res, a);
      return;
    }
    if (!cur?.checkIn) throw conflict('سجّل الحضور أولًا');
    if (cur.checkOut) throw conflict('سُجل انصرافك اليوم مسبقًا');
    ok(res, await prisma.attendance.update({ where: { id: cur.id }, data: { checkOut: now } }));
  }),
);

// ───────────── الموظفون ─────────────

const employeeInput = z.object({
  name: z.string().trim().min(2, 'اكتب الاسم').max(120),
  phone: z.string().trim().max(30).default(''),
  email: z.string().trim().max(120).default(''),
  jobTitle: z.string().trim().max(100).default(''),
  department: z.string().trim().max(100).default(''),
  managerId: z.string().max(40).nullable().optional(),
  userId: z.string().max(40).nullable().optional(),
  hireDate: z.coerce.date().nullable().optional(),
  contractType: z.enum(['FULL_TIME', 'PART_TIME', 'DAILY', 'CONTRACTOR', 'TRAINEE']).default('FULL_TIME'),
  status: z.enum(['ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED']).default('ACTIVE'),
  levelId: z.string().max(40).nullable().optional(),
  skills: z.array(z.string().trim().min(1).max(60)).max(40).default([]),
  certificates: z.string().max(3000).default(''),
  nationalId: z.string().trim().max(30).default(''),
  address: z.string().trim().max(300).default(''),
  emergencyContact: z.string().trim().max(200).default(''),
  baseSalary: z.coerce.number().min(0).max(1_000_000).optional(),
  allowances: z.coerce.number().min(0).max(1_000_000).optional(),
  dailyWage: z.coerce.number().min(0).max(100_000).optional(),
  annualLeaveDays: z.coerce.number().int().min(0).max(60).default(14),
  notes: z.string().max(3000).default(''),
});
const SALARY_KEYS = ['baseSalary', 'allowances', 'dailyWage'] as const;

hrRouter.get(
  '/employees',
  asyncHandler(async (req, res) => {
    need(req, 'hr.view', 'hr.manage', 'salaries.view');
    const q = z.object({ q: z.string().trim().optional(), status: z.string().optional(), department: z.string().optional() }).parse(req.query);
    const rows = await prisma.employee.findMany({
      where: {
        ...(q.status ? { status: q.status as never } : {}),
        ...(q.department ? { department: q.department } : {}),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }, { jobTitle: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      include: { level: { select: { rank: true, name: true } }, manager: { select: { id: true, name: true } } },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    ok(res, rows.map((e) => ({ ...present(e, req), level: e.level, manager: e.manager })));
  }),
);

/** خيارات الربط: المستخدمون غير المرتبطين بملف موظف */
hrRouter.get(
  '/link-options',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const linked = (await prisma.employee.findMany({ where: { userId: { not: null } }, select: { userId: true } })).map((e) => e.userId!);
    ok(res, await prisma.user.findMany({ where: { id: { notIn: linked }, active: true }, select: { id: true, name: true, email: true, jobRole: true }, orderBy: { name: 'asc' } }));
  }),
);

async function usedAnnual(employeeId: string, year: string) {
  const rows = await prisma.leaveRequest.findMany({ where: { employeeId, type: 'ANNUAL', status: 'APPROVED', fromDay: { startsWith: year } }, select: { days: true } });
  return rows.reduce((a, r) => a + r.days, 0);
}

hrRouter.get(
  '/employees/:id',
  asyncHandler(async (req, res) => {
    const e = await prisma.employee.findUnique({ where: { id: req.params.id }, include: { level: true, manager: { select: { id: true, name: true } } } });
    if (!e) throw notFound('الموظف غير موجود');
    const self = e.userId === req.auth!.sub;
    if (!self) need(req, 'hr.view', 'hr.manage', 'salaries.view');
    const year = ammanParts(new Date()).day.slice(0, 4);
    const [documents, attendance, leaves, evaluations, trainings, promotions, custody, tasks, used, levels] = await Promise.all([
      has(req, 'hr.manage') || self ? prisma.employeeDocument.findMany({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' } }) : [],
      prisma.attendance.findMany({ where: { employeeId: e.id }, orderBy: { day: 'desc' }, take: 31 }),
      prisma.leaveRequest.findMany({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' }, take: 30 }),
      prisma.evaluation.findMany({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' } }),
      prisma.training.findMany({ where: { employeeId: e.id }, orderBy: { date: 'desc' } }),
      prisma.promotion.findMany({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' } }),
      e.userId ? prisma.equipmentCustody.findMany({ where: { userId: e.userId, returnedAt: null }, include: { equipment: { select: { id: true, code: true, name: true } } } }) : [],
      e.userId ? prisma.projectTask.findMany({ where: { assigneeId: e.userId }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, title: true, status: true, dueDate: true, project: { select: { id: true, code: true } } } }) : [],
      usedAnnual(e.id, year),
      prisma.careerLevel.findMany({ orderBy: { rank: 'asc' }, select: { id: true, name: true, rank: true } }),
    ]);
    const evaluators = await prisma.user.findMany({ where: { id: { in: [...evaluations.map((x) => x.evaluatorId), ...promotions.map((p) => p.approvedById)] } }, select: { id: true, name: true } });
    ok(res, {
      ...present(e, req, self),
      level: e.level,
      manager: e.manager,
      documents, attendance, leaves, evaluations, trainings, promotions, custody, tasks, levels,
      annualUsed: used,
      annualLeft: e.annualLeaveDays - used,
      users: Object.fromEntries(evaluators.map((u) => [u.id, u.name])),
      canSeeSalary: has(req, 'salaries.view') || self,
      canManage: has(req, 'hr.manage'),
    });
  }),
);

async function checkEmployeeLinks(input: Partial<z.infer<typeof employeeInput>>, selfId?: string) {
  if (input.userId) {
    const other = await prisma.employee.findUnique({ where: { userId: input.userId }, select: { id: true } });
    if (other && other.id !== selfId) throw conflict('الحساب مرتبط بموظف آخر', { userId: 'الحساب مرتبط بموظف آخر' });
  }
  if (input.managerId && input.managerId === selfId) throw badRequest('لا يكون الموظف مديرًا لنفسه', { managerId: 'اختيار غير صحيح' });
}

hrRouter.post(
  '/employees',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = employeeInput.parse(req.body);
    if (SALARY_KEYS.some((k) => input[k] != null && input[k] !== 0) && !has(req, 'salaries.view')) throw forbidden('تحديد الراتب يحتاج صلاحية الرواتب');
    await checkEmployeeLinks(input);
    const e = await prisma.$transaction(async (tx) => tx.employee.create({ data: { ...input, code: await nextRef(tx, 'EMP') } }));
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'employee', entityId: e.id, after: { code: e.code, name: e.name }, ip: clientIp(req) });
    ok(res, present(e, req), 201);
  }),
);

hrRouter.patch(
  '/employees/:id',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = employeeInput.partial().parse(req.body);
    if (SALARY_KEYS.some((k) => k in input) && !has(req, 'salaries.view')) throw forbidden('تعديل الراتب يحتاج صلاحية الرواتب');
    const before = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound('الموظف غير موجود');
    await checkEmployeeLinks(input, before.id);
    const e = await prisma.employee.update({ where: { id: before.id }, data: input });
    const d = changes(present(before, req) as Record<string, unknown>, present(e, req) as Record<string, unknown>);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'employee', entityId: e.id, ...d, ip: clientIp(req) });
    ok(res, present(e, req));
  }),
);

hrRouter.post(
  '/employees/:id/documents',
  uploadGuard(20),
  memoryUpload(10, 5).array('files', 5),
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const e = await prisma.employee.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!e) throw notFound('الموظف غير موجود');
    const stored = await validateAndStore(req.files as Express.Multer.File[] | undefined, POLICIES.documents, 'hr/documents');
    if (!stored.length) throw badRequest('أرفق ملفًا');
    const name = String(req.body?.name ?? '').slice(0, 150);
    await prisma.employeeDocument.createMany({ data: stored.map((f) => ({ employeeId: e.id, name: name || f.originalName || 'مستند', url: f.url, publicId: f.publicId, byId: req.auth!.sub })) });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'upload_document', entity: 'employee', entityId: e.id, ip: clientIp(req) });
    ok(res, { added: stored.length }, 201);
  }),
);

// ───────────── الحضور ─────────────

hrRouter.post(
  '/attendance',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.object({
      employeeId: z.string().min(1),
      day: z.string().regex(dayRe),
      checkIn: z.coerce.date().nullable().optional(),
      checkOut: z.coerce.date().nullable().optional(),
      status: z.enum(['PRESENT', 'LATE', 'ABSENT', 'LEAVE', 'HOLIDAY']),
      note: z.string().trim().max(500).default(''),
    }).parse(req.body);
    const cur = await prisma.attendance.findUnique({ where: { employeeId_day: { employeeId: input.employeeId, day: input.day } } });
    // تعديل سجل قائم يحتاج سببًا موثقًا
    if (cur && input.note.length < 3) throw badRequest('تعديل سجل حضور قائم يحتاج سببًا', { note: 'اكتب سبب التعديل' });
    const late = input.checkIn && input.status !== 'ABSENT' ? await lateMinutes(input.checkIn) : 0;
    const status = input.status === 'PRESENT' && late ? 'LATE' : input.status;
    const data = { checkIn: input.checkIn ?? null, checkOut: input.checkOut ?? null, status, lateMinutes: late, note: input.note, source: 'admin', recordedById: req.auth!.sub } as const;
    const a = await prisma.attendance.upsert({ where: { employeeId_day: { employeeId: input.employeeId, day: input.day } }, create: { employeeId: input.employeeId, day: input.day, ...data }, update: data });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: cur ? 'update' : 'create', entity: 'attendance', entityId: a.id, before: cur ? { status: cur.status, checkIn: cur.checkIn?.toISOString() ?? null } : undefined, after: { status, day: input.day }, reason: cur ? input.note : null, ip: clientIp(req) });
    ok(res, a);
  }),
);

/** التقرير الشهري للحضور */
hrRouter.get(
  '/attendance',
  asyncHandler(async (req, res) => {
    need(req, 'hr.view', 'hr.manage');
    const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).default(ammanParts(new Date()).day.slice(0, 7)) }).parse(req.query);
    const [emps, rows, leaves] = await Promise.all([
      prisma.employee.findMany({ where: { status: { not: 'TERMINATED' } }, select: { id: true, code: true, name: true, department: true }, orderBy: { name: 'asc' } }),
      prisma.attendance.findMany({ where: { day: { startsWith: month } } }),
      prisma.leaveRequest.findMany({ where: { status: 'APPROVED', fromDay: { lte: `${month}-31` }, toDay: { gte: `${month}-01` } } }),
    ]);
    ok(res, {
      month,
      rows: emps.map((e) => {
        const mine = rows.filter((r) => r.employeeId === e.id);
        const cnt = (s: string) => mine.filter((r) => r.status === s).length;
        return {
          ...e,
          present: cnt('PRESENT'), late: cnt('LATE'), absent: cnt('ABSENT'), leave: cnt('LEAVE'),
          lateMinutes: mine.reduce((a, r) => a + r.lateMinutes, 0),
          approvedLeaves: leaves.filter((l) => l.employeeId === e.id).map((l) => ({ type: l.type, fromDay: l.fromDay, toDay: l.toDay, days: l.days })),
          days: mine.map((r) => ({ day: r.day, status: r.status, lateMinutes: r.lateMinutes, checkIn: r.checkIn, checkOut: r.checkOut, note: r.note })),
        };
      }),
    });
  }),
);

// ───────────── الإجازات ─────────────

hrRouter.get(
  '/leaves',
  asyncHandler(async (req, res) => {
    need(req, 'hr.view', 'hr.manage');
    const { status } = z.object({ status: z.string().optional() }).parse(req.query);
    ok(res, await prisma.leaveRequest.findMany({ where: status ? { status: status as never } : {}, include: { employee: { select: { id: true, name: true, code: true, userId: true } } }, orderBy: { createdAt: 'desc' }, take: 200 }));
  }),
);

hrRouter.post(
  '/leaves',
  asyncHandler(async (req, res) => {
    const input = z.object({
      employeeId: z.string().optional(),
      type: z.enum(['ANNUAL', 'SICK', 'UNPAID', 'OTHER']),
      fromDay: z.string().regex(dayRe, 'اختر التاريخ'),
      toDay: z.string().regex(dayRe, 'اختر التاريخ'),
      reason: z.string().trim().max(1000).default(''),
    }).parse(req.body);
    const me = await myEmployee(req);
    const employeeId = input.employeeId ?? me?.id;
    if (!employeeId) throw notFound('لا يوجد ملف موظف مرتبط بحسابك');
    if (employeeId !== me?.id) need(req, 'hr.manage');
    if (input.toDay < input.fromDay) throw badRequest('تاريخ النهاية قبل البداية', { toDay: 'تاريخ غير صحيح' });
    const days = leaveDays(input.fromDay, input.toDay);
    if (!days) throw badRequest('لا توجد أيام عمل في الفترة');
    const overlap = await prisma.leaveRequest.findFirst({ where: { employeeId, status: { in: ['PENDING', 'APPROVED'] }, fromDay: { lte: input.toDay }, toDay: { gte: input.fromDay } } });
    if (overlap) throw conflict('توجد إجازة متداخلة مع هذه الفترة', { code: 'OVERLAP' });
    const emp = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    if (input.type === 'ANNUAL') {
      const used = await usedAnnual(employeeId, input.fromDay.slice(0, 4));
      if (used + days > emp.annualLeaveDays) throw conflict(`الرصيد السنوي المتبقي ${emp.annualLeaveDays - used} يوم`, { code: 'NO_BALANCE' });
    }
    const l = await prisma.leaveRequest.create({ data: { employeeId, type: input.type, fromDay: input.fromDay, toDay: input.toDay, reason: input.reason, days, requestedById: req.auth!.sub } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'request', entity: 'leave', entityId: l.id, after: { type: l.type, days } });
    ok(res, l, 201);
  }),
);

hrRouter.post(
  '/leaves/:id/decide',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().trim().max(500).default('') }).parse(req.body);
    const l = await prisma.leaveRequest.findUnique({ where: { id: req.params.id }, include: { employee: { select: { userId: true, annualLeaveDays: true } } } });
    if (!l) throw notFound('الطلب غير موجود');
    if (l.status !== 'PENDING') throw conflict('تم البت في الطلب مسبقًا');
    if (l.employee.userId === req.auth!.sub) throw forbidden('لا يعتمد الموظف إجازته بنفسه');
    if (!approve && note.length < 3) throw badRequest('اكتب سبب الرفض', { note: 'اكتب السبب' });
    if (approve && l.type === 'ANNUAL') {
      const used = await usedAnnual(l.employeeId, l.fromDay.slice(0, 4));
      if (used + l.days > l.employee.annualLeaveDays) throw conflict('الرصيد السنوي لا يكفي', { code: 'NO_BALANCE' });
    }
    const u = await prisma.leaveRequest.updateMany({ where: { id: l.id, status: 'PENDING' }, data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: req.auth!.sub, decisionNote: note, decidedAt: new Date() } });
    if (!u.count) throw conflict('تم البت في الطلب مسبقًا');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: approve ? 'approve' : 'reject', entity: 'leave', entityId: l.id, reason: note || null });
    ok(res, { status: approve ? 'APPROVED' : 'REJECTED' });
  }),
);

hrRouter.post(
  '/leaves/:id/cancel',
  asyncHandler(async (req, res) => {
    const l = await prisma.leaveRequest.findUnique({ where: { id: req.params.id }, include: { employee: { select: { userId: true } } } });
    if (!l) throw notFound('الطلب غير موجود');
    if (l.employee.userId !== req.auth!.sub) need(req, 'hr.manage');
    const u = await prisma.leaveRequest.updateMany({ where: { id: l.id, status: 'PENDING' }, data: { status: 'REVERSED', decidedById: req.auth!.sub, decisionNote: 'أُلغي الطلب', decidedAt: new Date() } });
    if (!u.count) throw conflict('يُلغى الطلب قبل البت فيه فقط');
    ok(res, { cancelled: true });
  }),
);

// ───────────── التقييمات والتدريب والترقيات ─────────────

hrRouter.post(
  '/employees/:id/evaluations',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const e = await prisma.employee.findUnique({ where: { id: req.params.id } });
    if (!e) throw notFound('الموظف غير موجود');
    if (e.userId === req.auth!.sub) throw forbidden('لا يقيّم الموظف نفسه');
    const crit = await criteria();
    const input = z.object({ period: z.string().trim().min(4).max(20), scores: z.record(z.string(), z.coerce.number().min(0).max(10)), notes: z.string().trim().max(3000).default('') }).parse(req.body);
    const missing = crit.filter((c) => input.scores[c.key] == null);
    if (missing.length) throw badRequest(`أكمل تقييم: ${missing.map((c) => c.label).join('، ')}`);
    const weights = crit.reduce((a, c) => a + c.weight, 0) || 1;
    const total = Math.round(crit.reduce((a, c) => a + (input.scores[c.key] / 10) * c.weight, 0) * (100 / weights));
    const ev = await prisma.evaluation.create({ data: { employeeId: e.id, period: input.period, scores: input.scores, criteria: crit, total, notes: input.notes, evaluatorId: req.auth!.sub } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'evaluate', entity: 'employee', entityId: e.id, after: { period: input.period, total } });
    ok(res, ev, 201);
  }),
);

hrRouter.post(
  '/employees/:id/trainings',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.object({ title: z.string().trim().min(2).max(200), provider: z.string().trim().max(200).default(''), date: z.coerce.date(), hours: z.coerce.number().int().min(0).max(1000).default(0), passed: z.boolean().default(true), note: z.string().trim().max(1000).default('') }).parse(req.body);
    const t = await prisma.training.create({ data: { ...input, employeeId: req.params.id, byId: req.auth!.sub } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'training', entity: 'employee', entityId: req.params.id, after: { title: input.title } });
    ok(res, t, 201);
  }),
);

/** الترقية: آخر تقييم ≥ الحد الأدنى للمستوى + تأكيد المهارة والسلامة والاعتماد الفني */
hrRouter.post(
  '/employees/:id/promote',
  asyncHandler(async (req, res) => {
    need(req, 'hr.manage');
    const input = z.object({ toLevelId: z.string().min(1), skillsConfirmed: z.boolean(), safetyConfirmed: z.boolean(), technicalApproval: z.boolean(), reason: z.string().trim().min(5, 'اكتب مبررات الترقية').max(2000) }).parse(req.body);
    const e = await prisma.employee.findUnique({ where: { id: req.params.id }, include: { level: true } });
    if (!e) throw notFound('الموظف غير موجود');
    if (e.userId === req.auth!.sub) throw forbidden('لا يرقّي الموظف نفسه');
    const to = await prisma.careerLevel.findUnique({ where: { id: input.toLevelId } });
    if (!to) throw notFound('المستوى غير موجود');
    if (e.level && to.rank <= e.level.rank) throw badRequest('المستوى المطلوب ليس أعلى من الحالي');
    if (!input.skillsConfirmed || !input.safetyConfirmed || !input.technicalApproval) {
      throw badRequest('الترقية لا تعتمد على النقاط وحدها: يلزم استيفاء المهارة والسلامة والاعتماد الفني', { code: 'CONDITIONS' });
    }
    const last = await prisma.evaluation.findFirst({ where: { employeeId: e.id }, orderBy: { createdAt: 'desc' } });
    if (!last) throw conflict('لا يوجد تقييم للموظف', { code: 'NO_EVALUATION' });
    if (last.total < to.minScore) throw conflict(`آخر تقييم (${last.total}) أقل من الحد الأدنى للمستوى (${to.minScore})`, { code: 'LOW_SCORE' });
    const p = await prisma.$transaction(async (tx) => {
      const pr = await tx.promotion.create({ data: { employeeId: e.id, fromLevelId: e.levelId, toLevelId: to.id, evaluationScore: last.total, skillsConfirmed: true, safetyConfirmed: true, technicalApproval: true, reason: input.reason, approvedById: req.auth!.sub } });
      await tx.employee.update({ where: { id: e.id }, data: { levelId: to.id } });
      return pr;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'promote', entity: 'employee', entityId: e.id, before: { level: e.level?.name ?? null }, after: { level: to.name }, reason: input.reason, ip: clientIp(req) });
    ok(res, p, 201);
  }),
);

// ───────────── الرواتب والمستحقات (salaries.view) ─────────────

const lineView = (l: Prisma.PayrollLineGetPayload<{ include: { employee: { select: { id: true; code: true; name: true; contractType: true } } } }>) => ({
  ...l, base: n(l.base), allowances: n(l.allowances), overtime: n(l.overtime), deductions: n(l.deductions), net: n(l.net),
});

hrRouter.get(
  '/payroll',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    const rows = await prisma.payrollRun.findMany({ orderBy: { period: 'desc' }, include: { _count: { select: { lines: true } } } });
    ok(res, rows.map((r) => ({ ...r, total: n(r.total) })));
  }),
);

hrRouter.get(
  '/payroll/:id',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    const r = await prisma.payrollRun.findUnique({ where: { id: req.params.id }, include: { lines: { include: { employee: { select: { id: true, code: true, name: true, contractType: true } } }, orderBy: { employee: { name: 'asc' } } } } });
    if (!r) throw notFound('المسير غير موجود');
    ok(res, { ...r, total: n(r.total), lines: r.lines.map(lineView) });
  }),
);

async function recalcRun(tx: Prisma.TransactionClient, runId: string) {
  const s = await tx.payrollLine.aggregate({ where: { runId }, _sum: { net: true } });
  await tx.payrollRun.update({ where: { id: runId }, data: { total: s._sum.net ?? 0 } });
}

hrRouter.post(
  '/payroll',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    need(req, 'finance.create', 'hr.manage');
    const { period } = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/, 'الصيغة YYYY-MM') }).parse(req.body ?? {});
    const exists = await prisma.payrollRun.findUnique({ where: { period } });
    if (exists) throw conflict('يوجد مسير لهذا الشهر', { code: 'DUPLICATE_PERIOD', id: exists.id });
    const emps = await prisma.employee.findMany({ where: { status: { in: ['ACTIVE', 'ON_LEAVE'] } } });
    const att = await prisma.attendance.findMany({ where: { day: { startsWith: period }, status: { in: ['PRESENT', 'LATE'] } }, select: { employeeId: true } });
    const run = await prisma.$transaction(async (tx) => {
      const r = await tx.payrollRun.create({ data: { period, createdById: req.auth!.sub } });
      for (const e of emps) {
        const days = att.filter((a) => a.employeeId === e.id).length;
        const base = e.contractType === 'DAILY' ? r3(n(e.dailyWage) * days) : n(e.baseSalary);
        const allowances = n(e.allowances);
        await tx.payrollLine.create({ data: { runId: r.id, employeeId: e.id, base, allowances, daysWorked: days, net: r3(base + allowances) } });
      }
      await recalcRun(tx, r.id);
      return r;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'payroll', entityId: run.id, after: { period, employees: emps.length } });
    ok(res, run, 201);
  }),
);

/** تعديل بند قبل الاعتماد — الخصم يدوي ويحتاج سببًا (لا خصم تلقائي) */
hrRouter.put(
  '/payroll/:id/lines/:lineId',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    need(req, 'finance.create', 'hr.manage');
    const input = z.object({ overtime: z.coerce.number().min(0).max(100_000), deductions: z.coerce.number().min(0).max(100_000), deductionNote: z.string().trim().max(500).default('') }).parse(req.body);
    if (input.deductions > 0 && input.deductionNote.length < 3) throw badRequest('الخصم يحتاج سببًا موثقًا', { deductionNote: 'اكتب سبب الخصم' });
    const line = await prisma.payrollLine.findFirst({ where: { id: req.params.lineId, runId: req.params.id }, include: { run: true } });
    if (!line) throw notFound('البند غير موجود');
    if (line.run.status !== 'DRAFT') throw conflict('المسير معتمد — لا يُعدل', { code: 'LOCKED' });
    const net = r3(n(line.base) + n(line.allowances) + input.overtime - input.deductions);
    if (net < 0) throw badRequest('الصافي لا يكون سالبًا');
    await prisma.$transaction(async (tx) => {
      await tx.payrollLine.update({ where: { id: line.id }, data: { ...input, net } });
      await recalcRun(tx, line.runId);
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'payroll_line', entityId: line.id, before: { overtime: n(line.overtime), deductions: n(line.deductions) }, after: input, reason: input.deductionNote || null });
    ok(res, { net });
  }),
);

hrRouter.post(
  '/payroll/:id/approve',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    need(req, 'finance.approve');
    const r = await prisma.payrollRun.findUnique({ where: { id: req.params.id } });
    if (!r) throw notFound('المسير غير موجود');
    if (r.createdById === req.auth!.sub && req.auth!.role !== 'ADMIN') throw forbidden('يعتمد المسير مستخدم غير منشئه');
    const u = await prisma.payrollRun.updateMany({ where: { id: r.id, status: 'DRAFT' }, data: { status: 'APPROVED', approvedById: req.auth!.sub, approvedAt: new Date() } });
    if (!u.count) throw conflict('المسير معتمد مسبقًا');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'approve', entity: 'payroll', entityId: r.id, after: { total: n(r.total) } });
    ok(res, { status: 'APPROVED' });
  }),
);

/** الصرف: ينشئ سند صرف رواتب معتمدًا مرتبطًا بالمسير (مرة واحدة) */
hrRouter.post(
  '/payroll/:id/pay',
  asyncHandler(async (req, res) => {
    need(req, 'salaries.view');
    need(req, 'finance.approve');
    const { accountId } = z.object({ accountId: z.string().min(1, 'اختر الحساب') }).parse(req.body ?? {});
    const r = await prisma.payrollRun.findUnique({ where: { id: req.params.id } });
    if (!r) throw notFound('المسير غير موجود');
    if (r.status !== 'APPROVED') throw conflict(r.status === 'PAID' ? 'صُرف المسير مسبقًا' : 'اعتمد المسير أولًا');
    const v = await prisma.$transaction(async (tx) => {
      const u = await tx.payrollRun.updateMany({ where: { id: r.id, status: 'APPROVED' }, data: { status: 'PAID', paidAt: new Date() } });
      if (!u.count) throw conflict('صُرف المسير مسبقًا');
      return tx.voucher.create({
        data: { number: await nextRef(tx, 'PAY'), category: 'SALARIES', amount: r.total, accountId, date: new Date(), description: `رواتب شهر ${r.period}`, payrollRunId: r.id, status: 'APPROVED', createdById: req.auth!.sub, approvedById: req.auth!.sub, approvedAt: new Date() },
      });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'pay', entity: 'payroll', entityId: r.id, after: { voucher: v.number, total: n(r.total) } });
    ok(res, { voucher: v.number });
  }),
);
