import { clientIp } from '../../lib/clientIp';
import { customerPropertyAccess } from '../../services/properties.service';
import { presentReport, reportInclude } from '../admin/inspection';
import { advanceLeadForCustomer } from '../../services/crm.service';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { emitAdmin } from '../../lib/events';
import { asyncHandler, badRequest, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireCustomer } from '../../middleware/auth';
import { CUSTOMER_CANCELLABLE, REQUEST_TYPE_AR, SR_STATUS_AR, logEvent } from '../../services/siteServices.service';

/** طلبات المعاينات والصيانة للعميل: المتابعة، الإلغاء، التقرير، والموافقة على عرض سعر الإصلاح */
export const customerServiceRequestsRouter = Router();
customerServiceRequestsRouter.use(requireCustomer);

const own = async (customerId: string, id: string) => {
  const r = await prisma.serviceRequest.findFirst({ where: { id, customerId, deletedAt: null } });
  if (!r) throw notFound('الطلب غير موجود');
  return r;
};

customerServiceRequestsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await prisma.serviceRequest.findMany({
      where: { customerId: req.auth!.sub, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, number: true, ref: true, status: true, requestType: true, services: true, scheduledAt: true, total: true, finalTotal: true, zoneName: true, createdAt: true, report: { select: { published: true } }, quotes: { where: { status: { in: ['SENT', 'VIEWED'] } }, select: { id: true } } },
    });
    ok(
      res,
      rows.map(({ report, quotes, finalTotal, ...r }) => ({ ...r, total: Number(finalTotal ?? r.total), statusLabel: SR_STATUS_AR[r.status], requestTypeLabel: REQUEST_TYPE_AR[r.requestType], hasReport: !!report?.published, pendingQuotes: quotes.length })),
    );
  }),
);

customerServiceRequestsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const r = await prisma.serviceRequest.findFirst({
      where: { id: req.params.id, customerId: req.auth!.sub, deletedAt: null },
      include: {
        media: { orderBy: { createdAt: 'asc' } },
        events: { where: { kind: { in: ['created', 'status', 'schedule', 'technician', 'work'] } }, orderBy: { createdAt: 'asc' } },
        report: true,
        quotes: { where: { status: { in: ['SENT', 'VIEWED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'REVISED'] } }, orderBy: [{ number: 'asc' }, { version: 'asc' }] },
        inspectionReports: { where: { status: 'APPROVED' }, select: { id: true, number: true, version: true, approvedAt: true, score: true, grade: true, hasCritical: true, completion: true } },
        technician: { select: { name: true } },
      },
    });
    if (!r) throw notFound('الطلب غير موجود');
    // مشاهدة العميل للعروض المرسلة تُسجَّل (تمت المشاهدة)
    const now = new Date();
    for (const q of r.quotes) {
      if (q.status === 'SENT') {
        await prisma.serviceQuote.update({ where: { id: q.id }, data: { status: 'VIEWED', viewedAt: now } });
        q.status = 'VIEWED';
      }
      if (q.status === 'VIEWED' && q.validUntil && q.validUntil < now) {
        await prisma.serviceQuote.update({ where: { id: q.id }, data: { status: 'EXPIRED' } });
        q.status = 'EXPIRED';
      }
    }
    const { adminNotes: _a, report, quotes, events, media, inspectionReports, ...rest } = r;
    ok(res, {
      ...rest,
      total: Number(r.total),
      manualDiscount: Number(r.manualDiscount),
      finalTotal: r.finalTotal == null ? null : Number(r.finalTotal),
      statusLabel: SR_STATUS_AR[r.status],
      requestTypeLabel: REQUEST_TYPE_AR[r.requestType],
      canCancel: CUSTOMER_CANCELLABLE.includes(r.status),
      // صور العميل وملفاته، مستندات المشروع التي شاركتها الإدارة، وصور التقرير بعد إرساله
      media: media.filter((m) => m.purpose === 'customer' || m.purpose === 'customer_document' || m.purpose === 'document' || (m.purpose === 'report' && report?.published)),
      // اسم الموظف لا يظهر للعميل
      events: events.map((e) => ({ id: e.id, kind: e.kind, toStatus: e.toStatus, toStatusLabel: e.toStatus ? SR_STATUS_AR[e.toStatus] : null, note: e.kind === 'work' || e.kind === 'schedule' ? e.note : null, createdAt: e.createdAt })),
      report: report?.published ? report : null,
      quotes: quotes.map(({ sentSnapshot: _s, createdById: _c, reviewedById: _rv, ...q }) => ({ ...q, subtotal: Number(q.subtotal), discount: Number(q.discount), taxPercent: Number(q.taxPercent), visitFeeDeduction: Number(q.visitFeeDeduction), total: Number(q.total) })),
      inspectionReports: inspectionReports.map((x) => ({ ...x, score: x.score === null ? null : Number(x.score), completion: x.completion === null ? null : Number(x.completion) })),
    });
  }),
);

customerServiceRequestsRouter.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const r = await own(req.auth!.sub, req.params.id);
    if (!CUSTOMER_CANCELLABLE.includes(r.status)) throw badRequest('لا يمكن إلغاء الطلب بعد تأكيد الموعد — تواصل معنا لإلغائه أو تعديله.');
    const { reason } = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    await prisma.$transaction(async (tx) => {
      await tx.serviceRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED' } });
      await logEvent(tx, r.id, { kind: 'status', from: r.status, to: 'CANCELLED', note: reason ? `ألغاه العميل: ${reason}` : 'ألغاه العميل', actorName: r.name });
    });
    emitAdmin({ type: 'service_request.updated', id: r.id, title: `ألغى العميل طلب المعاينة #${r.number}` });
    await audit({ actorType: 'customer', actorId: req.auth!.sub, action: 'cancel', entity: 'service_request', entityId: r.id });
    ok(res, { status: 'CANCELLED' });
  }),
);

/** موافقة أو رفض عرض سعر الإصلاح */
customerServiceRequestsRouter.post(
  '/:id/quotes/:quoteId/:decision(accept|reject)',
  asyncHandler(async (req, res) => {
    const r = await own(req.auth!.sub, req.params.id);
    const accept = req.params.decision === 'accept';
    const { note } = z.object({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    const result = await prisma.$transaction(async (tx) => {
      const q = await tx.serviceQuote.findFirst({ where: { id: req.params.quoteId, requestId: r.id } });
      if (!q) throw notFound('عرض السعر غير موجود');
      if (q.status === 'REVISED') throw badRequest('هذه نسخة قديمة من العرض — راجع النسخة المحدّثة', { code: 'QUOTE_REVISED' });
      if (!['SENT', 'VIEWED'].includes(q.status)) throw badRequest('تم الرد على عرض السعر هذا مسبقًا');
      if (q.validUntil && q.validUntil.getTime() < Date.now()) throw badRequest('انتهت صلاحية عرض السعر — تواصل معنا لتحديثه');
      // ذرّي: لا يُقبل عرضان معًا ولا يرد العميل مرتين (الضغط المتكرر لا يكرر شيئًا)
      const done = await tx.serviceQuote.updateMany({ where: { id: q.id, status: { in: ['SENT', 'VIEWED'] } }, data: { status: accept ? 'ACCEPTED' : 'REJECTED', respondedAt: new Date() } });
      if (!done.count) throw badRequest('تم الرد على عرض السعر هذا مسبقًا');
      // الموافقة مرتبطة بهذه النسخة تحديدًا: القيمة والشروط كما أُرسلت + بيانات التدقيق
      const sent = (q.sentSnapshot ?? q) as Record<string, unknown>;
      await tx.quoteApproval.create({
        data: {
          quoteId: q.id,
          version: q.version,
          customerId: req.auth!.sub,
          decision: accept ? 'ACCEPT' : 'REJECT',
          total: q.total,
          terms: JSON.parse(JSON.stringify({ items: sent.items, paymentTerms: sent.paymentTerms, warranty: sent.warranty, exclusions: sent.exclusions, durationDays: sent.durationDays, validUntil: sent.validUntil, notes: sent.notes })),
          note: note ?? null,
          ip: clientIp(req),
          userAgent: (req.get('user-agent') ?? '').slice(0, 300),
        },
      });
      let status = r.status;
      // عروض الأسعار مستقلة (دراسة، تصميم، تصنيع وتركيب…): قبول أحدها لا يلغي غيره
      if (accept) {
        if (r.status !== 'CANCELLED' && r.status !== 'CLOSED') {
          await tx.serviceRequest.update({ where: { id: r.id }, data: { status: 'REPAIR_APPROVED' } });
          status = 'REPAIR_APPROVED';
        }
      }
      await logEvent(tx, r.id, {
        kind: accept ? 'status' : 'quote',
        from: accept ? r.status : null,
        to: accept ? status : null,
        note: `${accept ? 'وافق العميل على' : 'رفض العميل'} عرض السعر رقم ${q.number}${q.title ? ` (${q.title})` : ''} — ${Number(q.total)} د.أ${note ? ` — ${note}` : ''}`,
        actorName: r.name,
      });
      return { status, quoteStatus: accept ? 'ACCEPTED' : 'REJECTED' };
    });
    emitAdmin({ type: 'service_request.updated', id: r.id, title: `${accept ? 'موافقة' : 'رفض'} عرض إصلاح — طلب #${r.number}` });
    await audit({ actorType: 'customer', actorId: req.auth!.sub, action: accept ? 'quote_accept' : 'quote_reject', entity: 'service_request', entityId: r.id });
    if (accept) await advanceLeadForCustomer(req.auth!.sub, 'WON', 'وافق العميل على عرض السعر');
    else await advanceLeadForCustomer(req.auth!.sub, 'AWAITING_DECISION', 'رفض العميل عرض السعر — بانتظار القرار/المتابعة');
    ok(res, result);
  }),
);

/** التقرير الفني المعتمد (أحدث إصدار) — لصاحب الطلب أو لجهة اتصال على العقار مخولة برؤية التقارير */
customerServiceRequestsRouter.get(
  '/:id/inspection-report',
  asyncHandler(async (req, res) => {
    const r = await prisma.serviceRequest.findFirst({ where: { id: req.params.id, deletedAt: null }, select: { id: true, customerId: true, propertyId: true } });
    if (!r) throw notFound('الطلب غير موجود');
    if (r.customerId !== req.auth!.sub) {
      const link = r.propertyId ? await customerPropertyAccess(req.auth!.sub, r.propertyId, 'reports') : null;
      if (!link) throw notFound('الطلب غير موجود');
    }
    const rep = await prisma.inspectionReport.findFirst({ where: { requestId: r.id, status: 'APPROVED' }, orderBy: { version: 'desc' }, include: reportInclude });
    if (!rep) throw notFound('لا يوجد تقرير معتمد بعد');
    const p = await presentReport(rep);
    // لا تظهر للعميل أرقام المراجعة الداخلية وملاحظات المراجع
    const { reviewNote: _n, rev: _r, ...safe } = p;
    ok(res, safe);
  }),
);
