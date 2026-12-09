import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, forbidden, notFound, ok } from '../../lib/http';
import type { Permission } from '../../lib/permissions';
import { prisma } from '../../lib/prisma';
import { projectCosts } from '../../services/projectCosts';
import { LOST_AR, SOURCE_AR } from '../../services/crm.service';
import { EXPENSE_AR } from './accounting';
import { toCsv } from './shared';

/**
 * التحليل ولوحات الإدارة (البنود 16 و17 و24):
 * - كل مؤشر محسوب من بيانات النظام مع معادلته ومصدره وفترته — لا أرقام يدوية.
 * - كل رقم يحمل رابطًا للسجلات التي كونته (حسب الصلاحية).
 * - تحليل 80/20 يميز بين الإيراد والتكلفة والربح والوقت.
 */
export const analyticsRouter = Router();

const n = (x: Prisma.Decimal | number | null | undefined) => Number(x ?? 0);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const pct = (a: number, b: number) => (b > 0 ? r1((a / b) * 100) : null);
const DAY = 86400000;

type Unit = 'count' | 'money' | 'percent' | 'days' | 'hours' | 'score';
type Kpi = { key: string; label: string; value: number | null; unit: Unit; formula: string; source: string; link?: string; sub?: string };
const kpi = (key: string, label: string, value: number | null, unit: Unit, formula: string, source: string, link?: string, sub?: string): Kpi => ({ key, label, value, unit, formula, source, link, sub });

const BOARDS: Record<string, { label: string; perms: Permission[] }> = {
  executive: { label: 'الإدارة العليا', perms: ['analytics.view'] },
  operations: { label: 'العمليات', perms: ['services.requests', 'visits.assign', 'analytics.view'] },
  inspection: { label: 'الفحص الفني', perms: ['reports.review', 'reports.approve', 'visits.all', 'analytics.view'] },
  execution: { label: 'التنفيذ والمشاريع', perms: ['projects.view', 'projects.manage', 'analytics.view'] },
  finance: { label: 'المالية', perms: ['finance.view', 'finance.approve', 'analytics.view'] },
  marketing: { label: 'التسويق والمبيعات', perms: ['crm.manage', 'analytics.view'] },
  hr: { label: 'الموارد البشرية', perms: ['hr.view', 'hr.manage', 'analytics.view'] },
  service: { label: 'خدمة العملاء', perms: ['customers.view', 'analytics.view'] },
  maintenance: { label: 'الصيانة الدورية FARJAR CARE', perms: ['care.manage', 'analytics.view'] },
};
const canBoard = (req: Request, b: string) => BOARDS[b]?.perms.some((p) => req.auth!.perms.includes(p));

const filterInput = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  area: z.string().trim().max(100).optional(),
  service: z.string().trim().max(100).optional(),
  source: z.string().trim().max(40).optional(),
  employeeId: z.string().trim().max(40).optional(),
  projectStatus: z.string().trim().max(40).optional(),
});
type Filters = z.infer<typeof filterInput> & { from: Date; to: Date };

function filters(req: Request): Filters {
  const f = filterInput.parse(req.query);
  const now = new Date();
  const to = f.to ? new Date(f.to.getTime() + (f.to.getUTCHours() === 0 ? DAY - 1 : 0)) : now;
  const from = f.from ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { ...f, from, to };
}
const qs = (f: Filters, extra: Record<string, string> = {}) => `?${new URLSearchParams({ from: f.from.toISOString().slice(0, 10), to: f.to.toISOString().slice(0, 10), ...extra }).toString()}`;

/** طلبات الزيارة ضمن الفترة مع مرشحات المنطقة والخدمة والمصدر والموظف */
async function visitsIn(f: Filters) {
  const tech = f.employeeId ? await prisma.technician.findFirst({ where: { userId: f.employeeId }, select: { id: true } }) : null;
  const rows = await prisma.serviceRequest.findMany({
    where: {
      deletedAt: null,
      createdAt: { gte: f.from, lte: f.to },
      ...(f.area ? { area: { contains: f.area, mode: 'insensitive' } } : {}),
      ...(f.source ? { OR: [{ source: { contains: f.source.toLowerCase(), mode: 'insensitive' } }, { utm: { path: ['utm_source'], string_contains: f.source.toLowerCase() } }] } : {}),
      ...(f.employeeId ? { technicianId: tech?.id ?? '__none__' } : {}),
    },
    select: { id: true, number: true, status: true, total: true, services: true, area: true, propertyId: true, createdAt: true, customerId: true },
  });
  return f.service ? rows.filter((r) => (r.services as { name: string }[]).some((s) => s.name.includes(f.service!))) : rows;
}

async function revenueIn(f: Filters) {
  const [inv, credits, refunds, expenses, collected] = await Promise.all([
    prisma.invoice.aggregate({ where: { status: { in: ['ISSUED', 'PARTIAL', 'PAID'] }, issueDate: { gte: f.from, lte: f.to } }, _sum: { total: true } }),
    prisma.creditNote.aggregate({ where: { status: 'APPROVED', approvedAt: { gte: f.from, lte: f.to } }, _sum: { amount: true } }),
    prisma.voucher.aggregate({ where: { status: 'APPROVED', category: 'REFUND', date: { gte: f.from, lte: f.to } }, _sum: { amount: true } }),
    prisma.voucher.aggregate({ where: { status: 'APPROVED', category: { not: 'REFUND' }, date: { gte: f.from, lte: f.to } }, _sum: { amount: true } }),
    prisma.receipt.aggregate({ where: { status: 'APPROVED', receivedAt: { gte: f.from, lte: f.to } }, _sum: { amount: true } }),
  ]);
  const revenue = r3(n(inv._sum.total) - n(credits._sum.amount) - n(refunds._sum.amount));
  const exp = r3(n(expenses._sum.amount));
  return { revenue, expenses: exp, profit: r3(revenue - exp), collected: r3(n(collected._sum.amount)) };
}

// ───────────── اللوحات ─────────────

analyticsRouter.get('/boards', asyncHandler(async (req, res) => ok(res, Object.entries(BOARDS).filter(([k]) => canBoard(req, k)).map(([key, b]) => ({ key, label: b.label })))));

/** خيارات المرشحات من بيانات النظام */
analyticsRouter.get(
  '/filters',
  asyncHandler(async (_req, res) => {
    const [areas, services, employees] = await Promise.all([
      prisma.serviceRequest.groupBy({ by: ['area'], where: { deletedAt: null }, _count: true, orderBy: { _count: { area: 'desc' } }, take: 40 }),
      prisma.siteService.findMany({ where: { active: true }, select: { name: true }, orderBy: { name: 'asc' } }),
      prisma.user.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    ok(res, { areas: areas.map((a) => a.area).filter(Boolean), services: services.map((s) => s.name), employees, sources: SOURCE_AR });
  }),
);

analyticsRouter.get(
  '/board/:key',
  asyncHandler(async (req, res) => {
    const key = req.params.key;
    if (!BOARDS[key]) throw notFound('اللوحة غير موجودة');
    if (!canBoard(req, key)) throw forbidden('لا تملك صلاحية هذه اللوحة');
    const f = filters(req);
    const period = `${f.from.toISOString().slice(0, 10)} → ${f.to.toISOString().slice(0, 10)}`;
    const sections = await BUILDERS[key](f, req);
    ok(res, { key, label: BOARDS[key].label, period, from: f.from, to: f.to, sections });
  }),
);

type Section = { title: string; kpis: Kpi[] };
const BUILDERS: Record<string, (f: Filters, req: Request) => Promise<Section[]>> = {
  async executive(f) {
    const now = new Date();
    const visits = await visitsIn(f);
    const [customers, newCustomers, properties, approvedReports, quotes, openProjects, closedProjects, activeCare, expiringCare, expiringCorp, employees, overdueTasks, fin] = await Promise.all([
      prisma.customer.count({ where: { deletedAt: null } }),
      prisma.customer.count({ where: { deletedAt: null, createdAt: { gte: f.from, lte: f.to } } }),
      prisma.property.count({ where: { status: 'ACTIVE', ...(f.area ? { area: { contains: f.area, mode: 'insensitive' } } : {}) } }),
      prisma.inspectionReport.count({ where: { status: 'APPROVED', approvedAt: { gte: f.from, lte: f.to } } }),
      prisma.serviceQuote.findMany({ where: { sentAt: { gte: f.from, lte: f.to }, status: { notIn: ['REVISED', 'CANCELLED'] } }, select: { total: true } }),
      prisma.project.count({ where: { status: { notIn: ['CLOSED', 'CANCELLED'] } } }),
      prisma.project.count({ where: { status: 'CLOSED', closedAt: { gte: f.from, lte: f.to } } }),
      prisma.careContract.count({ where: { status: 'ACTIVE' } }),
      prisma.careContract.count({ where: { status: 'ACTIVE', endDate: { lte: new Date(now.getTime() + 30 * DAY) } } }),
      prisma.contract.count({ where: { deletedAt: null, status: 'ACTIVE', endDate: { gte: now, lte: new Date(now.getTime() + 30 * DAY) } } }),
      prisma.employee.count({ where: { status: { in: ['ACTIVE', 'ON_LEAVE'] } } }),
      prisma.projectTask.count({ where: { status: { not: 'DONE' }, dueDate: { lt: now }, project: { status: { notIn: ['CLOSED', 'CANCELLED'] } } } }),
      revenueIn(f),
    ]);
    return [
      {
        title: 'العملاء والعقارات والزيارات',
        kpis: [
          kpi('customers', 'إجمالي العملاء', customers, 'count', 'عدد العملاء غير المحذوفين', 'العملاء', '/admin/customers'),
          kpi('newCustomers', 'العملاء الجدد', newCustomers, 'count', 'عملاء أُنشئت حساباتهم في الفترة', 'العملاء', `/admin/customers${qs(f)}`),
          kpi('properties', 'العقارات المسجلة', properties, 'count', 'ملفات العقارات النشطة', 'العقارات', '/admin/properties'),
          kpi('visits', 'الزيارات', visits.length, 'count', 'طلبات الزيارة المنشأة في الفترة (بعد المرشحات)', 'الحجوزات والزيارات', `/admin/service-requests${qs(f)}`),
          kpi('approvedReports', 'التقارير المعتمدة', approvedReports, 'count', 'تقارير فنية اعتُمدت نهائيًا في الفترة', 'التقارير الفنية', '/admin/inspection'),
        ],
      },
      {
        title: 'المبيعات والتنفيذ',
        kpis: [
          kpi('quotes', 'عروض الأسعار', quotes.length, 'count', 'عروض أُرسلت للعملاء في الفترة (دون النسخ المستبدلة والملغاة)', 'عروض الأسعار', `/admin/service-requests${qs(f)}`),
          kpi('quotesValue', 'قيمة العروض', r3(quotes.reduce((a, q) => a + n(q.total), 0)), 'money', 'مجموع إجمالي العروض المرسلة — ليست إيرادًا', 'عروض الأسعار'),
          kpi('openProjects', 'المشاريع المفتوحة', openProjects, 'count', 'مشاريع غير مغلقة وغير ملغاة', 'المشاريع', '/admin/projects'),
          kpi('closedProjects', 'المشاريع المكتملة', closedProjects, 'count', 'مشاريع أُغلقت في الفترة', 'المشاريع', '/admin/projects?status=CLOSED'),
          kpi('overdueTasks', 'المهام المتأخرة', overdueTasks, 'count', 'مهام مشاريع مفتوحة تجاوزت موعدها ولم تنجز', 'مهام المشاريع', '/admin/projects'),
        ],
      },
      {
        title: 'الاشتراكات والموارد',
        kpis: [
          kpi('activeCare', 'الاشتراكات النشطة', activeCare, 'count', 'عقود FARJAR CARE بحالة نشط', 'FARJAR CARE', '/admin/care'),
          kpi('expiring', 'عقود قاربت على الانتهاء', expiringCare + expiringCorp, 'count', 'اشتراكات وعقود شركات نشطة تنتهي خلال 30 يومًا', 'FARJAR CARE وعقود الشركات', '/admin/care', `${expiringCare} اشتراك · ${expiringCorp} عقد شركة`),
          kpi('employees', 'الموظفون النشطون', employees, 'count', 'ملفات موظفين على رأس العمل أو في إجازة', 'الموارد البشرية', '/admin/hr'),
        ],
      },
      {
        title: 'المالية',
        kpis: [
          kpi('revenue', 'الإيرادات', fin.revenue, 'money', 'فواتير صادرة في الفترة − تسويات معتمدة − استردادات', 'الفواتير', '/admin/accounting/invoices'),
          kpi('collected', 'المبالغ المحصلة', fin.collected, 'money', 'سندات قبض معتمدة (غير معكوسة) في الفترة', 'سندات القبض', '/admin/accounting/receipts'),
          kpi('expenses', 'المصروفات', fin.expenses, 'money', 'سندات صرف معتمدة في الفترة (دون الاستردادات)', 'سندات الصرف', '/admin/accounting/vouchers'),
          kpi('profit', 'الربحية التشغيلية', fin.profit, 'money', 'الإيرادات − المصروفات', 'المالية', '/admin/accounting'),
        ],
      },
    ];
  },

  async operations(f) {
    const visits = await visitsIn(f);
    const now = new Date();
    const by = (s: string[]) => visits.filter((v) => s.includes(v.status)).length;
    const [unassigned, overdueCare] = await Promise.all([
      prisma.serviceRequest.count({ where: { deletedAt: null, technicianId: null, status: { notIn: ['WORK_DONE', 'CANCELLED', 'CLOSED'] } } }),
      prisma.careVisit.count({ where: { status: { in: ['SCHEDULED', 'BOOKED'] }, dueDate: { lt: now }, contract: { status: 'ACTIVE' } } }),
    ]);
    return [{
      title: 'حركة الزيارات',
      kpis: [
        kpi('visits', 'الزيارات في الفترة', visits.length, 'count', 'طلبات الزيارة المنشأة في الفترة', 'الحجوزات', `/admin/service-requests${qs(f)}`),
        kpi('new', 'جديدة بانتظار التواصل', by(['NEW', 'AWAITING_CONTACT']), 'count', 'حالة جديد أو بانتظار التواصل', 'الحجوزات', '/admin/service-requests?status=NEW'),
        kpi('failed', 'زيارات متعذرة/مؤجلة', by(['VISIT_FAILED', 'POSTPONED']), 'count', 'حالة تعذرت الزيارة أو مؤجلة', 'الحجوزات', '/admin/service-requests'),
        kpi('unassigned', 'طلبات بلا فني', unassigned, 'count', 'طلبات مفتوحة غير مسندة لفني', 'الحجوزات', '/admin/service-requests'),
        kpi('overdueCare', 'زيارات دورية متأخرة', overdueCare, 'count', 'زيارات FARJAR CARE تجاوزت موعدها', 'FARJAR CARE', '/admin/care'),
      ],
    }];
  },

  async inspection(f) {
    const visits = await visitsIn(f);
    const ids = visits.map((v) => v.id);
    const [reports, quotedRequests] = await Promise.all([
      prisma.inspectionReport.findMany({ where: { status: 'APPROVED', approvedAt: { gte: f.from, lte: f.to }, ...(f.employeeId ? { preparedById: f.employeeId } : {}) }, select: { id: true, createdAt: true, startedAt: true, completion: true } }),
      prisma.serviceQuote.groupBy({ by: ['requestId'], where: { requestId: { in: ids }, sentAt: { not: null } } }),
    ]);
    const rIds = reports.map((r) => r.id);
    const logs = await prisma.auditLog.findMany({ where: { entity: 'inspection_report', entityId: { in: rIds }, action: { in: ['submit', 'request_changes'] } }, select: { entityId: true, action: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
    const prep = reports.map((r) => {
      const s = logs.find((l) => l.entityId === r.id && l.action === 'submit');
      return s ? (s.createdAt.getTime() - (r.startedAt ?? r.createdAt).getTime()) / 3600000 : null;
    }).filter((x): x is number => x != null && x >= 0);
    const firstPass = reports.filter((r) => !logs.some((l) => l.entityId === r.id && l.action === 'request_changes')).length;
    const avgValue = visits.length ? r3(visits.reduce((a, v) => a + n(v.total), 0) / visits.length) : null;
    return [{
      title: 'مؤشرات الفحص (البند 24)',
      kpis: [
        kpi('visits', 'عدد الزيارات', visits.length, 'count', 'طلبات الزيارة في الفترة', 'الحجوزات', `/admin/service-requests${qs(f)}`),
        kpi('avgVisit', 'متوسط قيمة الزيارة', avgValue, 'money', 'مجموع قيمة الزيارات ÷ عددها', 'الحجوزات'),
        kpi('prepTime', 'متوسط وقت إعداد التقرير', prep.length ? r1(prep.reduce((a, x) => a + x, 0) / prep.length) : null, 'hours', 'من بدء الفحص (أو إنشاء التقرير) حتى إرساله للمراجعة', 'التقارير + سجل التدقيق', '/admin/inspection'),
        kpi('firstPass', 'المعتمدة من أول مراجعة', pct(firstPass, reports.length), 'percent', 'تقارير معتمدة لم يُطلب فيها تعديل ÷ التقارير المعتمدة', 'سجل التدقيق', '/admin/inspection', `${firstPass} من ${reports.length}`),
        kpi('completion', 'متوسط اكتمال الفحص', reports.length ? r1(reports.reduce((a, r) => a + n(r.completion), 0) / reports.length) : null, 'percent', 'متوسط نسبة البنود المفحوصة في التقارير المعتمدة', 'التقارير الفنية'),
        kpi('toQuote', 'زيارات نتج عنها عرض سعر', pct(quotedRequests.length, visits.length), 'percent', 'زيارات أُرسل لها عرض سعر ÷ الزيارات', 'عروض الأسعار', undefined, `${quotedRequests.length} من ${visits.length}`),
      ],
    }];
  },

  async execution(f) {
    const projects = await prisma.project.findMany({
      where: { createdAt: { lte: f.to }, ...(f.projectStatus ? { status: f.projectStatus as never } : {}), OR: [{ closedAt: { gte: f.from } }, { closedAt: null }] },
      select: { id: true, status: true, startDate: true, dueDate: true, closedAt: true, actualEndDate: true, _count: { select: { reworks: true } } },
      take: 300,
    });
    const closed = projects.filter((p) => p.status === 'CLOSED' && p.closedAt && p.closedAt >= f.from && p.closedAt <= f.to);
    const durations = closed.filter((p) => p.startDate).map((p) => ((p.actualEndDate ?? p.closedAt!).getTime() - p.startDate!.getTime()) / DAY);
    const onTime = closed.filter((p) => p.dueDate && (p.actualEndDate ?? p.closedAt!) <= new Date(p.dueDate.getTime() + DAY - 1)).length;
    const withDue = closed.filter((p) => p.dueDate).length;
    const margins = await Promise.all(closed.slice(0, 60).map((p) => projectCosts(p.id)));
    const mp = margins.filter((m) => m.marginPercent != null);
    return [{
      title: 'مؤشرات التنفيذ (البند 24)',
      kpis: [
        kpi('projects', 'عدد المشاريع', projects.length, 'count', 'مشاريع قائمة في الفترة أو أُغلقت خلالها', 'المشاريع', '/admin/projects'),
        kpi('duration', 'متوسط مدة التنفيذ', durations.length ? r1(durations.reduce((a, x) => a + x, 0) / durations.length) : null, 'days', 'من تاريخ البدء حتى الانتهاء الفعلي للمشاريع المغلقة', 'المشاريع'),
        kpi('onTime', 'التسليم في الموعد', pct(onTime, withDue), 'percent', 'مشاريع انتهت قبل/في موعدها ÷ المشاريع المغلقة ذات الموعد', 'المشاريع', undefined, `${onTime} من ${withDue}`),
        kpi('margin', 'متوسط هامش الربح', mp.length ? r1(mp.reduce((a, m) => a + (m.marginPercent ?? 0), 0) / mp.length) : null, 'percent', '(قيمة العقد − التكلفة الفعلية) ÷ قيمة العقد، للمشاريع المغلقة', 'تكاليف المشاريع والمالية'),
        kpi('rework', 'نسبة إعادة العمل', pct(projects.filter((p) => p._count.reworks > 0).length, projects.length), 'percent', 'مشاريع سُجلت عليها إعادة عمل ÷ المشاريع', 'سجل إعادة العمل'),
        kpi('complaints', 'شكاوى العملاء (إعادة عمل)', projects.reduce((a, p) => a + p._count.reworks, 0), 'count', 'طلبات إعادة العمل المسجلة على المشاريع', 'سجل إعادة العمل'),
      ],
    }];
  },

  async finance(f) {
    const fin = await revenueIn(f);
    const open = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] } }, select: { id: true, total: true } });
    const ids = open.map((i) => i.id);
    const [paid, credited, accounts, pending] = await Promise.all([
      prisma.receipt.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
      prisma.creditNote.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
      prisma.finAccount.findMany({ where: { active: true }, select: { id: true, openingBalance: true } }),
      prisma.voucher.count({ where: { status: 'PENDING' } }),
    ]);
    let cash = 0;
    for (const a of accounts) {
      const [i, o] = await Promise.all([prisma.receipt.aggregate({ where: { accountId: a.id, status: 'APPROVED' }, _sum: { amount: true } }), prisma.voucher.aggregate({ where: { accountId: a.id, status: 'APPROVED' }, _sum: { amount: true } })]);
      cash += n(a.openingBalance) + n(i._sum.amount) - n(o._sum.amount);
    }
    return [{
      title: 'المالية',
      kpis: [
        kpi('revenue', 'الإيرادات', fin.revenue, 'money', 'فواتير صادرة − تسويات − استردادات (الفترة)', 'الفواتير', '/admin/accounting/invoices'),
        kpi('expenses', 'المصروفات', fin.expenses, 'money', 'سندات صرف معتمدة (الفترة)', 'سندات الصرف', '/admin/accounting/vouchers'),
        kpi('profit', 'الربح المحاسبي', fin.profit, 'money', 'الإيرادات − المصروفات', 'المالية', '/admin/accounting'),
        kpi('collected', 'المحصل', fin.collected, 'money', 'سندات قبض معتمدة (الفترة)', 'سندات القبض', '/admin/accounting/receipts'),
        kpi('receivables', 'الذمم المستحقة', r3(open.reduce((a, i) => a + n(i.total), 0) - n(paid._sum.amount) - n(credited._sum.amount)), 'money', 'إجمالي الفواتير المفتوحة − المحصل − التسويات (الآن)', 'الفواتير', '/admin/accounting/invoices?status=ISSUED'),
        kpi('cash', 'رصيد الصناديق والبنوك', r3(cash), 'money', 'الأرصدة الافتتاحية + المقبوضات − المدفوعات (الآن)', 'الحسابات', '/admin/accounting/accounts'),
        kpi('pending', 'سندات بانتظار الاعتماد', pending, 'count', 'سندات صرف لم تُعتمد بعد', 'سندات الصرف', '/admin/accounting/vouchers?status=PENDING'),
      ],
    }];
  },

  async marketing(f) {
    const leads = await prisma.lead.findMany({ where: { createdAt: { gte: f.from, lte: f.to }, ...(f.source ? { source: f.source as never } : {}) }, select: { stage: true, source: true, expectedValue: true, customerId: true } });
    const booked = leads.filter((l) => ['VISIT_BOOKED', 'PROPOSAL_SENT', 'AWAITING_DECISION', 'WON'].includes(l.stage)).length;
    const won = leads.filter((l) => l.stage === 'WON');
    const [sent, accepted, spend] = await Promise.all([
      prisma.serviceQuote.count({ where: { sentAt: { gte: f.from, lte: f.to }, status: { notIn: ['REVISED', 'CANCELLED'] } } }),
      prisma.serviceQuote.count({ where: { sentAt: { gte: f.from, lte: f.to }, status: 'ACCEPTED' } }),
      prisma.campaign.aggregate({ _sum: { spend: true } }),
    ]);
    const cust = [...new Set(leads.map((l) => l.customerId).filter((x): x is string => Boolean(x)))];
    const rec = cust.length ? n((await prisma.receipt.aggregate({ where: { customerId: { in: cust }, status: 'APPROVED', receivedAt: { gte: f.from, lte: f.to } }, _sum: { amount: true } }))._sum.amount) : 0;
    return [{
      title: 'مؤشرات التسويق (البند 24)',
      kpis: [
        kpi('leads', 'العملاء المحتملون', leads.length, 'count', 'عملاء محتملون أُنشئوا في الفترة', 'CRM', '/admin/crm'),
        kpi('cac', 'تكلفة اكتساب العميل', won.length ? r3(n(spend._sum.spend) / won.length) : null, 'money', 'إنفاق الحملات ÷ الصفقات المكتملة', 'الحملات + CRM', '/admin/crm/campaigns'),
        kpi('inquiryToBooking', 'تحويل الاستفسارات إلى حجوزات', pct(booked, leads.length), 'percent', 'محتملون وصلوا لمرحلة حجز زيارة أو بعدها ÷ المحتملين', 'CRM', '/admin/crm'),
        kpi('quoteToSale', 'تحويل العروض إلى مبيعات', pct(accepted, sent), 'percent', 'عروض وافق عليها العملاء ÷ العروض المرسلة', 'عروض الأسعار', undefined, `${accepted} من ${sent}`),
        kpi('sourceRevenue', 'الإيراد المحصل من عملاء الحملات', r3(rec), 'money', 'سندات قبض العملاء المرتبطين بعملاء محتملين في الفترة', 'سندات القبض + CRM', '/admin/crm/stats'),
      ],
    }];
  },

  async hr(f) {
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const [att, emps, tasksDone, evals, trainings, promos, laborVouchers, projectsCount] = await Promise.all([
      prisma.attendance.findMany({ where: { day: { gte: day(f.from), lte: day(f.to) }, ...(f.employeeId ? { employee: { userId: f.employeeId } } : {}) }, select: { status: true } }),
      prisma.employee.count({ where: { status: { in: ['ACTIVE', 'ON_LEAVE'] } } }),
      prisma.projectTask.count({ where: { status: 'DONE', updatedAt: { gte: f.from, lte: f.to }, ...(f.employeeId ? { assigneeId: f.employeeId } : {}) } }),
      prisma.evaluation.findMany({ where: { createdAt: { gte: f.from, lte: f.to } }, select: { total: true } }),
      prisma.training.aggregate({ where: { date: { gte: f.from, lte: f.to } }, _sum: { hours: true }, _count: true }),
      prisma.promotion.count({ where: { createdAt: { gte: f.from, lte: f.to } } }),
      prisma.voucher.aggregate({ where: { status: 'APPROVED', category: { in: ['WAGES', 'SALARIES'] }, projectId: { not: null }, date: { gte: f.from, lte: f.to } }, _sum: { amount: true } }),
      prisma.voucher.groupBy({ by: ['projectId'], where: { status: 'APPROVED', category: { in: ['WAGES', 'SALARIES'] }, projectId: { not: null }, date: { gte: f.from, lte: f.to } } }),
    ]);
    const worked = att.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
    const absent = att.filter((a) => a.status === 'ABSENT').length;
    return [{
      title: 'مؤشرات الموارد البشرية (البند 24)',
      kpis: [
        kpi('employees', 'الموظفون النشطون', emps, 'count', 'ملفات على رأس العمل أو في إجازة', 'الموارد البشرية', '/admin/hr'),
        kpi('commitment', 'الالتزام بالحضور', pct(worked, worked + absent), 'percent', 'أيام حضور ÷ (حضور + غياب)', 'سجل الحضور', '/admin/hr/attendance'),
        kpi('punctuality', 'الحضور دون تأخير', pct(att.filter((a) => a.status === 'PRESENT').length, worked), 'percent', 'حضور في الموعد ÷ أيام الحضور', 'سجل الحضور', '/admin/hr/attendance'),
        kpi('productivity', 'الإنتاجية (مهام منجزة لكل موظف)', emps ? r1(tasksDone / (f.employeeId ? 1 : emps)) : null, 'count', 'مهام المشاريع المنجزة في الفترة ÷ عدد الموظفين', 'مهام المشاريع', undefined, `${tasksDone} مهمة`),
        kpi('quality', 'جودة التنفيذ (متوسط التقييم)', evals.length ? r1(evals.reduce((a, e) => a + e.total, 0) / evals.length) : null, 'score', 'متوسط نتائج التقييمات المسجلة في الفترة', 'التقييمات'),
        kpi('training', 'ساعات التدريب', training(trainings._sum.hours), 'hours', 'مجموع ساعات الدورات المسجلة في الفترة', 'التدريب', undefined, `${trainings._count} دورة`),
        kpi('promotions', 'الترقيات', promos, 'count', 'ترقيات موثقة في الفترة', 'الترقيات'),
        kpi('laborPerProject', 'تكلفة العمالة لكل مشروع', projectsCount.length ? r3(n(laborVouchers._sum.amount) / projectsCount.length) : null, 'money', 'أجور ورواتب مصروفة على مشاريع ÷ عدد تلك المشاريع', 'سندات الصرف'),
      ],
    }];
    function training(h: number | null) { return h ?? 0; }
  },

  async service(f) {
    const now = new Date();
    const [newCustomers, awaiting, followUps, expiring, careVisitsSoon] = await Promise.all([
      prisma.customer.count({ where: { deletedAt: null, createdAt: { gte: f.from, lte: f.to } } }),
      prisma.serviceRequest.count({ where: { deletedAt: null, status: { in: ['NEW', 'AWAITING_CONTACT'] } } }),
      prisma.lead.count({ where: { stage: { notIn: ['WON', 'LOST'] }, nextFollowUpAt: { lte: now } } }),
      prisma.careContract.count({ where: { status: 'ACTIVE', endDate: { lte: new Date(now.getTime() + 30 * DAY) } } }),
      prisma.careVisit.count({ where: { status: { in: ['SCHEDULED', 'BOOKED'] }, dueDate: { gte: now, lte: new Date(now.getTime() + 7 * DAY) }, contract: { status: 'ACTIVE' } } }),
    ]);
    return [{
      title: 'خدمة العملاء',
      kpis: [
        kpi('newCustomers', 'عملاء جدد', newCustomers, 'count', 'حسابات جديدة في الفترة', 'العملاء', `/admin/customers${qs(f)}`),
        kpi('awaiting', 'طلبات بانتظار التواصل', awaiting, 'count', 'طلبات جديدة أو بانتظار التواصل (الآن)', 'الحجوزات', '/admin/service-requests?status=NEW'),
        kpi('followUps', 'متابعات مستحقة', followUps, 'count', 'عملاء محتملون مفتوحون حان موعد متابعتهم', 'CRM', '/admin/crm'),
        kpi('careVisits', 'زيارات دورية خلال 7 أيام', careVisitsSoon, 'count', 'زيارات FARJAR CARE القادمة', 'FARJAR CARE', '/admin/care'),
        kpi('expiring', 'اشتراكات تنتهي خلال 30 يومًا', expiring, 'count', 'عقود نشطة تحتاج تجديدًا', 'FARJAR CARE', '/admin/care'),
      ],
    }];
  },

  async maintenance(f) {
    const [active, ended, renewed, done] = await Promise.all([
      prisma.careContract.findMany({ where: { status: 'ACTIVE' }, select: { value: true, propertyIds: true } }),
      prisma.careContract.count({ where: { status: { in: ['EXPIRED', 'RENEWED'] }, endDate: { gte: f.from, lte: f.to } } }),
      prisma.careContract.count({ where: { status: 'RENEWED', endDate: { gte: f.from, lte: f.to } } }),
      prisma.careVisit.findMany({ where: { status: 'DONE', doneAt: { gte: f.from, lte: f.to } }, select: { dueDate: true, doneAt: true } }),
    ]);
    const onTime = done.filter((v) => v.doneAt! <= new Date(v.dueDate.getTime() + 7 * DAY)).length;
    const props = [...new Set(active.flatMap((c) => c.propertyIds))];
    const projects = props.length ? await prisma.project.findMany({ where: { propertyId: { in: props }, createdAt: { gte: f.from, lte: f.to } }, select: { id: true } }) : [];
    const costs = await Promise.all(projects.slice(0, 60).map((p) => projectCosts(p.id)));
    return [{
      title: 'مؤشرات الصيانة (البند 24)',
      kpis: [
        kpi('active', 'الاشتراكات النشطة', active.length, 'count', 'عقود FARJAR CARE النشطة', 'FARJAR CARE', '/admin/care'),
        kpi('value', 'قيمة الاشتراكات', r3(active.reduce((a, c) => a + n(c.value), 0)), 'money', 'مجموع قيم العقود النشطة', 'FARJAR CARE', '/admin/care'),
        kpi('renewal', 'نسبة التجديد', pct(renewed, ended), 'percent', 'عقود جُددت ÷ العقود التي انتهت في الفترة', 'FARJAR CARE', undefined, `${renewed} من ${ended}`),
        kpi('onTime', 'الزيارات المنفذة في موعدها', pct(onTime, done.length), 'percent', 'زيارات نُفذت خلال 7 أيام من موعدها ÷ الزيارات المنفذة', 'جدول الزيارات', undefined, `${onTime} من ${done.length}`),
        kpi('serviceCost', 'تكلفة خدمة العقارات المشتركة', r3(costs.reduce((a, c) => a + c.actualCost, 0)), 'money', 'التكلفة الفعلية لمشاريع على عقارات مشتركة في الفترة', 'تكاليف المشاريع'),
      ],
    }];
  },
};

// ───────────── تحليل 80/20 ─────────────

type ParetoItem = { label: string; value: number; extra?: Record<string, number | string | null>; link?: string };
type Pareto = { key: string; title: string; metric: string; unit: Unit; note?: string; total: number; items: (ParetoItem & { share: number; cumulative: number; top: boolean })[]; topCount: number };

function pareto(key: string, title: string, metric: string, unit: Unit, raw: ParetoItem[], note?: string): Pareto {
  const items = raw.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  const total = items.reduce((a, x) => a + x.value, 0);
  let cum = 0;
  const out = items.map((x) => {
    const before = cum;
    cum += x.value;
    return { ...x, value: r3(x.value), share: total ? r1((x.value / total) * 100) : 0, cumulative: total ? r1((cum / total) * 100) : 0, top: total > 0 && before / total < 0.8 };
  });
  return { key, title, metric, unit, note, total: r3(total), items: out.slice(0, 25), topCount: out.filter((x) => x.top).length };
}

async function paretoAll(f: Filters): Promise<Pareto[]> {
  const range = { gte: f.from, lte: f.to };
  const visits = (await visitsIn(f)).filter((v) => v.status !== 'CANCELLED');
  const vIds = visits.map((v) => v.id);
  const [accepted, reports, projects, receipts, leads, campaigns, equipment, tasks, approvedReports, vouchers, issues] = await Promise.all([
    prisma.serviceQuote.findMany({ where: { requestId: { in: vIds }, status: 'ACCEPTED' }, select: { requestId: true, total: true } }),
    prisma.inspectionReport.findMany({ where: { requestId: { in: vIds }, status: { not: 'SUPERSEDED' } }, select: { requestId: true, arrivedAt: true, startedAt: true, finishedAt: true } }),
    prisma.project.findMany({ where: { OR: [{ requestId: { in: vIds } }, { closedAt: range }] }, select: { id: true, code: true, title: true, requestId: true, status: true, startDate: true, closedAt: true, actualEndDate: true } }),
    prisma.receipt.groupBy({ by: ['customerId'], where: { status: 'APPROVED', receivedAt: range }, _sum: { amount: true } }),
    prisma.lead.findMany({ where: { createdAt: range }, select: { source: true, stage: true, expectedValue: true, campaignId: true } }),
    prisma.campaign.findMany({ select: { id: true, name: true, spend: true } }),
    prisma.equipment.findMany({ select: { id: true, code: true, name: true, logs: { select: { cost: true } } } }),
    prisma.projectTask.findMany({ where: { status: 'DONE', updatedAt: range, assigneeId: { not: null } }, select: { assigneeId: true } }),
    prisma.inspectionReport.findMany({ where: { status: 'APPROVED', approvedAt: range }, select: { id: true, preparedById: true, equipmentIds: true } }),
    prisma.voucher.groupBy({ by: ['category'], where: { status: 'APPROVED', date: range, category: { not: 'REFUND' } }, _sum: { amount: true } }),
    prisma.reportResult.findMany({ where: { score: { in: ['0', '1'] }, report: { status: 'APPROVED', approvedAt: range } }, select: { itemName: true, sectionCode: true } }),
  ]);
  const costs = new Map<string, Awaited<ReturnType<typeof projectCosts>>>();
  for (const p of projects.slice(0, 120)) costs.set(p.id, await projectCosts(p.id));

  // 1-2) الخدمات: الإيراد، التكلفة، الربح، والوقت المستهلك
  const svc = new Map<string, { revenue: number; cost: number; hours: number; count: number }>();
  for (const v of visits) {
    const name = (v.services as { name: string }[])[0]?.name ?? 'غير محدد';
    const s = svc.get(name) ?? { revenue: 0, cost: 0, hours: 0, count: 0 };
    s.count++;
    s.revenue += n(v.total) + accepted.filter((q) => q.requestId === v.id).reduce((a, q) => a + n(q.total), 0);
    for (const p of projects.filter((x) => x.requestId === v.id)) {
      const c = costs.get(p.id);
      if (c) s.cost += c.actualCost;
      if (p.startDate) s.hours += (((p.actualEndDate ?? p.closedAt ?? new Date()).getTime() - p.startDate.getTime()) / DAY) * 8;
    }
    for (const r of reports.filter((x) => x.requestId === v.id)) {
      const st = r.arrivedAt ?? r.startedAt;
      if (st && r.finishedAt) s.hours += (r.finishedAt.getTime() - st.getTime()) / 3600000;
    }
    svc.set(name, s);
  }
  const svcRows = [...svc.entries()];

  const customerNames = await prisma.customer.findMany({ where: { id: { in: receipts.map((r) => r.customerId) } }, select: { id: true, name: true } });
  const users = await prisma.user.findMany({ select: { id: true, name: true } });
  const uname = (id: string | null) => users.find((u) => u.id === id)?.name ?? '—';
  const emp = new Map<string, { tasks: number; reports: number }>();
  for (const t of tasks) { const e = emp.get(t.assigneeId!) ?? { tasks: 0, reports: 0 }; e.tasks++; emp.set(t.assigneeId!, e); }
  for (const r of approvedReports) if (r.preparedById) { const e = emp.get(r.preparedById) ?? { tasks: 0, reports: 0 }; e.reports++; emp.set(r.preparedById, e); }
  const eqUse = new Map<string, number>();
  for (const r of approvedReports) for (const id of r.equipmentIds) eqUse.set(id, (eqUse.get(id) ?? 0) + 1);
  const issueMap = new Map<string, number>();
  for (const i of issues) issueMap.set(i.itemName, (issueMap.get(i.itemName) ?? 0) + 1);
  const bySource = new Map<string, { won: number; sales: number; leads: number }>();
  for (const l of leads) { const s = bySource.get(l.source) ?? { won: 0, sales: 0, leads: 0 }; s.leads++; if (l.stage === 'WON') { s.won++; s.sales += n(l.expectedValue); } bySource.set(l.source, s); }

  return [
    pareto('serviceRevenue', 'الخدمات الأكثر تحقيقًا للإيرادات', 'الإيراد', 'money', svcRows.map(([k, s]) => ({ label: k, value: s.revenue, extra: { 'عدد الطلبات': s.count, 'التكلفة': r3(s.cost), 'الربح': r3(s.revenue - s.cost), 'الساعات': r1(s.hours) } }))),
    pareto('serviceProfit', 'الخدمات الأكثر تحقيقًا للأرباح', 'الربح', 'money', svcRows.map(([k, s]) => ({ label: k, value: s.revenue - s.cost, extra: { 'الإيراد': r3(s.revenue), 'التكلفة': r3(s.cost), 'الساعات': r1(s.hours), 'الربح لكل ساعة': s.hours ? r3((s.revenue - s.cost) / s.hours) : null } })), 'خدمة بمبيعات مرتفعة قد تستهلك وقتًا وتكلفة كبيرين — قارن الربح لكل ساعة'),
    pareto('customers', 'العملاء الأعلى قيمة', 'المحصل', 'money', receipts.map((r) => ({ label: customerNames.find((c) => c.id === r.customerId)?.name ?? '—', value: n(r._sum.amount), link: `/admin/customers/${r.customerId}` }))),
    pareto('sources', 'مصادر العملاء الأكثر فاعلية', 'قيمة المبيعات', 'money', [...bySource.entries()].map(([k, s]) => ({ label: SOURCE_AR[k as keyof typeof SOURCE_AR] ?? k, value: s.sales, extra: { 'محتملون': s.leads, 'صفقات': s.won, 'التحويل %': s.leads ? r1((s.won / s.leads) * 100) : 0 } }))),
    pareto('campaigns', 'الحملات الأكثر نجاحًا', 'قيمة المبيعات', 'money', campaigns.map((c) => {
      const ls = leads.filter((l) => l.campaignId === c.id);
      const w = ls.filter((l) => l.stage === 'WON');
      return { label: c.name, value: w.reduce((a, l) => a + n(l.expectedValue), 0), extra: { 'محتملون': ls.length, 'صفقات': w.length, 'الإنفاق': n(c.spend), 'تكلفة الاكتساب': w.length ? r3(n(c.spend) / w.length) : null } };
    })),
    pareto('equipment', 'المعدات الأكثر استخدامًا', 'مرات الاستخدام في الفحوصات', 'count', equipment.map((e) => ({ label: `${e.name} (${e.code})`, value: eqUse.get(e.id) ?? 0, link: `/admin/equipment/${e.id}`, extra: { 'تكلفة الصيانة': r3(e.logs.reduce((a, l) => a + n(l.cost), 0)) } })), 'الأجهزة غير الظاهرة لم تُستخدم في الفترة — راجع قيمتها التشغيلية'),
    pareto('employees', 'الموظفون الأعلى إنتاجية', 'مهام منجزة + تقارير معتمدة', 'count', [...emp.entries()].map(([id, e]) => ({ label: uname(id), value: e.tasks + e.reports, extra: { 'مهام': e.tasks, 'تقارير': e.reports } }))),
    pareto('projects', 'المشاريع الأكثر ربحية', 'هامش الربح', 'money', projects.map((p) => { const c = costs.get(p.id); return { label: `${p.code} — ${p.title}`, value: c?.margin ?? 0, link: `/admin/projects/${p.id}`, extra: { 'القيمة': c?.contractValue ?? 0, 'التكلفة': c?.actualCost ?? 0, 'الهامش %': c?.marginPercent ?? null } }; })),
    pareto('expenses', 'المصروفات الأعلى تأثيرًا', 'المبلغ', 'money', vouchers.map((v) => ({ label: EXPENSE_AR[v.category], value: n(v._sum.amount), link: `/admin/accounting/vouchers?category=${v.category}` }))),
    pareto('issues', 'المشكلات الفنية الأكثر تكرارًا', 'مرات الرصد (حرج/ضعيف)', 'count', [...issueMap.entries()].map(([k, c]) => ({ label: k, value: c }))),
  ];
}

analyticsRouter.get(
  '/pareto',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('analytics.view')) throw forbidden('تحليل 80/20 للإدارة');
    const f = filters(req);
    ok(res, { from: f.from, to: f.to, analyses: await paretoAll(f), lostReasons: LOST_AR });
  }),
);

/** تصدير تقرير 80/20 إلى Excel أو CSV (بصلاحية التصدير، ويُسجل في التدقيق) */
analyticsRouter.get(
  '/pareto/export',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('analytics.view') || !req.auth!.perms.includes('data.export')) throw forbidden('التصدير يحتاج صلاحية التحليل وتصدير البيانات');
    const { format } = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') }).parse(req.query);
    const f = filters(req);
    const analyses = await paretoAll(f);
    const name = `farjar-80-20-${f.from.toISOString().slice(0, 10)}_${f.to.toISOString().slice(0, 10)}`;
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'export', entity: 'pareto_report', after: { format, from: f.from.toISOString(), to: f.to.toISOString() }, ip: clientIp(req) });
    if (format === 'csv') {
      const rows: unknown[][] = [];
      for (const a of analyses) for (const i of a.items) rows.push([a.title, i.label, i.value, i.share, i.cumulative, i.top ? 'نعم' : '', ...Object.entries(i.extra ?? {}).map(([k, v]) => `${k}: ${v ?? '—'}`)]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return void res.send(toCsv(['التحليل', 'العنصر', 'القيمة', 'الحصة %', 'التراكمي %', 'ضمن 80%', 'تفاصيل'], rows));
    }
    const wb = new ExcelJS.Workbook();
    wb.creator = 'FARJAR OS';
    for (const a of analyses) {
      const ws = wb.addWorksheet(a.title.slice(0, 31), { views: [{ rightToLeft: true }] });
      const extraKeys = [...new Set(a.items.flatMap((i) => Object.keys(i.extra ?? {})))];
      ws.addRow([a.title]).font = { bold: true, size: 13 };
      ws.addRow([`المقياس: ${a.metric} · الفترة ${f.from.toISOString().slice(0, 10)} → ${f.to.toISOString().slice(0, 10)}${a.note ? ` · ${a.note}` : ''}`]);
      const h = ws.addRow(['العنصر', a.metric, 'الحصة %', 'التراكمي %', 'ضمن 80%', ...extraKeys]);
      h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      h.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF333335' } }; });
      for (const i of a.items) {
        const row = ws.addRow([i.label, i.value, i.share, i.cumulative, i.top ? '✓' : '', ...extraKeys.map((k) => i.extra?.[k] ?? '')]);
        if (i.top) row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDEBC8' } };
      }
      ws.addRow(['الإجمالي', a.total]).font = { bold: true };
      ws.columns.forEach((c, idx) => { c.width = idx === 0 ? 40 : 16; });
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);

/** تصدير لوحة إلى Excel/CSV */
analyticsRouter.get(
  '/board/:key/export',
  asyncHandler(async (req, res) => {
    const key = req.params.key;
    if (!BOARDS[key] || !canBoard(req, key)) throw forbidden('لا تملك صلاحية هذه اللوحة');
    if (!req.auth!.perms.includes('data.export')) throw forbidden('التصدير يحتاج صلاحية تصدير البيانات');
    const { format } = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') }).parse(req.query);
    const f = filters(req);
    const sections = await BUILDERS[key](f, req);
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'export', entity: `board_${key}`, after: { format }, ip: clientIp(req) });
    const rows = sections.flatMap((s) => s.kpis.map((k) => [s.title, k.label, k.value ?? '—', k.unit, k.formula, k.source]));
    const name = `farjar-${key}-${f.from.toISOString().slice(0, 10)}_${f.to.toISOString().slice(0, 10)}`;
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return void res.send(toCsv(['القسم', 'المؤشر', 'القيمة', 'الوحدة', 'المعادلة', 'المصدر'], rows));
    }
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(BOARDS[key].label.slice(0, 31), { views: [{ rightToLeft: true }] });
    ws.addRow([`لوحة ${BOARDS[key].label} · ${f.from.toISOString().slice(0, 10)} → ${f.to.toISOString().slice(0, 10)}`]).font = { bold: true, size: 13 };
    ws.addRow(['القسم', 'المؤشر', 'القيمة', 'الوحدة', 'المعادلة', 'المصدر']).font = { bold: true };
    rows.forEach((r) => ws.addRow(r));
    ws.columns.forEach((c, i) => { c.width = [22, 30, 14, 10, 60, 24][i] ?? 14; });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }),
);
