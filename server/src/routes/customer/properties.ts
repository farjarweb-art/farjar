import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, forbidden, notFound, ok } from '../../lib/http';
import { prisma } from '../../lib/prisma';
import { requireCustomer } from '../../middleware/auth';
import { RELATION_AR, createProperty, customerPropertyAccess } from '../../services/properties.service';
import { SR_STATUS_AR } from '../../services/siteServices.service';

/**
 * عقارات العميل (FARJAR OS): أكثر من عقار للحساب الواحد، ولكل عقار ملف وسجل.
 * لا يصل العميل لعقار غير مرتبط بحسابه حتى لو عرف رقمه أو رابطه.
 */
export const customerPropertiesRouter = Router();
customerPropertiesRouter.use(requireCustomer);

const num = z.coerce.number().finite();
const input = z.object({
  title: z.string().trim().max(160).optional(),
  type: z.string().trim().min(2, 'اختر نوع العقار').max(60),
  usage: z.string().trim().max(60).default(''),
  city: z.string().trim().max(60).default(''),
  area: z.string().trim().max(120).default(''),
  address: z.string().trim().max(400).default(''),
  lat: num.min(-90).max(90).nullable().optional(),
  lng: num.min(-180).max(180).nullable().optional(),
  locationConsent: z.boolean().default(false),
  sizeSqm: num.min(0).max(1_000_000).nullable().optional(),
  floors: z.coerce.number().int().min(0).max(200).nullable().optional(),
  ageYears: z.coerce.number().int().min(0).max(300).nullable().optional(),
  notes: z.string().trim().max(2000).default(''),
  relation: z.enum(['OWNER', 'TENANT', 'REPRESENTATIVE', 'MANAGER', 'BOOKING_ONLY']).default('OWNER'),
});

customerPropertiesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const links = await prisma.propertyContact.findMany({
      where: { customerId: req.auth!.sub, revokedAt: null, property: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'desc' },
      include: { property: { select: { id: true, code: true, title: true, type: true, area: true, address: true, lastVisitAt: true, _count: { select: { serviceRequests: true } } } } },
    });
    ok(res, links.map((l) => ({ ...l.property, relation: l.relation, relationLabel: RELATION_AR[l.relation], canBook: l.canBook, canViewReports: l.canViewReports, canApproveQuotes: l.canApproveQuotes })));
  }),
);

customerPropertiesRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const { relation, ...p } = input.parse(req.body);
    // الموقع الجغرافي يُحفظ فقط بموافقة العميل
    const data = p.locationConsent ? p : { ...p, lat: null, lng: null };
    const created = await createProperty(prisma, data, { customerId: req.auth!.sub, relation });
    await audit({ actorType: 'customer', actorId: req.auth!.sub, action: 'create', entity: 'property', entityId: created.id });
    ok(res, { id: created.id, code: created.code }, 201);
  }),
);

/** فتح ملف العقار برمز QR (بعد تسجيل الدخول) */
customerPropertiesRouter.get(
  '/by-qr/:token',
  asyncHandler(async (req, res) => {
    const p = await prisma.property.findUnique({ where: { qrToken: req.params.token }, select: { id: true } });
    const link = p ? await customerPropertyAccess(req.auth!.sub, p.id) : null;
    if (!p || !link) throw notFound('العقار غير موجود في حسابك');
    await prisma.propertyAccessLog.create({ data: { propertyId: p.id, via: 'qr', actorType: 'customer', actorId: req.auth!.sub, ip: clientIp(req) } });
    ok(res, { id: p.id });
  }),
);

customerPropertiesRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const link = await customerPropertyAccess(req.auth!.sub, req.params.id);
    if (!link) throw notFound('العقار غير موجود');
    const p = await prisma.property.findUniqueOrThrow({
      where: { id: req.params.id },
      select: {
        id: true, code: true, title: true, type: true, usage: true, city: true, area: true, address: true, lat: true, lng: true, sizeSqm: true, floors: true, ageYears: true, notes: true, lastVisitAt: true, createdAt: true, qrToken: true,
        serviceRequests: {
          where: { deletedAt: null },
          orderBy: { scheduledAt: 'desc' },
          select: {
            id: true, number: true, status: true, statusReason: true, scheduledAt: true, services: true, total: true, finalTotal: true,
            report: { select: { published: true, publishedAt: true } },
            quotes: { where: { status: { not: 'DRAFT' } }, select: { id: true, number: true, title: true, total: true, status: true } },
          },
        },
      },
    });
    const visits = p.serviceRequests.map((r) => ({
      ...r,
      statusLabel: SR_STATUS_AR[r.status],
      report: link.canViewReports && r.report?.published ? r.report : null,
      quotes: link.canApproveQuotes ? r.quotes : [],
    }));
    // رمز QR للعقار يظهر للمالك ومدير العقار والممثل فقط (يعرضه للفني عند الزيارة)
    const { qrToken, ...rest } = p;
    const showQr = ['OWNER', 'MANAGER', 'REPRESENTATIVE'].includes(link.relation);
    ok(res, { ...rest, qrToken: showQr ? qrToken : null, serviceRequests: visits, relation: link.relation, relationLabel: RELATION_AR[link.relation], canBook: link.canBook, canViewReports: link.canViewReports, canApproveQuotes: link.canApproveQuotes });
  }),
);

/** تعديل بيانات العقار المسموح بها: للمالك ومدير العقار فقط */
customerPropertiesRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const link = await customerPropertyAccess(req.auth!.sub, req.params.id);
    if (!link) throw notFound('العقار غير موجود');
    if (!['OWNER', 'MANAGER'].includes(link.relation)) throw forbidden('تعديل بيانات العقار للمالك أو مدير العقار فقط');
    const data = input.pick({ title: true, usage: true, sizeSqm: true, floors: true, ageYears: true, notes: true }).partial().parse(req.body);
    const before = await prisma.property.findUniqueOrThrow({ where: { id: req.params.id } });
    const updated = await prisma.property.update({ where: { id: before.id }, data });
    await audit({ actorType: 'customer', actorId: req.auth!.sub, action: 'update', entity: 'property', entityId: before.id, after: data });
    ok(res, { id: updated.id });
  }),
);
