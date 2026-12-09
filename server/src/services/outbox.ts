import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { emailReady, sendTransactional } from './email.service';
import { sendWhatsApp } from './whatsapp.service';

/**
 * سجل إرسال الإشعارات الخارجية (البند 14/3):
 * - كل رسالة بمفتاح فريد ⇒ لا تُرسل مرتين حتى لو طُلبت مرتين.
 * - تُسجل الحالة (مرسلة، فاشلة، متجاوزة لعدم الربط) وعدد المحاولات وآخر خطأ.
 * - إعادة المحاولة للفاشلة بتباعد متزايد حتى 5 محاولات.
 */
export type OutboxChannel = 'email' | 'whatsapp' | 'sms';
const MAX_ATTEMPTS = 5;

export async function enqueue(m: { key: string; channel: OutboxChannel; to: string | null | undefined; subject?: string; body: string; marketing?: boolean }) {
  if (!m.to) return null;
  try {
    return await prisma.notificationDelivery.create({ data: { key: m.key, channel: m.channel, to: m.to, subject: m.subject ?? '', body: m.body, marketing: m.marketing ?? false } });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return null; // أُرسلت أو أُدرجت مسبقًا
    throw e;
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function deliver(d: { channel: string; to: string; subject: string; body: string }): Promise<'SENT' | 'SKIPPED'> {
  if (d.channel === 'email') {
    if (!emailReady()) return 'SKIPPED';
    await sendTransactional(d.to, { subject: d.subject, text: d.body, html: `<div dir="rtl" style="font-family:Tahoma,Arial;line-height:1.8">${esc(d.body).replace(/\n/g, '<br>')}</div>` }, 'notification');
    return 'SENT';
  }
  if (d.channel === 'whatsapp') {
    // يُرسل آليًا فقط عبر WhatsApp Business API الرسمي
    if (!env.waCloudEnabled) return 'SKIPPED';
    const r = await sendWhatsApp(d.to, `${d.subject ? `${d.subject}\n` : ''}${d.body}`, { entityType: 'notification' });
    if (!r.sent) throw new Error('تعذر الإرسال عبر واتساب');
    return 'SENT';
  }
  return 'SKIPPED'; // SMS غير مربوطة بعد
}

/** يعالج الرسائل المستحقة (المعلقة والفاشلة التي حان موعد إعادة محاولتها) */
export async function processOutbox(now = new Date()) {
  const due = await prisma.notificationDelivery.findMany({ where: { status: { in: ['PENDING', 'FAILED'] }, attempts: { lt: MAX_ATTEMPTS }, nextTryAt: { lte: now } }, orderBy: { createdAt: 'asc' }, take: 50 });
  let sent = 0;
  for (const d of due) {
    // حجز الرسالة لمعالج واحد (منع الإرسال المزدوج من عمليتين متزامنتين)
    const claim = await prisma.notificationDelivery.updateMany({ where: { id: d.id, attempts: d.attempts, status: d.status }, data: { attempts: { increment: 1 } } });
    if (!claim.count) continue;
    try {
      const status = await deliver(d);
      await prisma.notificationDelivery.update({ where: { id: d.id }, data: { status, sentAt: status === 'SENT' ? new Date() : null, lastError: null } });
      if (status === 'SENT') sent++;
    } catch (e) {
      const attempts = d.attempts + 1;
      await prisma.notificationDelivery.update({
        where: { id: d.id },
        data: { status: 'FAILED', lastError: String((e as Error)?.message ?? e).slice(0, 500), nextTryAt: new Date(now.getTime() + Math.min(2 ** attempts, 60) * 60_000) },
      });
    }
  }
  return { processed: due.length, sent };
}

export function startOutboxJob() {
  const run = () => processOutbox().catch((e) => console.error('outbox failed', e));
  setTimeout(run, 30_000).unref();
  setInterval(run, 5 * 60_000).unref();
}
