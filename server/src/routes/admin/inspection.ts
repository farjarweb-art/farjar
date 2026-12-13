import { randomBytes } from 'crypto';
import { Prisma, type InspectionReport } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { nextRef } from '../../lib/refs';
import { memoryUpload, uploadGuard } from '../../middleware/upload';
import { DEFAULT_BANDS, SCORE_VALUES, computeScore, type ScoreBand, type Snapshot } from '../../services/autoScore';
import { notify } from '../../services/notifications.service';
import { getSettingValue, setSettingValue } from '../../services/osSettings';
import { advanceStatus, logEvent } from '../../services/siteServices.service';
import { POLICIES, validateAndStore } from '../../services/upload.service';

/**
 * التقارير الفنية وAuto Score (FARJAR OS — المرحلة الثانية):
 * الفني يعبئ ← مسودة ← يرسل للمشرف ← المشرف يراجع (يعيد أو يعتمد فنيًا) ← المخول يعتمد نهائيًا ← يظهر للعميل.
 * بعد الاعتماد: أي تعديل ينشئ إصدارًا جديدًا وتبقى النسخة السابقة محفوظة.
 */
export const inspectionRouter = Router();

const perms = (req: Request) => req.auth!.perms;
const has = (req: Request, p: string) => perms(req).includes(p as never);
const need = (req: Request, ...p: string[]) => {
  if (!p.some((x) => has(req, x))) throw forbidden('لا تملك صلاحية لهذا الإجراء');
};

/** الفني بدون صلاحية "كل الزيارات" يرى ويعبئ زياراته فقط (البند 22/11) */
export async function assertVisitAccess(req: Request, requestId: string) {
  if (has(req, 'visits.all') || has(req, 'services.requests')) return;
  const tech = await prisma.technician.findUnique({ where: { userId: req.auth!.sub } });
  const r = await prisma.serviceRequest.findFirst({ where: { id: requestId, deletedAt: null }, select: { technicianId: true } });
  if (!tech || !r || r.technicianId !== tech.id) throw notFound('الزيارة غير موجودة');
}

export const independentReview = async () => (await getSettingValue<boolean>('os.independentReview')) ?? true;
export const scoreBands = async () => (await getSettingValue<{ bands: ScoreBand[] }>('os.scoreBands'))?.bands ?? DEFAULT_BANDS;

export const reportInclude = {
  results: true,
  measurements: { orderBy: { sortOrder: 'asc' } },
  issues: { orderBy: { no: 'asc' } },
  photos: { orderBy: { createdAt: 'asc' } },
  request: {
    select: {
      id: true, number: true, ref: true, name: true, phone: true, scheduledAt: true, address: true, area: true, propertyType: true, status: true, customerId: true,
      technician: { select: { id: true, name: true } },
      property: { select: { id: true, code: true, title: true, type: true, city: true, area: true, address: true, sizeSqm: true, floors: true, ageYears: true } },
    },
  },
} satisfies Prisma.InspectionReportInclude;

type FullReport = Prisma.InspectionReportGetPayload<{ include: typeof reportInclude }>;

async function userNames(ids: (string | null)[]) {
  const list = ids.filter((x): x is string => Boolean(x));
  const users = list.length ? await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } }) : [];
  return Object.fromEntries(users.map((u) => [u.id, u.name]));
}

export async function presentReport(r: FullReport) {
  const snap = r.snapshot as unknown as Snapshot;
  const score = computeScore(snap, r.results.map((x) => ({ itemId: x.itemId, score: x.score })));
  const names = await userNames([r.preparedById, r.reviewedById, r.approvedById]);
  return {
    ...r,
    snapshot: snap,
    score: r.score === null ? null : Number(r.score),
    completion: r.completion === null ? null : Number(r.completion),
    issues: r.issues.map((i) => ({ ...i, estCost: i.estCost === null ? null : Number(i.estCost) })),
    auto: score,
    preparedBy: r.preparedById ? names[r.preparedById] ?? null : null,
    reviewedBy: r.reviewedById ? names[r.reviewedById] ?? null : null,
    approvedBy: r.approvedById ? names[r.approvedById] ?? null : null,
  };
}

async function loadReport(id: string) {
  const r = await prisma.inspectionReport.findUnique({ where: { id }, include: reportInclude });
  if (!r) throw notFound('التقرير غير موجود');
  return r;
}

// ───── النماذج والأوزان ─────

inspectionRouter.get(
  '/templates',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.inspectionTemplate.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { sections: { orderBy: { sortOrder: 'asc' }, include: { items: { orderBy: { sortOrder: 'asc' } } } } },
    });
    ok(res, { templates: rows.map((t) => ({ ...t, sections: t.sections.map((s) => ({ ...s, weight: Number(s.weight) })) })), bands: await scoreBands(), independentReview: await independentReview() });
  }),
);

const templateInput = z.object({
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,60}$/, 'المعرّف: أحرف إنجليزية صغيرة وأرقام وشرطات'),
  name: z.string().trim().min(3).max(160),
  nameEn: z.string().trim().max(160).default(''),
  description: z.string().trim().max(500).default(''),
  active: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(1000).default(0),
  reason: z.string().trim().max(300).optional(),
  sections: z
    .array(
      z.object({
        code: z.string().trim().min(1).max(4),
        name: z.string().trim().min(2).max(160),
        nameEn: z.string().trim().max(160).default(''),
        weight: z.coerce.number().min(0).max(100),
        critical: z.boolean().default(false),
        items: z.array(z.object({ id: z.string().max(40).optional(), name: z.string().trim().min(2).max(240), essential: z.boolean().default(false), active: z.boolean().default(true) })).min(1).max(60),
      }),
    )
    .min(1)
    .max(20)
    .refine((ss) => Math.abs(ss.reduce((a, s) => a + s.weight, 0) - 100) < 0.01, 'مجموع أوزان الأقسام يجب أن يساوي 100')
    .refine((ss) => new Set(ss.map((s) => s.code)).size === ss.length, 'رموز الأقسام مكررة'),
});

/** إنشاء نموذج أو تعديله (بما فيه الأوزان) — صلاحية الاعتماد النهائي، ويُوثَّق اسم المعتمد. لا يؤثر على التقارير السابقة. */
inspectionRouter.put(
  '/templates/:id?',
  asyncHandler(async (req, res) => {
    need(req, 'reports.approve');
    const input = templateInput.parse(req.body);
    const existing = req.params.id ? await prisma.inspectionTemplate.findUnique({ where: { id: req.params.id }, include: { sections: { include: { items: true } } } }) : null;
    if (req.params.id && !existing) throw notFound('النموذج غير موجود');
    const clash = await prisma.inspectionTemplate.findUnique({ where: { slug: input.slug } });
    if (clash && clash.id !== existing?.id) throw conflict('المعرّف مستخدم', { field: 'slug' });
    const saved = await prisma.$transaction(async (tx) => {
      const t = existing
        ? await tx.inspectionTemplate.update({ where: { id: existing.id }, data: { slug: input.slug, name: input.name, nameEn: input.nameEn, description: input.description, active: input.active, sortOrder: input.sortOrder } })
        : await tx.inspectionTemplate.create({ data: { slug: input.slug, name: input.name, nameEn: input.nameEn, description: input.description, active: input.active, sortOrder: input.sortOrder } });
      // البنود القديمة لا تُحذف إن وُجدت في تقارير — تُوقف بدلًا من ذلك
      const keepSections = new Set(input.sections.map((s) => s.code));
      for (const old of existing?.sections ?? []) if (!keepSections.has(old.code)) await tx.templateItem.updateMany({ where: { sectionId: old.id }, data: { active: false } });
      for (const [si, s] of input.sections.entries()) {
        const sec = await tx.templateSection.upsert({
          where: { templateId_code: { templateId: t.id, code: s.code } },
          create: { templateId: t.id, code: s.code, name: s.name, nameEn: s.nameEn, weight: new Prisma.Decimal(s.weight), critical: s.critical, sortOrder: si },
          update: { name: s.name, nameEn: s.nameEn, weight: new Prisma.Decimal(s.weight), critical: s.critical, sortOrder: si },
        });
        const keep = new Set<string>();
        for (const [ii, it] of s.items.entries()) {
          const found = it.id ? await tx.templateItem.findFirst({ where: { id: it.id, sectionId: sec.id } }) : null;
          const row = found
            ? await tx.templateItem.update({ where: { id: found.id }, data: { name: it.name, essential: it.essential, active: it.active, sortOrder: ii } })
            : await tx.templateItem.create({ data: { sectionId: sec.id, name: it.name, essential: it.essential, active: it.active, sortOrder: ii } });
          keep.add(row.id);
        }
        await tx.templateItem.updateMany({ where: { sectionId: sec.id, id: { notIn: [...keep] } }, data: { active: false } });
      }
      return t;
    });
    // الأقسام المحذوفة تصبح بوزن 0 (تبقى للتاريخ)
    const keepCodes = input.sections.map((s) => s.code);
    await prisma.templateSection.updateMany({ where: { templateId: saved.id, code: { notIn: keepCodes } }, data: { weight: 0 } });
    await audit({
      actorType: 'admin', actorId: req.auth!.sub, action: existing ? 'update' : 'create', entity: 'inspection_template', entityId: saved.id, ip: clientIp(req),
      before: existing ? { weights: Object.fromEntries(existing.sections.map((s) => [s.code, Number(s.weight)])) } : undefined,
      after: { weights: Object.fromEntries(input.sections.map((s) => [s.code, s.weight])) },
      reason: input.reason ?? null,
    });
    ok(res, { id: saved.id }, existing ? 200 : 201);
  }),
);

/** حدود التصنيف وسياسة المراجعة المستقلة — بصلاحية الاعتماد، مع توثيق المعتمد */
inspectionRouter.put(
  '/policy',
  asyncHandler(async (req, res) => {
    need(req, 'reports.approve');
    const input = z
      .object({
        bands: z.array(z.object({ min: z.coerce.number().min(0).max(100), label: z.string().trim().min(2).max(60) })).min(2).max(8).refine((b) => b.some((x) => x.min === 0), 'يجب أن يبدأ أحد التصنيفات من 0'),
        independentReview: z.boolean(),
      })
      .parse(req.body);
    const before = { bands: await scoreBands(), independentReview: await independentReview() };
    await setSettingValue('os.scoreBands', { bands: input.bands, approvedBy: req.auth!.sub, approvedAt: new Date().toISOString() });
    await setSettingValue('os.independentReview', input.independentReview);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'policy', entity: 'inspection_policy', before, after: input, ip: clientIp(req) });
    ok(res, input);
  }),
);

// ───── التقارير ─────

/** قائمة التقارير (للمراجعة والاعتماد) */
inspectionRouter.get(
  '/reports',
  asyncHandler(async (req, res) => {
    const { status, requestId, mine } = z.object({ status: z.string().max(30).optional(), requestId: z.string().max(40).optional(), mine: z.enum(['true']).optional() }).parse(req.query);
    if (requestId) await assertVisitAccess(req, requestId);
    else if (!mine) need(req, 'reports.review', 'reports.approve', 'visits.all', 'services.requests');
    // «تقاريري»: ما أعدّه الموظف أو ما يخص زياراته المسندة إليه
    const tech = mine ? await prisma.technician.findUnique({ where: { userId: req.auth!.sub }, select: { id: true } }) : null;
    const rows = await prisma.inspectionReport.findMany({
      where: {
        ...(requestId ? { requestId } : {}),
        ...(mine ? { OR: [{ preparedById: req.auth!.sub }, ...(tech ? [{ request: { technicianId: tech.id } }] : [])] } : {}),
        ...(status ? { status: { in: status.split(',') as never[] } } : { status: { not: 'SUPERSEDED' } }),
      },
      orderBy: [{ submittedAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
      take: 200,
      select: {
        id: true, number: true, version: true, status: true, score: true, completion: true, hasCritical: true, grade: true, updatedAt: true, approvedAt: true,
        submittedAt: true, preparedById: true, approvedById: true, reviewNote: true,
        template: { select: { name: true } },
        request: { select: { id: true, number: true, name: true, customerId: true, customer: { select: { name: true } }, property: { select: { id: true, code: true, title: true, area: true } }, technician: { select: { name: true } } } },
      },
    });
    const names = await userNames(rows.flatMap((r) => [r.preparedById, r.approvedById]));
    ok(res, rows.map((r) => ({
      ...r,
      score: r.score === null ? null : Number(r.score),
      completion: r.completion === null ? null : Number(r.completion),
      preparedByName: (r.preparedById && names[r.preparedById]) || r.request.technician?.name || null,
      approvedByName: (r.approvedById && names[r.approvedById]) || null,
      customerName: r.request.customer?.name ?? r.request.name,
    })));
  }),
);

/** إنشاء تقرير لزيارة: تقرير نهائي واحد فعّال لكل زيارة (البند 22/2) */
inspectionRouter.post(
  '/reports',
  asyncHandler(async (req, res) => {
    need(req, 'reports.fill');
    const { requestId, templateId } = z.object({ requestId: z.string().max(40), templateId: z.string().max(40) }).parse(req.body);
    await assertVisitAccess(req, requestId);
    const existing = await prisma.inspectionReport.findFirst({ where: { requestId, status: { not: 'SUPERSEDED' } } });
    if (existing) throw conflict('لهذه الزيارة تقرير قائم — افتحه أو أنشئ إصدارًا جديدًا منه', { reportId: existing.id });
    const t = await prisma.inspectionTemplate.findFirst({
      where: { id: templateId, active: true },
      include: { sections: { orderBy: { sortOrder: 'asc' }, include: { items: { where: { active: true }, orderBy: { sortOrder: 'asc' } } } } },
    });
    if (!t) throw notFound('نموذج الفحص غير موجود');
    // نسخة الأوزان والبنود وحدود التصنيف وقت الإنشاء — لا تتغير بتعديل النموذج لاحقًا
    const snapshot: Snapshot = {
      templateId: t.id,
      templateName: t.name,
      bands: await scoreBands(),
      sections: t.sections
        .filter((s) => Number(s.weight) > 0 && s.items.length)
        .map((s) => ({ code: s.code, name: s.name, weight: Number(s.weight), critical: s.critical, items: s.items.map((i) => ({ id: i.id, name: i.name, essential: i.essential })) })),
    };
    const report = await prisma.$transaction(async (tx) => {
      const number = await nextRef(tx, 'RPT');
      const r = await tx.inspectionReport.create({
        data: {
          number,
          requestId,
          templateId: t.id,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          preparedById: req.auth!.sub,
          results: { create: snapshot.sections.flatMap((s) => s.items.map((i) => ({ itemId: i.id, sectionCode: s.code, itemName: i.name }))) },
        },
      });
      const sr = await tx.serviceRequest.findUniqueOrThrow({ where: { id: requestId } });
      await advanceStatus(tx, sr, 'REPORT_IN_PROGRESS', { id: req.auth!.sub, name: req.auth!.name });
      return r;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'inspection_report', entityId: report.id, after: { number: report.number, template: t.name } });
    ok(res, { id: report.id }, 201);
  }),
);

inspectionRouter.get(
  '/reports/:id',
  asyncHandler(async (req, res) => {
    const r = await loadReport(req.params.id);
    await assertVisitAccess(req, r.requestId);
    const versions = await prisma.inspectionReport.findMany({ where: { number: r.number }, orderBy: { version: 'asc' }, select: { id: true, version: true, status: true, approvedAt: true, changeReason: true, createdAt: true } });
    ok(res, { ...(await presentReport(r)), versions });
  }),
);

const scoreField = z.enum(SCORE_VALUES).nullable();
const saveInput = z.object({
  /** رقم المراجعة الذي بُني عليه التعديل — يمنع تضارب النسخ بين جهازين أو بعد العمل دون إنترنت */
  rev: z.coerce.number().int().min(1),
  results: z
    .array(z.object({ itemId: z.string().max(40), score: scoreField, note: z.string().max(2000).default(''), location: z.string().max(300).default(''), reason: z.string().max(500).default(''), device: z.string().max(120).default(''), photoIds: z.array(z.string().max(40)).max(20).default([]) }))
    .max(400)
    .optional(),
  measurements: z
    .array(z.object({ sectionCode: z.string().max(4).default(''), kind: z.string().trim().min(1).max(120), location: z.string().max(200).default(''), value: z.string().trim().min(1).max(60), unit: z.string().max(30).default(''), device: z.string().max(120).default(''), reference: z.string().max(120).default(''), note: z.string().max(500).default('') }))
    .max(200)
    .optional(),
  issues: z
    .array(
      z.object({
        sectionCode: z.string().max(4).default(''),
        location: z.string().trim().min(1, 'اكتب موقع المشكلة').max(300),
        description: z.string().trim().min(3, 'اكتب وصف المشكلة').max(3000),
        cause: z.string().max(1000).default(''),
        certainty: z.enum(['CONFIRMED', 'LIKELY', 'NEEDS_TESTING']).default('LIKELY'),
        severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).default('MEDIUM'),
        action: z.string().max(1000).default(''),
        priority: z.coerce.number().int().min(1).max(5).default(2),
        estCost: z.coerce.number().min(0).max(10_000_000).nullable().default(null),
        device: z.string().max(120).default(''),
        measurements: z.string().max(500).default(''),
        treatmentStatus: z.string().max(30).default('OPEN'),
        recheckResult: z.string().max(1000).default(''),
        photoIds: z.array(z.string().max(40)).max(20).default([]),
      }),
    )
    .max(100)
    .optional(),
  arrivedAt: z.coerce.date().nullable().optional(),
  startedAt: z.coerce.date().nullable().optional(),
  finishedAt: z.coerce.date().nullable().optional(),
  team: z.array(z.string().trim().max(120)).max(20).optional(),
  devicesUsed: z.array(z.string().trim().max(120)).max(40).optional(),
  /** أجهزة الشركة المستخدمة (من سجل المعدات) */
  equipmentIds: z.array(z.string().max(40)).max(40).optional(),
  gpsLat: z.number().min(-90).max(90).nullable().optional(),
  gpsLng: z.number().min(-180).max(180).nullable().optional(),
  summary: z.string().max(10_000).optional(),
  recommendations: z.string().max(10_000).optional(),
  limitations: z.string().max(5000).optional(),
  inaccessible: z.string().max(5000).optional(),
});

const EDITABLE = ['DRAFT', 'CHANGES_REQUESTED'] as const;

/** الحفظ (تلقائي ومتكرر من التابلت): المسودة فقط، مع منع تضارب النسخ */
inspectionRouter.put(
  '/reports/:id',
  asyncHandler(async (req, res) => {
    need(req, 'reports.fill');
    const input = saveInput.parse(req.body);
    const r = await loadReport(req.params.id);
    await assertVisitAccess(req, r.requestId);
    if (!EDITABLE.includes(r.status as (typeof EDITABLE)[number])) throw conflict('التقرير مرسل للمراجعة أو معتمد — لا يُعدَّل مباشرة', { code: 'LOCKED' });
    if (input.rev !== r.rev) throw conflict('تم تعديل التقرير من جهاز آخر — حدّث الصفحة لرؤية آخر نسخة', { code: 'STALE', rev: r.rev });
    const snap = r.snapshot as unknown as Snapshot;
    const known = new Map(snap.sections.flatMap((s) => s.items.map((i) => [i.id, s.code] as const)));
    const saved = await prisma.$transaction(async (tx) => {
      // تحديث شرطي بالمراجعة: إن سبقه حفظ آخر لا يُكتب فوقه
      const bumped = await tx.inspectionReport.updateMany({ where: { id: r.id, rev: r.rev }, data: { rev: { increment: 1 } } });
      if (!bumped.count) throw conflict('تم تعديل التقرير من جهاز آخر — حدّث الصفحة', { code: 'STALE' });
      for (const x of input.results ?? []) {
        if (!known.has(x.itemId)) continue;
        await tx.reportResult.update({ where: { reportId_itemId: { reportId: r.id, itemId: x.itemId } }, data: { score: x.score, note: x.note, location: x.location, reason: x.reason, device: x.device, photoIds: x.photoIds } });
      }
      if (input.measurements) {
        await tx.reportMeasurement.deleteMany({ where: { reportId: r.id } });
        if (input.measurements.length) await tx.reportMeasurement.createMany({ data: input.measurements.map((m, i) => ({ ...m, reportId: r.id, sortOrder: i })) });
      }
      if (input.issues) {
        await tx.reportIssue.deleteMany({ where: { reportId: r.id } });
        if (input.issues.length) {
          await tx.reportIssue.createMany({
            data: input.issues.map((x, i) => ({ ...x, no: i + 1, reportId: r.id, estCost: x.estCost === null ? null : new Prisma.Decimal(x.estCost) })),
          });
        }
      }
      const results = await tx.reportResult.findMany({ where: { reportId: r.id }, select: { itemId: true, score: true } });
      const auto = computeScore(snap, results);
      const { rev: _rev, results: _r, measurements: _m, issues: _i, ...fields } = input;
      return tx.inspectionReport.update({
        where: { id: r.id },
        data: {
          ...fields,
          score: auto.score === null ? null : new Prisma.Decimal(auto.score),
          completion: new Prisma.Decimal(auto.completion),
          hasCritical: auto.hasCritical,
          grade: auto.grade,
          sectionScores: auto.sections as unknown as Prisma.InputJsonValue,
        },
      });
    });
    ok(res, { rev: saved.rev, score: saved.score === null ? null : Number(saved.score), completion: Number(saved.completion), grade: saved.grade, hasCritical: saved.hasCritical, savedAt: saved.updatedAt });
  }),
);

/** صور البنود والمشكلات */
inspectionRouter.post(
  '/reports/:id/photos',
  uploadGuard(40),
  memoryUpload(8, 8).array('photos', 8),
  asyncHandler(async (req, res) => {
    need(req, 'reports.fill');
    const r = await loadReport(req.params.id);
    await assertVisitAccess(req, r.requestId);
    if (!EDITABLE.includes(r.status as (typeof EDITABLE)[number])) throw conflict('التقرير مقفل للتعديل');
    const stored = await validateAndStore(req.files as Express.Multer.File[] | undefined, POLICIES.photos, 'reports/photos');
    if (!stored.length) throw badRequest('أرفق صورة واحدة على الأقل');
    const caption = String(req.body?.caption ?? '').slice(0, 300);
    const rows = await prisma.$transaction(stored.map((f) => prisma.reportPhoto.create({ data: { reportId: r.id, url: f.url, publicId: f.publicId, caption } })));
    ok(res, rows, 201);
  }),
);

function validateForSubmit(r: InspectionReport & { results: { itemName: string; score: string | null; reason: string }[] }) {
  const missing = r.results.filter((x) => !x.score);
  if (missing.length) throw badRequest(`لم تُقيَّم كل البنود (${missing.length} بند) — اختر درجة أو N/A أو NI لكل بند`, { code: 'INCOMPLETE', items: missing.map((m) => m.itemName) });
  const noReason = r.results.filter((x) => (x.score === 'NA' || x.score === 'NI') && x.reason.trim().length < 3);
  if (noReason.length) throw badRequest(`اكتب سبب عدم الانطباق أو عدم الفحص في: ${noReason.map((x) => x.itemName).slice(0, 3).join('، ')}`, { code: 'REASON_REQUIRED' });
}

/** إرسال للمراجعة */
inspectionRouter.post(
  '/reports/:id/submit',
  asyncHandler(async (req, res) => {
    need(req, 'reports.fill');
    const r = await loadReport(req.params.id);
    await assertVisitAccess(req, r.requestId);
    if (!EDITABLE.includes(r.status as (typeof EDITABLE)[number])) throw conflict('التقرير ليس مسودة');
    validateForSubmit(r);
    await prisma.$transaction(async (tx) => {
      await tx.inspectionReport.update({ where: { id: r.id }, data: { status: 'IN_REVIEW', submittedAt: new Date(), submittedById: req.auth!.sub, rev: { increment: 1 } } });
      const sr = await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.requestId } });
      await advanceStatus(tx, sr, 'REPORT_IN_REVIEW', { id: req.auth!.sub, name: req.auth!.name });
    });
    const reviewers = await prisma.user.findMany({ where: { active: true, deletedAt: null, OR: [{ role: 'ADMIN' }, { permissions: { has: 'reports.review' } }, { permissions: { has: 'reports.approve' } }] }, select: { id: true } });
    await notify(prisma, reviewers.filter((u) => u.id !== req.auth!.sub).map((u) => ({ type: 'USER' as const, userId: u.id })), {
      title: `تقرير بانتظار المراجعة — ${r.number}`,
      body: `زيارة #${r.request.number} — ${r.request.name}`,
      link: `/admin/inspection/${r.id}`,
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'submit', entity: 'inspection_report', entityId: r.id });
    ok(res, { status: 'IN_REVIEW' });
  }),
);

/** مراجعة المشرف: اعتماد فني أو إعادة للتعديل */
inspectionRouter.post(
  '/reports/:id/review',
  asyncHandler(async (req, res) => {
    need(req, 'reports.review', 'reports.approve');
    const { decision, note } = z.object({ decision: z.enum(['approve', 'changes']), note: z.string().trim().max(2000).default('') }).parse(req.body);
    const r = await loadReport(req.params.id);
    if (r.status !== 'IN_REVIEW') throw conflict('التقرير ليس بانتظار المراجعة');
    if ((await independentReview()) && r.preparedById === req.auth!.sub) throw forbidden('سياسة الشركة: لا يراجع الفني تقريره بنفسه');
    if (decision === 'changes' && note.length < 3) throw badRequest('اكتب ما يجب تعديله', { field: 'note' });
    await prisma.inspectionReport.update({
      where: { id: r.id },
      data: { status: decision === 'approve' ? 'TECH_APPROVED' : 'CHANGES_REQUESTED', reviewedById: req.auth!.sub, reviewedAt: new Date(), reviewNote: note || null, rev: { increment: 1 } },
    });
    if (r.preparedById) {
      await notify(prisma, [{ type: 'USER', userId: r.preparedById }], {
        title: decision === 'approve' ? `اعتُمد تقريرك فنيًا — ${r.number}` : `أُعيد تقريرك للتعديل — ${r.number}`,
        body: note || `زيارة #${r.request.number}`,
        link: `/admin/inspection/${r.id}`,
      });
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: decision === 'approve' ? 'tech_approve' : 'request_changes', entity: 'inspection_report', entityId: r.id, reason: note || null });
    ok(res, { status: decision === 'approve' ? 'TECH_APPROVED' : 'CHANGES_REQUESTED' });
  }),
);

/** الاعتماد النهائي: يظهر للعميل، وتُصدَر بيانات التحقق. البنود الأساسية غير المفحوصة تحتاج استثناءً موثقًا (البند 22/22) */
inspectionRouter.post(
  '/reports/:id/approve',
  asyncHandler(async (req, res) => {
    need(req, 'reports.approve');
    const { exceptionNote } = z.object({ exceptionNote: z.string().trim().max(1000).optional() }).parse(req.body);
    const r = await loadReport(req.params.id);
    // الإدارة تعتمد مباشرة من «بانتظار المراجعة»، أو بعد الاعتماد الفني للمشرف
    if (r.status !== 'TECH_APPROVED' && r.status !== 'IN_REVIEW') throw conflict('التقرير ليس بانتظار الاعتماد — يجب أن يرسله الفني للمراجعة أولًا');
    const direct = r.status === 'IN_REVIEW';
    if ((await independentReview()) && r.preparedById === req.auth!.sub) throw forbidden('سياسة الشركة: لا يعتمد الفني تقريره النهائي بنفسه');
    const snap = r.snapshot as unknown as Snapshot;
    const auto = computeScore(snap, r.results);
    const essentialNi = auto.notInspected.filter((x) => x.essential);
    if (essentialNi.length && (exceptionNote ?? '').length < 5) {
      throw badRequest(`بنود أساسية لم تُفحص: ${essentialNi.map((x) => x.name).join('، ')} — اكتب الاستثناء وسببه للاعتماد`, { code: 'ESSENTIAL_NI', field: 'exceptionNote' });
    }
    const token = randomBytes(18).toString('base64url');
    await prisma.$transaction(async (tx) => {
      if (r.previousId) await tx.inspectionReport.update({ where: { id: r.previousId }, data: { status: 'SUPERSEDED' } });
      const done = await tx.inspectionReport.updateMany({
        where: { id: r.id, status: r.status },
        data: { status: 'APPROVED', approvedById: req.auth!.sub, approvedAt: new Date(), ...(direct ? { reviewedById: req.auth!.sub, reviewedAt: new Date() } : {}), verifyToken: token, exceptionNote: essentialNi.length ? exceptionNote : null, rev: { increment: 1 } },
      });
      if (!done.count) throw conflict('تغيرت حالة التقرير — حدّث الصفحة');
      const sr = await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.requestId } });
      await advanceStatus(tx, sr, 'REPORT_SENT', { id: req.auth!.sub, name: req.auth!.name }, `اعتماد التقرير ${r.number} (إصدار ${r.version})`);
      await logEvent(tx, r.requestId, { kind: 'report', note: `اعتُمد التقرير الفني ${r.number} — الإصدار ${r.version}`, actorId: req.auth!.sub, actorName: req.auth!.name });
    });
    await notify(prisma, [{ type: 'CUSTOMER', customerId: r.request.customerId, phone: r.request.phone }], {
      title: 'تقريرك الفني جاهز',
      body: `اعتُمد التقرير الفني لزيارة #${r.request.number}. يمكنك الاطلاع عليه من حسابك.`,
      link: `/account/services/${r.requestId}`,
      whatsapp: true,
    });
    if (r.preparedById && r.preparedById !== req.auth!.sub) {
      await notify(prisma, [{ type: 'USER', userId: r.preparedById }], { title: `اعتُمد تقريرك — ${r.number}`, body: `زيارة #${r.request.number} — ${r.request.name}`, link: `/admin/inspection/${r.id}` });
    }
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'approve', entity: 'inspection_report', entityId: r.id, reason: exceptionNote ?? null, after: { version: r.version, score: auto.score, grade: auto.grade } });
    ok(res, { status: 'APPROVED', verifyToken: token });
  }),
);

/** إصدار جديد بعد الاعتماد: تبقى النسخة المعتمدة محفوظة ويُسجَّل سبب التعديل (البند 22/3) */
inspectionRouter.post(
  '/reports/:id/revise',
  asyncHandler(async (req, res) => {
    need(req, 'reports.fill', 'reports.review', 'reports.approve');
    const { reason } = z.object({ reason: z.string().trim().min(5, 'اكتب سبب التعديل').max(500) }).parse(req.body);
    const r = await loadReport(req.params.id);
    if (r.status !== 'APPROVED') throw conflict('الإصدار الجديد يُنشأ من التقرير المعتمد فقط');
    const pending = await prisma.inspectionReport.findFirst({ where: { number: r.number, version: { gt: r.version } } });
    if (pending) throw conflict('يوجد إصدار أحدث قيد الإعداد', { reportId: pending.id });
    const copy = await prisma.$transaction(async (tx) => {
      const c = await tx.inspectionReport.create({
        data: {
          number: r.number,
          version: r.version + 1,
          requestId: r.requestId,
          templateId: r.templateId,
          snapshot: r.snapshot as Prisma.InputJsonValue,
          arrivedAt: r.arrivedAt, startedAt: r.startedAt, finishedAt: r.finishedAt, team: r.team as Prisma.InputJsonValue, devicesUsed: r.devicesUsed as Prisma.InputJsonValue,
          gpsLat: r.gpsLat, gpsLng: r.gpsLng, summary: r.summary, recommendations: r.recommendations, limitations: r.limitations, inaccessible: r.inaccessible,
          score: r.score, completion: r.completion, hasCritical: r.hasCritical, grade: r.grade, sectionScores: r.sectionScores as Prisma.InputJsonValue,
          preparedById: req.auth!.sub,
          changeReason: reason,
          previousId: r.id,
          measurements: { create: r.measurements.map(({ id: _i, reportId: _r, ...x }) => x) },
        },
      });
      // الصور تُنسخ مع الحفاظ على ربطها بالبنود والمشكلات
      const idMap = new Map<string, string>();
      for (const p of r.photos) {
        const np = await tx.reportPhoto.create({ data: { reportId: c.id, url: p.url, publicId: p.publicId, caption: p.caption } });
        idMap.set(p.id, np.id);
      }
      const remap = (ids: unknown) => ((ids as string[]) ?? []).map((x) => idMap.get(x)).filter((x): x is string => Boolean(x));
      await tx.reportResult.createMany({ data: r.results.map(({ id: _i, reportId: _r, ...x }) => ({ ...x, reportId: c.id, photoIds: remap(x.photoIds) })) });
      if (r.issues.length) await tx.reportIssue.createMany({ data: r.issues.map(({ id: _i, reportId: _r, ...x }) => ({ ...x, reportId: c.id, photoIds: remap(x.photoIds) })) });
      return c;
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'revise', entity: 'inspection_report', entityId: copy.id, reason, before: { version: r.version }, after: { version: copy.version } });
    ok(res, { id: copy.id, version: copy.version }, 201);
  }),
);
