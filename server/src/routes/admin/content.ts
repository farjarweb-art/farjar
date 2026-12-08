import { Router } from 'express';
import { z } from 'zod';
import { audit, changes } from '../../lib/audit';
import { asyncHandler, conflict, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';

/** إدارة المحتوى (البند 2/3): نصوص الموقع وأقسامه دون الرجوع للمبرمج */
export const contentRouter = Router();

const KINDS = ['FAQ', 'ARTICLE', 'PAGE', 'ANNOUNCEMENT', 'SERVICE_BLOCK', 'REPORT_SAMPLE'] as const;
const t = (n: number) => z.string().trim().max(n);

const input = z.object({
  kind: z.enum(KINDS),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,80}$/, 'المعرّف: أحرف إنجليزية صغيرة وأرقام وشرطات'),
  title: t(200).min(2, 'اكتب العنوان'),
  titleEn: t(200).default(''),
  summary: t(600).default(''),
  summaryEn: t(600).default(''),
  body: t(20000).default(''),
  bodyEn: t(20000).default(''),
  imageUrl: t(500).nullable().optional(),
  link: t(500).nullable().optional(),
  active: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(0),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
});

contentRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { kind } = z.object({ kind: z.enum(KINDS).optional() }).parse(req.query);
    ok(res, await prisma.contentItem.findMany({ where: kind ? { kind } : {}, orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }] }));
  }),
);

contentRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = input.parse(req.body);
    if (await prisma.contentItem.findUnique({ where: { slug: data.slug } })) throw conflict('المعرّف مستخدم', { field: 'slug' });
    const item = await prisma.contentItem.create({ data });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'create', entity: 'content', entityId: item.id, after: { kind: item.kind, title: item.title } });
    ok(res, item, 201);
  }),
);

contentRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const data = input.partial().parse(req.body);
    const before = await prisma.contentItem.findUnique({ where: { id: req.params.id } });
    if (!before) throw notFound();
    if (data.slug && data.slug !== before.slug && (await prisma.contentItem.findUnique({ where: { slug: data.slug } }))) throw conflict('المعرّف مستخدم', { field: 'slug' });
    const item = await prisma.contentItem.update({ where: { id: before.id }, data });
    const d = changes(before as unknown as Record<string, unknown>, data as Record<string, unknown>);
    if (d.changed) await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'update', entity: 'content', entityId: item.id, before: d.before, after: d.after });
    ok(res, item);
  }),
);

/** المحتوى ليس سجلًا تشغيليًا أو ماليًا: الحذف مسموح لمن يملك الصلاحية ويُسجَّل */
contentRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const item = await prisma.contentItem.findUnique({ where: { id: req.params.id } });
    if (!item) throw notFound();
    await prisma.contentItem.delete({ where: { id: item.id } });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'delete', entity: 'content', entityId: item.id, before: { kind: item.kind, title: item.title, slug: item.slug } });
    ok(res, { deleted: true });
  }),
);
