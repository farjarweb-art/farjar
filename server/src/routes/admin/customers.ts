import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../../lib/audit';
import { asyncHandler, badRequest, conflict, forbidden, notFound, ok } from '../../lib/http';
import { pageArgs, paged, paginationSchema } from '../../lib/pagination';
import { normalizePhone } from '../../lib/phone';
import { prisma } from '../../lib/prisma';
import { isWeakPassword } from '../../validators/common';
import { customerFinance } from '../../services/customer.service';

export const customersRouter = Router();

customersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = paginationSchema.extend({ q: z.string().trim().optional() }).parse(req.query);
    const phone = q.q ? normalizePhone(q.q) : null;
    const where: Prisma.CustomerWhereInput = {
      deletedAt: null,
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              { companyName: { contains: q.q, mode: 'insensitive' } },
              { phone: { contains: phone ?? (q.q.replace(/\D/g, '') || q.q) } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.customer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          phone: true,
          companyName: true,
          createdAt: true,
          lastLoginAt: true,
          _count: {
            select: {
              bookings: { where: { deletedAt: null } },
              orders: { where: { deletedAt: null } },
              corporateRequests: { where: { deletedAt: null } },
            },
          },
        },
        ...pageArgs(q),
      }),
      prisma.customer.count({ where }),
    ]);
    ok(res, paged(items, total, q));
  }),
);

/** السجل الكامل للعميل */
customersRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const c = await prisma.customer.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        bookings: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
        orders: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, include: { items: true } },
        vendor: { select: { id: true, name: true, slug: true, active: true, commissionPercent: true } },
        corporateRequests: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, include: { services: { select: { name: true } } } },
        contracts: { where: { deletedAt: null }, orderBy: { startDate: 'desc' } },
        quoteFiles: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } },
        payments: { where: { deletedAt: null }, orderBy: { paidAt: 'desc' } },
        _count: { select: { bookings: true, orders: true, tenders: true, corporateRequests: true, contracts: true, quoteFiles: true, payments: true, rfqs: true, reviews: true } },
      },
    });
    if (!c) throw notFound('العميل غير موجود');
    const { passwordHash: _p, otpHash: _o, otpExpiresAt: _e, otpAttempts: _a, _count, ...safe } = c;
    // كل سجلات العميل (بما فيها المحذوفة من القوائم) — تحدد طريقة حذف الحساب
    ok(res, { ...safe, recordCounts: _count, hasPassword: Boolean(c.passwordHash), finance: await customerFinance(c.id) });
  }),
);

customersRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2).max(100).optional(),
        email: z
          .union([z.string().trim().toLowerCase().email('بريد غير صالح'), z.literal('')])
          .nullable()
          .optional()
          .transform((v) => (v === undefined ? undefined : v || null)),
        companyName: z.string().trim().max(150).nullable().optional(),
        notes: z.string().max(3000).nullable().optional(),
        resetPassword: z.boolean().optional(),
        /** كلمة مرور مؤقتة يبلّغها الأدمن للعميل (تُنهي جلساته الحالية) */
        tempPassword: z.string().min(8, 'كلمة المرور المؤقتة 8 أحرف على الأقل').max(100).refine((v) => !isWeakPassword(v), 'كلمة المرور سهلة التخمين، اختر كلمة أقوى').optional(),
      })
      .parse(req.body);
    const { resetPassword, tempPassword, ...data } = input;
    if (data.email) {
      const other = await prisma.customer.findUnique({ where: { email: data.email }, select: { id: true } });
      if (other && other.id !== req.params.id) throw conflict('هذا البريد مستخدم لعميل آخر', { field: 'email' });
    }
    const c = await prisma.customer.update({
      where: { id: req.params.id },
      data: {
        ...data,
        ...(resetPassword ? { passwordHash: null } : {}),
        ...(tempPassword ? { passwordHash: await bcrypt.hash(tempPassword, 11) } : {}),
      },
      select: { id: true, name: true, phone: true, email: true, companyName: true, notes: true },
    });
    await audit({ actorId: req.auth!.sub, actorType: 'admin', action: 'update', entity: 'customer', entityId: c.id });
    ok(res, c);
  }),
);

/**
 * حذف حساب العميل نهائيًا من النظام — يستطيع بعدها التسجيل من جديد بنفس الهاتف والبريد.
 * - بدون أي سجلات (حجوزات، طلبات، عقود، دفعات، طلبات عروض أسعار…): يُحذف السجل بالكامل.
 * - له سجلات: تُمسح بياناته الشخصية وبيانات الدخول (الاسم، الهاتف، البريد، كلمة المرور…)
 *   وتبقى الطلبات والحجوزات والدفعات مرتبطة بـ"عميل محذوف" للحسابات والتقارير.
 * في الحالتين: تنتهي جلساته فورًا، وتُحذف إشعاراته وعضويته في فرق الموردين، ويُعلَّق متجره إن كان موردًا.
 */
customersRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const c = await prisma.customer.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        vendor: { select: { id: true, name: true } },
        _count: { select: { bookings: true, orders: true, tenders: true, corporateRequests: true, contracts: true, quoteFiles: true, payments: true, rfqs: true, reviews: true } },
      },
    });
    if (!c) throw notFound('العميل غير موجود');
    const records = Object.values(c._count).reduce((a, b) => a + b, 0);
    const cleanup = async (tx: Prisma.TransactionClient) => {
      await tx.notification.deleteMany({ where: { recipientType: 'CUSTOMER', recipientId: c.id } });
      await tx.emailOtp.deleteMany({ where: { subjectType: 'customer', subjectId: c.id } });
      await tx.loginLock.deleteMany({ where: { key: { in: [c.phone, c.email ?? ''].filter(Boolean) } } });
      await tx.vendorMember.deleteMany({ where: { customerId: c.id } });
      // متجر المورد المملوك: يُفصل ويُعلَّق (منتجاته تختفي من السوق وتبقى طلباته للحسابات)
      if (c.vendor) {
        await tx.vendor.update({ where: { id: c.vendor.id }, data: { customerId: null, active: false, status: 'SUSPENDED', rejectionReason: 'حُذف حساب مالك المتجر' } });
      }
    };
    /**
     * إخفاء الهوية: يحرر الرقم والبريد للتسجيل من جديد، ويبقي الحجوزات والتقارير والفواتير
     * مرتبطة بـ«عميل محذوف». الحذف الكامل يُجرّب فقط إن لم يكن للحساب أي سجل في أي جدول —
     * أي ارتباط (حجز، عقار، طلب زيارة، فاتورة، عميل محتمل…) يمنعه قاعدة البيانات فنُخفي الهوية بدلًا منه.
     */
    const anonymize = (tx: Prisma.TransactionClient) =>
      tx.customer.update({
        where: { id: c.id },
        data: {
          name: 'عميل محذوف',
          // الهاتف فريد: قيمة بديلة تحرر الرقم الحقيقي للتسجيل من جديد
          phone: `deleted:${c.id}`,
          email: null,
          companyName: null,
          passwordHash: null,
          otpHash: null,
          otpExpiresAt: null,
          otpAttempts: 0,
          notes: null,
          emailOptIn: false,
          emailVerifiedAt: null,
          deletedAt: new Date(),
        },
      });
    let mode: 'deleted' | 'anonymized' = 'anonymized';
    if (records === 0) {
      try {
        await prisma.$transaction(async (tx) => {
          await cleanup(tx);
          await tx.customer.delete({ where: { id: c.id } });
        });
        mode = 'deleted';
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2003' || e.code === 'P2014'))) throw e;
      }
    }
    if (mode === 'anonymized') {
      await prisma.$transaction(async (tx) => {
        await cleanup(tx);
        // لا يبقى المحذوف جهة اتصال لها صلاحية على العقارات
        await tx.propertyContact.updateMany({ where: { customerId: c.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await anonymize(tx);
      });
    }
    await audit({
      actorId: req.auth!.sub,
      actorType: 'admin',
      action: 'delete',
      entity: 'customer',
      entityId: c.id,
      meta: { mode, records, vendor: c.vendor?.name ?? null },
    });
    ok(res, { deleted: true, mode, records, vendorSuspended: Boolean(c.vendor) });
  }),
);

/**
 * دمج عميلين مكررين (البند 3/2): كل السجلات المرتبطة تنتقل للعميل المُبقى،
 * والمكرر يُحذف حذفًا ناعمًا مع حفظ نسخته وسبب الدمج في سجل الدمج.
 */
customersRouter.post(
  '/merge',
  asyncHandler(async (req, res) => {
    if (!req.auth!.perms.includes('records.merge')) throw forbidden('دمج السجلات يحتاج صلاحية خاصة');
    const { keepId, mergeId, reason } = z
      .object({ keepId: z.string().max(40), mergeId: z.string().max(40), reason: z.string().trim().min(3, 'اكتب سبب الدمج').max(300) })
      .parse(req.body);
    if (keepId === mergeId) throw badRequest('اختر عميلين مختلفين');
    const [keep, dup] = await Promise.all([
      prisma.customer.findFirst({ where: { id: keepId, deletedAt: null } }),
      prisma.customer.findFirst({ where: { id: mergeId, deletedAt: null }, include: { propertyLinks: true } }),
    ]);
    if (!keep || !dup) throw notFound('العميل غير موجود');
    const move = { where: { customerId: dup.id }, data: { customerId: keep.id } };
    await prisma.$transaction(async (tx) => {
      await tx.serviceRequest.updateMany(move);
      await tx.booking.updateMany(move);
      await tx.order.updateMany(move);
      await tx.corporateRequest.updateMany(move);
      await tx.contract.updateMany(move);
      await tx.tender.updateMany(move);
      await tx.quoteFile.updateMany(move);
      await tx.payment.updateMany(move);
      await tx.rfq.updateMany(move);
      await tx.supplierReview.updateMany(move);
      await tx.couponRedemption.updateMany(move);
      await tx.loyaltyPointsLedger.updateMany(move);
      for (const l of dup.propertyLinks) {
        const exists = await tx.propertyContact.findUnique({ where: { propertyId_customerId: { propertyId: l.propertyId, customerId: keep.id } } });
        if (exists) await tx.propertyContact.update({ where: { id: l.id }, data: { revokedAt: new Date() } });
        else await tx.propertyContact.update({ where: { id: l.id }, data: { customerId: keep.id } });
      }
      // الهاتف والبريد فريدان: يُحرَّران من السجل المدموج
      await tx.customer.update({
        where: { id: dup.id },
        data: { deletedAt: new Date(), phone: `merged:${dup.id}`, email: null, notes: `${dup.notes ?? ''}\n[مدموج في ${keep.id}]`.trim() },
      });
      await tx.mergeLog.create({
        data: { entity: 'customer', keptId: keep.id, mergedId: dup.id, snapshot: { id: dup.id, name: dup.name, phone: dup.phone, email: dup.email, notes: dup.notes }, reason, actorId: req.auth!.sub },
      });
    });
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'merge', entity: 'customer', entityId: keep.id, before: { mergedId: dup.id, phone: dup.phone, name: dup.name }, reason });
    ok(res, { merged: true, keptId: keep.id });
  }),
);
