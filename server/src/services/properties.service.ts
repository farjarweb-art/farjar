import { randomBytes } from 'crypto';
import type { ContactRelation, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { nextRef } from '../lib/refs';

type Db = Prisma.TransactionClient | typeof prisma;

export const RELATION_AR: Record<ContactRelation, string> = {
  OWNER: 'مالك',
  TENANT: 'مستأجر',
  REPRESENTATIVE: 'ممثل عن المالك',
  MANAGER: 'مدير عقار',
  BOOKING_ONLY: 'مفوض بالحجز فقط',
};

/** رمز QR: 24 بايت عشوائية (192 بت) — غير قابل للتخمين ولا يحمل بيانات */
export const newQrToken = () => randomBytes(24).toString('base64url');

export const newPropertyCode = (db: Db) => nextRef(db, 'FP');

/** صفة العميل كما يختارها في الحجز → صفته في ملف العقار */
export function relationFromOwnership(ownership?: string | null): ContactRelation {
  const o = ownership ?? '';
  if (o.includes('مستأجر')) return 'TENANT';
  if (o.includes('وكيل') || o.includes('مدير')) return 'MANAGER';
  if (o.includes('مقاول') || o.includes('مهندس') || o.includes('مشتري')) return 'BOOKING_ONLY';
  return 'OWNER';
}

const norm = (s: string) => s.replace(/[\s،,.\-_/]+/g, ' ').replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim().toLowerCase();

/** المسافة بالأمتار بين نقطتين (هافرساين) */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371e3;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type PropertyInput = {
  title?: string;
  type: string;
  usage?: string;
  city?: string;
  area?: string;
  address?: string;
  lat?: number | null;
  lng?: number | null;
  locationConsent?: boolean;
  sizeSqm?: number | null;
  floors?: number | null;
  ageYears?: number | null;
  ownerName?: string;
  notes?: string;
};

/**
 * يبحث عن عقار مطابق ضمن عقارات العميل قبل إنشاء عقار جديد (منع التكرار):
 * نفس الموقع ضمن 40 مترًا، أو نفس العنوان والمنطقة بعد توحيد الكتابة.
 */
export async function findMatchingProperty(db: Db, customerId: string, p: PropertyInput) {
  const links = await db.propertyContact.findMany({
    where: { customerId, revokedAt: null, property: { status: 'ACTIVE' } },
    include: { property: true },
  });
  for (const { property: x } of links) {
    if (p.lat != null && p.lng != null && x.lat != null && x.lng != null && distanceM({ lat: p.lat, lng: p.lng }, { lat: x.lat, lng: x.lng }) <= 40) return x;
    if (p.address && x.address && norm(p.address) === norm(x.address) && norm(p.area ?? '') === norm(x.area)) return x;
  }
  return null;
}

export async function createProperty(db: Db, p: PropertyInput, owner?: { customerId: string; relation: ContactRelation }, createdById?: string | null) {
  const code = await newPropertyCode(db);
  return db.property.create({
    data: {
      code,
      title: p.title?.trim() || `${p.type}${p.area ? ` — ${p.area}` : ''}`,
      type: p.type,
      usage: p.usage ?? '',
      city: p.city ?? '',
      area: p.area ?? '',
      address: p.address ?? '',
      lat: p.lat ?? null,
      lng: p.lng ?? null,
      locationConsent: p.locationConsent ?? (p.lat != null),
      sizeSqm: p.sizeSqm ?? null,
      floors: p.floors ?? null,
      ageYears: p.ageYears ?? null,
      ownerName: p.ownerName ?? '',
      notes: p.notes ?? '',
      qrToken: newQrToken(),
      createdById: createdById ?? null,
      ...(owner
        ? { contacts: { create: { customerId: owner.customerId, relation: owner.relation, isPrimary: true } } }
        : {}),
    },
  });
}

/** يربط الطلب بعقار موجود للعميل أو ينشئ ملفًا جديدًا (لا يُنشأ عقار مكرر) */
export async function propertyForBooking(db: Db, customerId: string, p: PropertyInput, ownership?: string | null) {
  const found = await findMatchingProperty(db, customerId, p);
  if (found) return found;
  return createProperty(db, p, { customerId, relation: relationFromOwnership(ownership) });
}

export type PropertyNeed = 'view' | 'book' | 'reports' | 'quotes';

/** هل يحق للعميل الوصول لهذا العقار؟ لا يكفي معرفة رقمه أو رابطه (البند 22/12) */
export async function customerPropertyAccess(customerId: string, propertyId: string, need: PropertyNeed = 'view') {
  const link = await prisma.propertyContact.findUnique({ where: { propertyId_customerId: { propertyId, customerId } } });
  if (!link || link.revokedAt) return null;
  if (need === 'book' && !link.canBook) return null;
  if (need === 'reports' && !link.canViewReports) return null;
  if (need === 'quotes' && !link.canApproveQuotes) return null;
  return link;
}
