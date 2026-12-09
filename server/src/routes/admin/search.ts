import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, ok } from '../../lib/http';
import type { Permission } from '../../lib/permissions';
import { normalizePhone } from '../../lib/phone';
import { prisma } from '../../lib/prisma';

/**
 * البحث الموحد (البند 21/4): العميل، الهاتف، العقار، رقم الزيارة، المرجع، الموظف…
 * كل مجموعة نتائج لا تظهر إلا لمن يملك صلاحيتها — لا تظهر نتائج لا يحق للمستخدم مشاهدتها.
 */
export const searchRouter = Router();

type Hit = { kind: string; id: string; title: string; sub: string; to: string };

searchRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { q } = z.object({ q: z.string().trim().min(2).max(100) }).parse(req.query);
    const perms = req.auth!.perms;
    const can = (...p: Permission[]) => p.some((x) => perms.includes(x));
    const phone = normalizePhone(q);
    const num = /^#?\d{1,9}$/.test(q) ? Number(q.replace('#', '')) : null;
    const ci = { contains: q, mode: 'insensitive' as const };
    const hits: Hit[] = [];
    const jobs: Promise<void>[] = [];

    if (can('customers.view')) {
      jobs.push(
        prisma.customer
          .findMany({ where: { deletedAt: null, OR: [{ name: ci }, { email: ci }, ...(phone ? [{ phone }] : [{ phone: { contains: q } }])] }, take: 8, select: { id: true, name: true, phone: true } })
          .then((r) => void hits.push(...r.map((c) => ({ kind: 'customer', id: c.id, title: c.name, sub: c.phone, to: `/admin/customers/${c.id}` })))),
      );
    }
    if (can('properties.view', 'properties.manage')) {
      jobs.push(
        prisma.property
          .findMany({ where: { OR: [{ code: ci }, { title: ci }, { address: ci }] }, take: 8, select: { id: true, code: true, title: true, area: true } })
          .then((r) => void hits.push(...r.map((p) => ({ kind: 'property', id: p.id, title: `${p.code} — ${p.title}`, sub: p.area, to: `/admin/properties/${p.id}` })))),
      );
    }
    if (can('services.requests')) {
      jobs.push(
        prisma.serviceRequest
          .findMany({
            where: { deletedAt: null, OR: [{ ref: ci }, { name: ci }, ...(num ? [{ number: num }] : []), ...(phone ? [{ phone }] : [])] },
            take: 8,
            orderBy: { createdAt: 'desc' },
            select: { id: true, number: true, ref: true, name: true },
          })
          .then((r) => void hits.push(...r.map((s) => ({ kind: 'visit', id: s.id, title: `زيارة #${s.number} — ${s.name}`, sub: s.ref, to: `/admin/service-requests/${s.id}` })))),
      );
    }
    if (can('reports.review', 'reports.approve', 'services.requests', 'visits.all')) {
      jobs.push(
        prisma.inspectionReport
          .findMany({ where: { number: ci, status: { not: 'SUPERSEDED' } }, take: 5, select: { id: true, number: true, version: true, request: { select: { name: true } } } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'report', id: x.id, title: `${x.number} (إصدار ${x.version})`, sub: x.request.name, to: `/admin/inspection/${x.id}` })))),
      );
    }
    if (can('projects.view', 'projects.manage')) {
      jobs.push(
        prisma.project
          .findMany({ where: { OR: [{ code: ci }, { title: ci }] }, take: 5, select: { id: true, code: true, title: true } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'project', id: x.id, title: `${x.code} — ${x.title}`, sub: '', to: `/admin/projects/${x.id}` })))),
      );
    }
    if (can('equipment.manage')) {
      jobs.push(
        prisma.equipment
          .findMany({ where: { OR: [{ code: ci }, { name: ci }, { serial: ci }] }, take: 5, select: { id: true, code: true, name: true } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'equipment', id: x.id, title: `${x.code} — ${x.name}`, sub: '', to: `/admin/equipment/${x.id}` })))),
      );
    }
    if (can('quotes.manage', 'quotes.approve', 'services.requests')) {
      jobs.push(
        prisma.serviceQuote
          .findMany({ where: { ...(num ? { number: num } : { title: ci }), status: { not: 'REVISED' } }, take: 5, select: { id: true, number: true, version: true, title: true, requestId: true } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'quote', id: x.id, title: `عرض سعر #${x.number}${x.version > 1 ? ` (نسخة ${x.version})` : ''}`, sub: x.title, to: `/admin/service-requests/${x.requestId}` })))),
      );
    }
    if (can('users.manage', 'hr.view')) {
      jobs.push(
        prisma.user
          .findMany({ where: { deletedAt: null, OR: [{ name: ci }, { email: ci }, { username: ci }] }, take: 5, select: { id: true, name: true, jobRole: true } })
          .then((r) => void hits.push(...r.map((u) => ({ kind: 'employee', id: u.id, title: u.name, sub: u.jobRole ?? '', to: `/admin/users?q=${encodeURIComponent(u.name)}` })))),
      );
    }
    if (can('crm.manage')) {
      jobs.push(
        prisma.lead
          .findMany({ where: { OR: [{ code: ci }, { name: ci }, { phone: { contains: q.replace(/\D/g, '').slice(-9) || q } }] }, take: 5, select: { id: true, code: true, name: true, phone: true } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'lead', id: x.id, title: `${x.name} (عميل محتمل)`, sub: `${x.code} · ${x.phone}`, to: `/admin/crm/leads/${x.id}` })))),
      );
    }
    if (can('care.manage')) {
      jobs.push(
        prisma.careContract
          .findMany({ where: { OR: [{ number: ci }, { customer: { name: ci } }] }, take: 5, select: { id: true, number: true, customer: { select: { name: true } } } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'care', id: x.id, title: `${x.number} — ${x.customer.name}`, sub: 'FARJAR CARE', to: `/admin/care/contracts/${x.id}` })))),
      );
    }
    if (can('finance.view', 'finance.create', 'finance.approve')) {
      jobs.push(
        prisma.invoice
          .findMany({ where: { number: ci }, take: 5, select: { id: true, number: true, customer: { select: { name: true } } } })
          .then((r) => void hits.push(...r.map((x) => ({ kind: 'invoice', id: x.id, title: `فاتورة ${x.number}`, sub: x.customer.name, to: `/admin/accounting/invoices/${x.id}` })))),
      );
    }
    await Promise.all(jobs);
    ok(res, hits);
  }),
);
