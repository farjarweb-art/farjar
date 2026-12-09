import { prisma } from '../lib/prisma';
import { effectivePermissions } from '../lib/permissions';
import { notify, type NotifyTarget } from '../services/notifications.service';
import { enqueue } from '../services/outbox';

/** يُرسل التنبيه مرة واحدة فقط لكل مفتاح */
async function once(key: string) {
  try {
    await prisma.sentAlert.create({ data: { key } });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') return false;
    throw e;
  }
}

async function careStaff(): Promise<NotifyTarget[]> {
  const users = await prisma.user.findMany({ where: { active: true }, select: { id: true, role: true, permissions: true } });
  return users.filter((u) => effectivePermissions(u.role, u.permissions).includes('care.manage')).map((u) => ({ type: 'USER' as const, userId: u.id }));
}

const fmt = (d: Date) => d.toLocaleDateString('ar-JO', { timeZone: 'Asia/Amman', day: 'numeric', month: 'long', year: 'numeric' });

/**
 * تنبيهات FARJAR CARE (البند 9/3): قبل الزيارة الدورية، قبل انتهاء الاشتراك/التجديد،
 * دفعة مستحقة، وتأخر زيارة مجدولة — كل تنبيه مرة واحدة، والإرسال الخارجي عبر سجل الإرسال.
 */
export async function runCareAlerts(now = new Date()) {
  const day = 86400000;
  let sent = 0;
  // انتهاء العقود
  await prisma.careContract.updateMany({ where: { status: { in: ['ACTIVE', 'SUSPENDED'] }, endDate: { lt: now } }, data: { status: 'EXPIRED' } });
  const staff = await careStaff();

  const customerTarget = async (customerId: string) => {
    const c = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, email: true, phone: true } });
    return c;
  };
  const tell = async (key: string, customerId: string | null, title: string, body: string, staffBody?: string) => {
    if (!(await once(key))) return;
    sent++;
    if (customerId) {
      const c = await customerTarget(customerId);
      if (c) {
        await notify(prisma, [{ type: 'CUSTOMER', customerId: c.id }], { title, body, link: '/account?tab=care' });
        await enqueue({ key: `${key}:email`, channel: 'email', to: c.email, subject: title, body: `مرحبًا ${c.name}،\n${body}\n\nفريق فرجار` });
        await enqueue({ key: `${key}:wa`, channel: 'whatsapp', to: c.phone, subject: title, body });
      }
    }
    if (staffBody && staff.length) await notify(prisma, staff, { title, body: staffBody, link: '/admin/care' });
  };

  // 1) تذكير قبل الزيارة الدورية (7 أيام)
  const upcoming = await prisma.careVisit.findMany({ where: { status: { in: ['SCHEDULED', 'BOOKED'] }, dueDate: { gte: now, lte: new Date(now.getTime() + 7 * day) }, contract: { status: 'ACTIVE' } }, include: { contract: { select: { number: true, customerId: true } } } });
  for (const v of upcoming) await tell(`care:visit:${v.id}:remind`, v.contract.customerId, 'موعد الصيانة الدورية قريب', `زيارة الصيانة الدورية ضمن اشتراكك ${v.contract.number} موعدها ${fmt(v.dueDate)}. سيتواصل معك فريقنا لتأكيد الوقت.`, `زيارة دورية مستحقة ${fmt(v.dueDate)} — العقد ${v.contract.number}`);

  // 2) تأخر زيارة مجدولة (للإدارة)
  const overdue = await prisma.careVisit.findMany({ where: { status: { in: ['SCHEDULED', 'BOOKED'] }, dueDate: { lt: new Date(now.getTime() - day) }, contract: { status: 'ACTIVE' } }, include: { contract: { select: { number: true } } } });
  for (const v of overdue) await tell(`care:visit:${v.id}:overdue`, null, 'زيارة دورية متأخرة', '', `تأخرت الزيارة الدورية رقم ${v.seq} للعقد ${v.contract.number} (موعدها ${fmt(v.dueDate)})`);

  // 3) قرب انتهاء الاشتراك وموعد التجديد (30 يومًا)
  const expiring = await prisma.careContract.findMany({ where: { status: 'ACTIVE', endDate: { gte: now, lte: new Date(now.getTime() + 30 * day) } }, select: { id: true, number: true, customerId: true, endDate: true } });
  for (const c of expiring) {
    const renewed = await prisma.careContract.findUnique({ where: { renewalOfId: c.id }, select: { id: true } });
    if (renewed) continue;
    await tell(`care:contract:${c.id}:expiry`, c.customerId, 'اشتراكك في FARJAR CARE ينتهي قريبًا', `ينتهي اشتراكك ${c.number} في ${fmt(c.endDate)}. جدّد للحفاظ على الزيارات الدورية وأولوية الخدمة.`, `العقد ${c.number} ينتهي ${fmt(c.endDate)} — موعد التجديد`);
  }

  // 4) دفعة مستحقة على فاتورة اشتراك
  const dueInvoices = await prisma.invoice.findMany({ where: { careContractId: { not: null }, status: { in: ['ISSUED', 'PARTIAL'] }, dueDate: { lt: now } }, select: { id: true, number: true, customerId: true, total: true } });
  for (const i of dueInvoices) await tell(`care:invoice:${i.id}:due`, i.customerId, 'دفعة مستحقة على اشتراكك', `الفاتورة ${i.number} لاشتراك FARJAR CARE مستحقة الدفع.`, `فاتورة اشتراك مستحقة ${i.number}`);

  return { sent };
}

export function startCareAlertsJob() {
  const run = () => runCareAlerts().catch((e) => console.error('care alerts failed', e));
  setTimeout(run, 90_000).unref();
  setInterval(run, 6 * 3600_000).unref();
}
