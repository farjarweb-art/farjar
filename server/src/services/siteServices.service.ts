import type { ClientType, Prisma, ServiceRequestStatus, ServiceRequestType, Urgency } from '@prisma/client';
import { badRequest } from '../lib/http';
import { prisma } from '../lib/prisma';
import { URGENCY_AR } from './servicePricing';

type Db = Prisma.TransactionClient | typeof prisma;

export const REQUEST_TYPE_AR: Record<ServiceRequestType, string> = {
  INSPECTION: 'معاينة فنية فقط',
  INSPECTION_REPORT: 'معاينة مع تقرير فني',
  DIAGNOSIS: 'كشف عن مشكلة محددة',
  REPAIR_QUOTE: 'عرض سعر للإصلاح أو التنفيذ',
  REPAIR: 'صيانة أو إصلاح',
  PREVENTIVE: 'صيانة وقائية',
  CONTRACT: 'عقد صيانة دوري أو سنوي',
};

export const CLIENT_TYPE_AR: Record<ClientType, string> = {
  INDIVIDUAL: 'فرد',
  COMPANY: 'شركة',
  FACTORY: 'مصنع',
  WAREHOUSE: 'مستودع',
  WORKSHOP: 'ورشة',
};

export const SR_STATUS_AR: Record<ServiceRequestStatus, string> = {
  NEW: 'طلب جديد',
  AWAITING_CONTACT: 'بانتظار التواصل',
  CONTACTED: 'تم التواصل',
  PENDING_CONFIRMATION: 'بانتظار تأكيد الموعد',
  CONFIRMED: 'تم تأكيد الحجز',
  TECH_ASSIGNED: 'تم تعيين الفريق',
  EN_ROUTE: 'الفريق في الطريق',
  VISIT_IN_PROGRESS: 'بدأت الزيارة',
  INSPECTED: 'اكتملت الزيارة',
  REPORT_IN_PROGRESS: 'بانتظار التقرير',
  REPORT_IN_REVIEW: 'التقرير قيد المراجعة',
  REPORT_SENT: 'التقرير معتمد',
  AWAITING_APPROVAL: 'بانتظار موافقة العميل على الإصلاح',
  REPAIR_APPROVED: 'تم اعتماد الإصلاح',
  REPAIR_IN_PROGRESS: 'أعمال الإصلاح قيد التنفيذ',
  WORK_DONE: 'تم إنجاز العمل',
  CLOSED: 'تم إغلاق الطلب',
  CANCELLED: 'ملغي',
  POSTPONED: 'مؤجل',
  VISIT_FAILED: 'لم يتمكن الفريق من تنفيذ الزيارة',
};

/** حالات جانبية تخرج من التسلسل — يجب تسجيل سببها (البند خامسًا/2) */
export const SR_SIDE_STATUSES: ServiceRequestStatus[] = ['CANCELLED', 'POSTPONED', 'VISIT_FAILED'];

/** ترتيب المراحل — للتقدّم التلقائي (لا يُرجع الطلب لمرحلة سابقة) */
export const SR_FLOW: ServiceRequestStatus[] = [
  'NEW',
  'AWAITING_CONTACT',
  'CONTACTED',
  'PENDING_CONFIRMATION',
  'CONFIRMED',
  'TECH_ASSIGNED',
  'EN_ROUTE',
  'VISIT_IN_PROGRESS',
  'INSPECTED',
  'REPORT_IN_PROGRESS',
  'REPORT_IN_REVIEW',
  'REPORT_SENT',
  'AWAITING_APPROVAL',
  'REPAIR_APPROVED',
  'REPAIR_IN_PROGRESS',
  'WORK_DONE',
  'CLOSED',
];

/** حالات تُحتسب فيها رسوم الزيارة كإيراد منجز (تمت المعاينة فما بعد) */
export const VISITED: ServiceRequestStatus[] = SR_FLOW.slice(SR_FLOW.indexOf('INSPECTED'));

/** العميل يستطيع الإلغاء قبل تأكيد الموعد فقط */
export const CUSTOMER_CANCELLABLE: ServiceRequestStatus[] = ['NEW', 'AWAITING_CONTACT', 'CONTACTED', 'PENDING_CONFIRMATION', 'POSTPONED'];

export const isBefore = (a: ServiceRequestStatus, b: ServiceRequestStatus) => SR_FLOW.indexOf(a) >= 0 && SR_FLOW.indexOf(a) < SR_FLOW.indexOf(b);

export async function logEvent(
  db: Db,
  requestId: string,
  e: { kind: 'created' | 'status' | 'schedule' | 'technician' | 'work' | 'note' | 'report' | 'quote' | 'adjustment'; from?: ServiceRequestStatus | null; to?: ServiceRequestStatus | null; note?: string | null; actorId?: string | null; actorName?: string | null },
) {
  await db.serviceRequestEvent.create({
    data: { requestId, kind: e.kind, fromStatus: e.from ?? null, toStatus: e.to ?? null, note: e.note ?? null, actorId: e.actorId ?? null, actorName: e.actorName ?? null },
  });
}

/** ينقل الطلب لمرحلة أبعد فقط (لا يرجعه) ويسجل ذلك */
export async function advanceStatus(db: Db, req: { id: string; status: ServiceRequestStatus }, to: ServiceRequestStatus, actor: { id?: string | null; name?: string | null }, note?: string) {
  if (!isBefore(req.status, to)) return req.status;
  await db.serviceRequest.update({ where: { id: req.id }, data: { status: to } });
  await logEvent(db, req.id, { kind: 'status', from: req.status, to, note, actorId: actor.id, actorName: actor.name });
  return to;
}

export const money = (n: number) => `${n.toFixed(3).replace(/\.?0+$/, '') || '0'} د.أ`;

/** صفة العميل بالنسبة للعقار — أول خطوة في الحجز */
export const OWNERSHIP_OPTIONS = ['مالك العقار', 'مستأجر', 'مشتري محتمل (فحص قبل الشراء أو الاستئجار)', 'وكيل أو مدير عقار', 'مقاول أو مهندس'];

export function serviceRequestMessage(r: {
  number: number;
  ref: string;
  name: string;
  phone: string;
  phone2?: string | null;
  phoneWhatsapp?: boolean;
  phone2Whatsapp?: boolean;
  requestType: ServiceRequestType;
  clientType: ClientType;
  propertyType: string;
  zoneName: string;
  area: string;
  address: string;
  scheduledAt: Date;
  total: number;
  services: { name: string }[];
  problems: { name: string }[];
  devices: { name: string }[];
  needsApproval: boolean;
  extra?: ExtraAnswer[];
  scopePriced?: boolean;
  ownership?: string | null;
  urgency?: Urgency;
}) {
  const when = r.scheduledAt.toLocaleString('ar-JO', { timeZone: 'Asia/Amman', dateStyle: 'full', timeStyle: 'short' });
  return [
    `🛠️ طلب معاينة/صيانة جديد #${r.number} (${r.ref})`,
    `الخدمة: ${r.services.map((s) => s.name).join('، ')}`,
    `نوع الطلب: ${REQUEST_TYPE_AR[r.requestType]}`,
    r.urgency && r.urgency !== 'NORMAL' ? `⚡ الأولوية: ${URGENCY_AR[r.urgency]}` : '',
    r.problems.length ? `المشكلة: ${r.problems.map((p) => p.name).join('، ')}` : '',
    r.devices.length ? `الأجهزة: ${r.devices.map((d) => d.name).join('، ')}` : '',
    ...(r.extra ?? []).map((x) => `${x.label}: ${x.value}`),
    `العميل: ${r.name} — ${r.phone}${r.phoneWhatsapp === false ? ' (بدون واتساب)' : ''}${r.phone2 ? ` / ${r.phone2}${r.phone2Whatsapp ? ' (واتساب)' : ''}` : ''} (${CLIENT_TYPE_AR[r.clientType]} · ${r.propertyType}${r.ownership ? ` · ${r.ownership}` : ''})`,
    `الموقع: ${r.zoneName} — ${r.area} — ${r.address}`,
    `الموعد المطلوب: ${when}`,
    `الإجمالي المعتمد: ${money(r.total)}${r.scopePriced ? ' + بنود تُسعَّر بعد مراجعة نطاق المشروع' : ''}`,
    r.needsApproval ? '⚠️ المنطقة تحتاج موافقة مسبقة' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ───── الحقول الإضافية في نموذج الحجز (يعرّفها المدير لكل خدمة) ─────

export type FormField = { key: string; label: string; type: 'text' | 'textarea' | 'number' | 'select' | 'multiselect'; options?: string[]; required?: boolean; hint?: string; active?: boolean };
export type ExtraAnswer = { key: string; label: string; value: string };

export function parseFormFields(raw: unknown): FormField[] {
  return Array.isArray(raw) ? (raw as FormField[]).filter((f) => f && typeof f.key === 'string' && typeof f.label === 'string' && f.active !== false) : [];
}

/** يتحقق من إجابات العميل ويحفظها مع عنوان كل حقل (نسخة ثابتة حتى لو عدّل المدير الحقول لاحقًا) */
export function resolveExtra(raw: unknown, answers: Record<string, unknown> | undefined): ExtraAnswer[] {
  const out: ExtraAnswer[] = [];
  for (const f of parseFormFields(raw)) {
    const v = answers?.[f.key];
    const field = `extra.${f.key}`;
    let value = '';
    if (f.type === 'multiselect') {
      const list = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
      if (list.some((x) => !f.options?.includes(x))) throw badRequest(`اختيار غير صحيح في "${f.label}"`, { field });
      value = [...new Set(list)].join('، ');
    } else if (f.type === 'select') {
      value = typeof v === 'string' ? v.trim() : '';
      if (value && !f.options?.includes(value)) throw badRequest(`اختيار غير صحيح في "${f.label}"`, { field });
    } else if (f.type === 'number') {
      const s = v == null ? '' : String(v).trim();
      if (s && (!/^\d+(\.\d+)?$/.test(s) || Number(s) > 1_000_000)) throw badRequest(`"${f.label}" يجب أن يكون رقمًا`, { field });
      value = s;
    } else {
      value = typeof v === 'string' ? v.trim() : '';
      if (value.length > (f.type === 'textarea' ? 3000 : 300)) throw badRequest(`"${f.label}" أطول من المسموح`, { field });
    }
    if (f.required && !value) throw badRequest(`${f.label} مطلوب`, { field });
    if (value) out.push({ key: f.key, label: f.label, value });
  }
  return out;
}
