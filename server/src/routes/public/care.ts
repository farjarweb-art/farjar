import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, badRequest, ok } from '../../lib/http';
import { normalizePhone } from '../../lib/phone';
import { prisma } from '../../lib/prisma';
import { formLimiter } from '../../middleware/rateLimit';
import { captureLead } from '../../services/crm.service';
import { notifyAdmin } from '../../services/whatsapp.service';

/** باقات FARJAR CARE المعروضة في الموقع، وطلب الاشتراك (يُسجل عميلًا محتملًا ويتواصل الفريق) */
export const publicCareRouter = Router();

publicCareRouter.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    const rows = await prisma.carePlan.findMany({ where: { active: true, showOnHome: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
    ok(res, rows.map((p) => ({ id: p.id, name: p.name, description: p.description, visitsPerYear: p.visitsPerYear, included: p.included, excluded: p.excluded, limits: p.limits, price: Number(p.price), durationMonths: p.durationMonths, renewalTerms: p.renewalTerms, cancellationTerms: p.cancellationTerms, priority: p.priority, eligibleTypes: p.eligibleTypes })));
  }),
);

publicCareRouter.post(
  '/interest',
  formLimiter,
  asyncHandler(async (req, res) => {
    const input = z.object({
      planId: z.string().min(1),
      name: z.string().trim().min(2, 'اكتب الاسم').max(120),
      phone: z.string().trim().min(7, 'اكتب الهاتف').max(30),
      area: z.string().trim().max(100).default(''),
      propertyType: z.string().trim().max(60).default(''),
      utm: z.record(z.string().max(40), z.string().max(200)).optional(),
    }).parse(req.body);
    const phone = normalizePhone(input.phone);
    if (!phone) throw badRequest('رقم الهاتف غير صحيح', { phone: 'رقم الهاتف غير صحيح' });
    const plan = await prisma.carePlan.findFirst({ where: { id: input.planId, active: true } });
    if (!plan) throw badRequest('الباقة غير متاحة');
    const customerId = req.auth?.role === 'CUSTOMER' ? req.auth.sub : (await prisma.customer.findUnique({ where: { phone }, select: { id: true } }))?.id ?? null;
    await captureLead(prisma, { name: input.name, phone, customerId, utm: input.utm ?? null, serviceInterest: `FARJAR CARE — ${plan.name}`, area: input.area, stage: 'INTERESTED', expectedValue: Number(plan.price), note: `طلب اشتراك في باقة ${plan.name}${input.propertyType ? ` (${input.propertyType})` : ''}` });
    await notifyAdmin(`طلب اشتراك FARJAR CARE\nالباقة: ${plan.name}\nالاسم: ${input.name}\nالهاتف: ${phone}${input.area ? `\nالمنطقة: ${input.area}` : ''}`, { entityType: 'care_interest' });
    ok(res, { received: true }, 201);
  }),
);
