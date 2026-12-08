import type { PrismaClient } from '@prisma/client';
import { propertyForBooking } from '../src/services/properties.service';

/**
 * ترحيل البيانات الحالية إلى FARJAR OS (مرة واحدة): كل طلب معاينة قديم يُربط بملف عقار للعميل،
 * مع مطابقة العناوين والمواقع المتكررة للعميل نفسه (لا يُنشأ عقار مكرر).
 */
export async function backfillProperties(prisma: PrismaClient) {
  const marker = 'os_backfill_properties_v1';
  if (await prisma.counter.findUnique({ where: { key: marker } })) return;
  const rows = await prisma.serviceRequest.findMany({ where: { propertyId: null }, orderBy: { createdAt: 'asc' } });
  for (const r of rows) {
    await prisma.$transaction(async (tx) => {
      const p = await propertyForBooking(tx, r.customerId, { type: r.propertyType, area: r.area, address: r.address, lat: r.lat, lng: r.lng, locationConsent: r.lat != null }, r.ownership);
      await tx.serviceRequest.update({ where: { id: r.id }, data: { propertyId: p.id } });
      if (!p.lastVisitAt || p.lastVisitAt < r.scheduledAt) await tx.property.update({ where: { id: p.id }, data: { lastVisitAt: r.scheduledAt } });
    });
  }
  await prisma.counter.create({ data: { key: marker, value: rows.length } });
  if (rows.length) console.log(`✓ ربط ${rows.length} طلب معاينة بملفات العقارات`);
}
