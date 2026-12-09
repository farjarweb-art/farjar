import type { LeadSource, LeadStage, Prisma } from '@prisma/client';
import { normalizePhone } from '../lib/phone';
import { prisma } from '../lib/prisma';
import { nextRef } from '../lib/refs';

type Db = Prisma.TransactionClient | typeof prisma;

export const STAGE_ORDER: LeadStage[] = ['NEW', 'CONTACTED', 'INTERESTED', 'INFO_REQUESTED', 'QUOTE_REQUESTED', 'VISIT_BOOKED', 'PROPOSAL_SENT', 'AWAITING_DECISION', 'WON', 'LOST'];
export const STAGE_AR: Record<LeadStage, string> = {
  NEW: 'عميل محتمل جديد',
  CONTACTED: 'تم التواصل',
  INTERESTED: 'مهتم',
  INFO_REQUESTED: 'طلب معلومات',
  QUOTE_REQUESTED: 'طلب عرض سعر',
  VISIT_BOOKED: 'حجز زيارة',
  PROPOSAL_SENT: 'تم تقديم العرض',
  AWAITING_DECISION: 'بانتظار القرار',
  WON: 'تم البيع',
  LOST: 'لم تتم الصفقة',
};
export const SOURCE_AR: Record<LeadSource, string> = {
  WEBSITE: 'الموقع',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  GOOGLE: 'Google',
  WHATSAPP: 'WhatsApp',
  REFERRAL: 'إحالة',
  WALK_IN: 'زيارة مباشرة',
  PAID_CAMPAIGN: 'حملة مدفوعة',
  PARTNERSHIP: 'شراكة',
  OTHER: 'أخرى',
};
export const LOST_AR = { PRICE: 'السعر', TIMING: 'التوقيت', NO_NEED: 'عدم الحاجة', COMPETITOR: 'اختار منافسًا', NOT_FEASIBLE: 'تعذر تنفيذ الخدمة', NO_RESPONSE: 'لم يرد', OTHER: 'أخرى' } as const;

/** مصدر العميل من معلمات UTM (أو من حقل المصدر) */
export function sourceFromUtm(utm?: Record<string, string> | null, fallback?: string | null): LeadSource {
  const s = `${utm?.utm_source ?? utm?.source ?? fallback ?? ''}`.toLowerCase();
  const medium = `${utm?.utm_medium ?? ''}`.toLowerCase();
  if (/insta|\big\b/.test(s)) return 'INSTAGRAM';
  if (/face|\bfb\b|meta/.test(s)) return 'FACEBOOK';
  if (/tiktok|\btt\b/.test(s)) return 'TIKTOK';
  if (/google|gads|adwords/.test(s)) return 'GOOGLE';
  if (/whats|\bwa\b/.test(s)) return 'WHATSAPP';
  if (/refer|friend/.test(s)) return 'REFERRAL';
  if (/partner/.test(s)) return 'PARTNERSHIP';
  if (/cpc|paid|ppc|ads?$/.test(medium)) return 'PAID_CAMPAIGN';
  return 'WEBSITE';
}

const open = { stage: { notIn: ['WON', 'LOST'] as LeadStage[] } };
const rank = (s: LeadStage) => STAGE_ORDER.indexOf(s);

/**
 * التقاط عميل محتمل تلقائيًا (حجز، طلب اشتراك، تواصل): يطابق بالهاتف المفتوح لتجنب التكرار،
 * ويتقدم بالمرحلة للأمام فقط.
 */
export async function captureLead(
  db: Db,
  input: { name: string; phone: string; email?: string | null; source?: LeadSource; utm?: Record<string, string> | null; serviceInterest?: string; area?: string; customerId?: string | null; serviceRequestId?: string | null; stage: LeadStage; note?: string; expectedValue?: number },
) {
  const phone = normalizePhone(input.phone) ?? input.phone;
  const campaignCode = input.utm?.utm_campaign;
  const campaign = campaignCode ? await db.campaign.findUnique({ where: { code: campaignCode } }) : null;
  const existing = await db.lead.findFirst({ where: { ...open, OR: [{ phone }, ...(input.customerId ? [{ customerId: input.customerId }] : [])] }, orderBy: { createdAt: 'desc' } });
  if (existing) {
    const forward = rank(input.stage) > rank(existing.stage);
    await db.lead.update({
      where: { id: existing.id },
      data: {
        ...(forward ? { stage: input.stage } : {}),
        customerId: existing.customerId ?? input.customerId ?? null,
        serviceRequestId: input.serviceRequestId ?? existing.serviceRequestId,
        campaignId: existing.campaignId ?? campaign?.id ?? null,
        ...(input.expectedValue ? { expectedValue: input.expectedValue } : {}),
      },
    });
    await db.leadActivity.create({ data: { leadId: existing.id, kind: 'SYSTEM', text: input.note ?? '', ...(forward ? { fromStage: existing.stage, toStage: input.stage } : {}) } });
    return existing.id;
  }
  const lead = await db.lead.create({
    data: {
      code: await nextRef(db, 'LD'),
      name: input.name,
      phone,
      email: input.email ?? '',
      source: input.source ?? (campaign?.source ?? sourceFromUtm(input.utm)),
      campaignId: campaign?.id ?? null,
      utm: input.utm ?? undefined,
      serviceInterest: input.serviceInterest ?? '',
      area: input.area ?? '',
      stage: input.stage,
      customerId: input.customerId ?? null,
      serviceRequestId: input.serviceRequestId ?? null,
      expectedValue: input.expectedValue ?? 0,
      ...(input.stage === 'WON' ? { wonAt: new Date() } : {}),
    },
  });
  await db.leadActivity.create({ data: { leadId: lead.id, kind: 'SYSTEM', text: input.note ?? 'أُنشئ تلقائيًا', toStage: input.stage } });
  return lead.id;
}

/** تقدم مرحلة العميل المحتمل المفتوح لعميل (عرض مرسل، موافقة…) */
export async function advanceLeadForCustomer(customerId: string, stage: LeadStage, note: string, value?: number) {
  try {
    const lead = await prisma.lead.findFirst({ where: { customerId, ...open }, orderBy: { createdAt: 'desc' } });
    if (!lead || rank(stage) <= rank(lead.stage)) return;
    await prisma.lead.update({ where: { id: lead.id }, data: { stage, ...(stage === 'WON' ? { wonAt: new Date() } : {}), ...(value ? { expectedValue: value } : {}) } });
    await prisma.leadActivity.create({ data: { leadId: lead.id, kind: 'SYSTEM', text: note, fromStage: lead.stage, toStage: stage } });
  } catch (e) {
    console.error('lead advance failed', e);
  }
}
