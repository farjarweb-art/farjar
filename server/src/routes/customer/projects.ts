import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, conflict, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireCustomer } from '../../middleware/auth';
import { PROJECT_STATUS_AR } from '../admin/projects';

/** متابعة العميل لأعمال الصيانة والتنفيذ، والضمانات، وتأكيد الاستلام من حسابه */
export const customerProjectsRouter = Router();
customerProjectsRouter.use(requireCustomer);

customerProjectsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await prisma.project.findMany({
      where: { customerId: req.auth!.sub, status: { not: 'CANCELLED' } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true, code: true, title: true, status: true, progress: true, startDate: true, dueDate: true, actualEndDate: true, propertyId: true,
        photos: { where: { stage: { in: ['BEFORE', 'AFTER'] } }, select: { id: true, url: true, stage: true } },
        warranties: { select: { id: true, workType: true, startDate: true, endDate: true, terms: true, exclusions: true, status: true } },
        handover: { select: { accepted: true, createdAt: true, method: true } },
      },
    });
    ok(res, rows.map((p) => ({ ...p, statusLabel: PROJECT_STATUS_AR[p.status], canAccept: p.status === 'AWAITING_HANDOVER' && !p.handover })));
  }),
);

/** تأكيد استلام الأعمال إلكترونيًا (يُسجَّل الحساب والوقت وعنوان IP) */
customerProjectsRouter.post(
  '/:id/accept',
  asyncHandler(async (req, res) => {
    const { note } = z.object({ note: z.string().trim().max(1000).default('') }).parse(req.body ?? {});
    const p = await prisma.project.findFirst({ where: { id: req.params.id, customerId: req.auth!.sub }, include: { handover: true } });
    if (!p) throw notFound('المشروع غير موجود');
    if (p.handover) throw conflict('تم تأكيد الاستلام مسبقًا');
    if (p.status !== 'AWAITING_HANDOVER') throw conflict('الأعمال ليست جاهزة للاستلام بعد');
    const me = await prisma.customer.findUniqueOrThrow({ where: { id: req.auth!.sub }, select: { name: true } });
    await prisma.handover.create({ data: { projectId: p.id, accepted: true, method: 'online', signedName: me.name, note, customerId: req.auth!.sub, ip: clientIp(req) } });
    await audit({ actorType: 'customer', actorId: req.auth!.sub, action: 'handover_accept', entity: 'project', entityId: p.id });
    ok(res, { accepted: true });
  }),
);
