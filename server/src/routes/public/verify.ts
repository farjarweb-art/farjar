import { Router } from 'express';
import { asyncHandler, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';

/**
 * التحقق العام من تقرير فني برمز QR المطبوع عليه: يؤكد صحة التقرير وإصداره فقط،
 * دون أي بيانات شخصية (لا اسم عميل ولا هاتف ولا عنوان).
 */
export const verifyRouter = Router();

verifyRouter.get(
  '/:token',
  asyncHandler(async (req, res) => {
    const r = await prisma.inspectionReport.findUnique({
      where: { verifyToken: req.params.token },
      select: { number: true, version: true, status: true, approvedAt: true, score: true, grade: true, hasCritical: true, approvedById: true, template: { select: { name: true } }, request: { select: { property: { select: { code: true } } } } },
    });
    if (!r) throw notFound('رمز التحقق غير صحيح');
    const latest = await prisma.inspectionReport.findFirst({ where: { number: r.number, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { version: true } });
    const approver = r.approvedById ? await prisma.user.findUnique({ where: { id: r.approvedById }, select: { name: true } }) : null;
    ok(res, {
      valid: r.status === 'APPROVED',
      superseded: r.status === 'SUPERSEDED',
      latestVersion: latest?.version ?? null,
      number: r.number,
      version: r.version,
      type: r.template.name,
      propertyCode: r.request.property?.code ?? null,
      approvedAt: r.approvedAt,
      approvedBy: approver?.name ?? null,
      score: r.score === null ? null : Number(r.score),
      grade: r.grade,
      hasCritical: r.hasCritical,
    });
  }),
);
