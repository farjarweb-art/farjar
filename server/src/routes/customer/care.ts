import { Router } from 'express';
import { asyncHandler, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireCustomer } from '../../middleware/auth';
import { CARE_STATUS_AR } from '../admin/care';

/** اشتراكات FARJAR CARE للعميل: الباقة وشروطها كما وقت التعاقد، والزيارات المنفذة والمتبقية */
export const customerCareRouter = Router();
customerCareRouter.use(requireCustomer);

customerCareRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await prisma.careContract.findMany({ where: { customerId: req.auth!.sub, status: { not: 'DRAFT' } }, include: { visits: { orderBy: { dueDate: 'asc' } } }, orderBy: { startDate: 'desc' } });
    const props = await prisma.property.findMany({ where: { id: { in: rows.flatMap((r) => r.propertyIds) } }, select: { id: true, title: true, code: true } });
    ok(res, rows.map((c) => {
      const active = c.visits.filter((v) => v.status !== 'CANCELLED');
      return {
        id: c.id, number: c.number, status: c.status, statusLabel: CARE_STATUS_AR[c.status], startDate: c.startDate, endDate: c.endDate, value: Number(c.value), plan: c.planSnapshot,
        properties: props.filter((p) => c.propertyIds.includes(p.id)),
        visitsDone: active.filter((v) => v.status === 'DONE').length,
        visitsRemaining: active.filter((v) => v.status === 'SCHEDULED' || v.status === 'BOOKED').length,
        visits: active.map((v) => ({ id: v.id, propertyId: v.propertyId, dueDate: v.dueDate, status: v.status, doneAt: v.doneAt })),
      };
    }));
  }),
);
