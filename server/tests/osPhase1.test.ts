import request from 'supertest';
import bcrypt from 'bcryptjs';
import { seedServices } from '../prisma/seedServices';
import { base32Decode, hotp } from '../src/lib/totp';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة الأولى (البند 27: العميل والعقار، الصلاحيات، الأعطال) */
let admin: Awaited<ReturnType<typeof createAdmin>>;
let ctx: { serviceId: string; zoneId: string; problemId: string };

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  admin = await createAdmin();
  const cat = (await request(app).get('/api/v1/site-services')).body.data;
  const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
  const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
  ctx = { serviceId: basic.id, zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemId: detail.service.problems[0].id };
});
afterAll(() => prisma.$disconnect());

const book = (agent: ReturnType<typeof request.agent>, extra: Record<string, unknown>, day = 2, time = '09:00') =>
  agent.post('/api/v1/site-services/requests').send({
    serviceIds: [ctx.serviceId], zoneId: ctx.zoneId, problemIds: [ctx.problemId], deviceIds: [], requestType: 'INSPECTION_REPORT',
    name: 'عميل', phone: '0791111111', phone2: '0781111111', clientType: 'INDIVIDUAL', propertyType: 'شقة سكنية',
    area: 'صويلح', address: 'شارع الجامعة 10', lat: 31.95, lng: 35.9, description: 'رطوبة في السقف', date: nextWorkingDate(2, day), time,
    expectedTotal: 50, acceptTerms: true, ...extra,
  });

const totpNow = (secret: string) => hotp(base32Decode(secret), Math.floor(Date.now() / 30_000));

describe('المتجر الإلكتروني ملغى', () => {
  it('الواجهات العامة للمتجر والسوق متوقفة عند إيقاف الميزة', async () => {
    process.env.FEATURE_STORE = 'false';
    try {
      expect((await request(app).get('/api/v1/store/products')).status).toBe(410);
      expect((await request(app).get('/api/v1/market/plans')).status).toBe(410);
      // الخدمات والحجز تعمل
      expect((await request(app).get('/api/v1/site-services')).status).toBe(200);
    } finally {
      process.env.FEATURE_STORE = 'true';
    }
  });
});

describe('العميل والعقار', () => {
  let a: ReturnType<typeof request.agent>;
  let b: ReturnType<typeof request.agent>;
  let propA: string;
  let propB: string;

  it('العميل يضيف عقارين، ولكل عقار حجزه وسجله المستقل', async () => {
    a = await createCustomer({ name: 'سامي', phone: '0791111111' });
    const p1 = await a.post('/api/v1/account/properties').send({ type: 'شقة', title: 'شقة عبدون', area: 'عبدون', address: 'شارع 1', relation: 'OWNER' });
    const p2 = await a.post('/api/v1/account/properties').send({ type: 'فيلا', title: 'فيلا دابوق', area: 'دابوق', address: 'شارع 2', relation: 'TENANT' });
    expect(p1.status).toBe(201);
    expect(p1.body.data.code).toMatch(/^FP-\d{4}-\d{5}$/);
    propA = p1.body.data.id;
    propB = p2.body.data.id;
    expect((await book(a, { propertyId: propA })).status).toBe(201);
    expect((await book(a, { propertyId: propB }, 3)).status).toBe(201);
    const fa = (await a.get(`/api/v1/account/properties/${propA}`)).body.data;
    const fb = (await a.get(`/api/v1/account/properties/${propB}`)).body.data;
    expect(fa.serviceRequests).toHaveLength(1);
    expect(fb.serviceRequests).toHaveLength(1);
    expect(fa.serviceRequests[0].id).not.toBe(fb.serviceRequests[0].id);
    expect(fb.relation).toBe('TENANT');
  });

  it('الحجز بدون اختيار عقار يطابق العقار الموجود بنفس الموقع ولا ينشئ مكررًا', async () => {
    const r1 = await book(a, {}, 4);
    const r2 = await book(a, { address: 'شارع الجامعة  10 ' }, 5);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const [x, y] = await Promise.all([
      prisma.serviceRequest.findUniqueOrThrow({ where: { id: r1.body.data.id } }),
      prisma.serviceRequest.findUniqueOrThrow({ where: { id: r2.body.data.id } }),
    ]);
    expect(x.propertyId).toBeTruthy();
    expect(x.propertyId).toBe(y.propertyId);
    expect((await a.get('/api/v1/account/properties')).body.data).toHaveLength(3);
  });

  it('العميل لا يصل لعقار غير مرتبط بحسابه حتى لو عرف رقمه أو رمز QR', async () => {
    b = await createCustomer({ name: 'رنا', phone: '0792222222' });
    expect((await b.get(`/api/v1/account/properties/${propA}`)).status).toBe(404);
    const token = (await prisma.property.findUniqueOrThrow({ where: { id: propA } })).qrToken;
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect((await b.get(`/api/v1/account/properties/by-qr/${token}`)).status).toBe(404);
    expect((await a.get(`/api/v1/account/properties/by-qr/${token}`)).body.data.id).toBe(propA);
    // الحجز على عقار غيره مرفوض
    expect((await book(b, { propertyId: propA, phone: '0792222222' }, 9, '13:00')).status).toBe(400);
  });

  it('الإدارة تضيف جهة اتصال بصفة "مفوض بالحجز فقط" فلا يرى التقارير', async () => {
    const res = await admin.put(`/api/v1/admin/properties/${propA}/contacts`).send({ phone: '0792222222', relation: 'BOOKING_ONLY' });
    expect(res.status).toBe(200);
    const f = (await b.get(`/api/v1/account/properties/${propA}`)).body.data;
    expect(f.canViewReports).toBe(false);
    expect(f.canApproveQuotes).toBe(false);
    expect(f.serviceRequests.every((r: { report: unknown; quotes: unknown[] }) => r.report === null && r.quotes.length === 0)).toBe(true);
    // المفوض لا يعدّل بيانات العقار
    expect((await b.patch(`/api/v1/account/properties/${propA}`).send({ notes: 'x' })).status).toBe(403);
  });

  it('ملف العقار في الإدارة: السجل التاريخي، وتعديل موثق في سجل التدقيق، وتجديد QR يلغي القديم', async () => {
    const f = (await admin.get(`/api/v1/admin/properties/${propA}`)).body.data;
    expect(f.timeline.length).toBeGreaterThan(0);
    expect(f.contacts).toHaveLength(2);
    expect((await admin.patch(`/api/v1/admin/properties/${propA}`).send({ sizeSqm: 180, reason: 'قياس ميداني' })).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: 'property', entityId: propA, action: 'update' } });
    expect(log.before).toEqual({ sizeSqm: null });
    expect(log.after).toEqual({ sizeSqm: 180 });
    expect(log.reason).toBe('قياس ميداني');
    const old = (await prisma.property.findUniqueOrThrow({ where: { id: propA } })).qrToken;
    await admin.post(`/api/v1/admin/properties/${propA}/qr/rotate`);
    expect((await a.get(`/api/v1/account/properties/by-qr/${old}`)).status).toBe(404);
    expect((await admin.get(`/api/v1/admin/properties/by-qr/${old}`)).status).toBe(404);
  });

  it('أرشفة العقار بدل حذفه، مع سبب إلزامي', async () => {
    expect((await admin.post(`/api/v1/admin/properties/${propB}/archive`).send({})).status).toBe(400);
    expect((await admin.post(`/api/v1/admin/properties/${propB}/archive`).send({ reason: 'بيع العقار' })).status).toBe(200);
    expect((await a.get('/api/v1/account/properties')).body.data.some((p: { id: string }) => p.id === propB)).toBe(false);
    expect(await prisma.property.findUnique({ where: { id: propB } })).not.toBeNull();
  });

  it('دمج عميلين مكررين ينقل الزيارات والعقارات ويحفظ سجل الدمج', async () => {
    const dupAgent = await createCustomer({ name: 'سامي (حساب ثاني)', phone: '0793333333' });
    expect((await book(dupAgent, { phone: '0793333333', address: 'جبل الحسين', area: 'جبل الحسين', lat: 31.97, lng: 35.92 }, 6)).status).toBe(201);
    const keep = await prisma.customer.findFirstOrThrow({ where: { name: 'سامي' } });
    const dup = await prisma.customer.findFirstOrThrow({ where: { name: 'سامي (حساب ثاني)' } });
    expect((await admin.post('/api/v1/admin/customers/merge').send({ keepId: keep.id, mergeId: dup.id })).status).toBe(400);
    const res = await admin.post('/api/v1/admin/customers/merge').send({ keepId: keep.id, mergeId: dup.id, reason: 'نفس الشخص' });
    expect(res.status).toBe(200);
    expect(await prisma.serviceRequest.count({ where: { customerId: dup.id } })).toBe(0);
    expect(await prisma.propertyContact.count({ where: { customerId: keep.id, revokedAt: null } })).toBeGreaterThanOrEqual(3);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: dup.id } })).deletedAt).not.toBeNull();
    expect(await prisma.mergeLog.count({ where: { entity: 'customer', keptId: keep.id } })).toBe(1);
  });
});

describe('دورة الحجز والتوزيع', () => {
  it('الإلغاء والتأجيل يتطلبان سببًا، وتعارض موعد الفني يُنبّه قبل الحفظ', async () => {
    const c = await createCustomer({ name: 'هالة', phone: '0794444444' });
    const r1 = (await book(c, { phone: '0794444444', address: 'خلدا 1', area: 'خلدا', lat: 31.99, lng: 35.85 }, 7, '09:00')).body.data.id;
    const r2 = (await book(c, { phone: '0794444444', address: 'خلدا 2', area: 'خلدا', lat: 31.995, lng: 35.86 }, 7, '11:00')).body.data.id;
    expect((await admin.patch(`/api/v1/admin/service-requests/${r1}`).send({ status: 'POSTPONED' })).status).toBe(400);
    const tech = await prisma.technician.create({ data: { name: 'فني', phone: '0790000009' } });
    expect((await admin.patch(`/api/v1/admin/service-requests/${r1}`).send({ technicianId: tech.id })).status).toBe(200);
    const sameSlot = { technicianId: tech.id, date: nextWorkingDate(2, 7), time: '09:00' };
    const clash = await admin.patch(`/api/v1/admin/service-requests/${r2}`).send(sameSlot);
    expect(clash.status).toBe(409);
    expect(clash.body.error.details.code).toBe('TECH_CONFLICT');
    expect((await admin.patch(`/api/v1/admin/service-requests/${r2}`).send({ ...sameSlot, allowConflict: true })).status).toBe(200);
    const ok = await admin.patch(`/api/v1/admin/service-requests/${r2}`).send({ status: 'POSTPONED', note: 'طلب العميل التأجيل' });
    expect(ok.status).toBe(200);
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r2 } })).statusReason).toBe('طلب العميل التأجيل');
  });
});

describe('الصلاحيات والأمان', () => {
  it('الدور الوظيفي "فني" يأخذ صلاحياته فقط وله سجل فني مرتبط، ولا يرى بيانات العملاء في البحث', async () => {
    const res = await admin.post('/api/v1/admin/users').send({ name: 'مفتش', username: 'inspector1', role: 'STAFF', jobRole: 'TECHNICIAN', password: 'Strong#Pass2026' });
    expect(res.status).toBe(201);
    expect(res.body.data.permissions).toEqual(['reports.fill']);
    expect(await prisma.technician.count({ where: { userId: res.body.data.id } })).toBe(1);
    const tech = request.agent(app);
    expect((await tech.post('/api/v1/auth/admin/login').send({ email: 'inspector1', password: 'Strong#Pass2026' })).status).toBe(200);
    expect((await tech.get('/api/v1/admin/customers')).status).toBe(403);
    expect((await tech.get('/api/v1/admin/properties')).status).toBe(403);
    const s = await tech.get('/api/v1/admin/search').query({ q: 'سامي' });
    expect(s.status).toBe(200);
    expect(s.body.data).toEqual([]);
    expect((await admin.get('/api/v1/admin/search').query({ q: 'سامي' })).body.data.some((h: { kind: string }) => h.kind === 'customer')).toBe(true);
    // الحساب الموقوف يفقد جلسته فورًا
    await admin.patch(`/api/v1/admin/users/${res.body.data.id}`).send({ active: false });
    expect((await tech.get('/api/v1/admin/search').query({ q: 'سامي' })).status).toBe(401);
  });

  it('لا يمنح المستخدم نفسه صلاحيات أعلى', async () => {
    const u = await prisma.user.create({ data: { name: 'محاسب', username: 'acc1', role: 'STAFF', jobRole: 'ACCOUNTANT', permissions: ['users.manage'], passwordHash: await bcrypt.hash('Strong#Pass2026', 4) } });
    // users.manage لا تُمنح لغير الـ Super Admin أصلًا
    const agent = request.agent(app);
    await agent.post('/api/v1/auth/admin/login').send({ email: 'acc1', password: 'Strong#Pass2026' });
    expect((await agent.patch(`/api/v1/admin/users/${u.id}`).send({ permissions: ['users.manage'] })).status).toBe(403);
  });

  it('المصادقة الثنائية: بعد التفعيل لا يكفي كلمة المرور للدخول', async () => {
    const setup = await admin.post('/api/v1/auth/admin/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.data.otpauth).toContain('otpauth://totp/');
    expect((await admin.post('/api/v1/auth/admin/mfa/enable').send({ code: '000000' })).status).toBe(400);
    expect((await admin.post('/api/v1/auth/admin/mfa/enable').send({ code: totpNow(setup.body.data.secret) })).status).toBe(200);
    const stored = await prisma.user.findFirstOrThrow({ where: { email: 'admin@test.jo' } });
    expect(stored.mfaSecret).not.toContain(setup.body.data.secret);
    const fresh = request.agent(app);
    const noOtp = await fresh.post('/api/v1/auth/admin/login').send({ email: 'admin@test.jo', password: 'Admin@12345' });
    expect(noOtp.status).toBe(401);
    expect(noOtp.body.error.code).toBe('MFA_REQUIRED');
    expect((await fresh.post('/api/v1/auth/admin/login').send({ email: 'admin@test.jo', password: 'Admin@12345', otp: '123456' })).status).toBe(401);
    expect((await fresh.post('/api/v1/auth/admin/login').send({ email: 'admin@test.jo', password: 'Admin@12345', otp: totpNow(setup.body.data.secret) })).status).toBe(200);
    await prisma.user.update({ where: { id: stored.id }, data: { mfaEnabledAt: null, mfaSecret: null } });
  });

  it('تصدير كل البيانات للمالك فقط ولا يتضمن كلمات المرور', async () => {
    const res = await admin.get('/api/v1/admin/system/export');
    expect(res.status).toBe(200);
    const body = JSON.parse(res.text);
    expect(body.tables.Property.length).toBeGreaterThan(0);
    expect(JSON.stringify(body.tables.User)).not.toContain('$2');
    expect(await prisma.auditLog.count({ where: { action: 'export_all' } })).toBe(1);
  });
});

describe('إدارة المحتوى', () => {
  it('المدير يضيف سؤالًا شائعًا وإعلانًا محدد المدة ويظهر النشط فقط للزوار', async () => {
    expect((await admin.post('/api/v1/admin/content').send({ kind: 'FAQ', slug: 'how-long', title: 'كم يستغرق الفحص؟', body: 'من ساعة إلى ثلاث ساعات' })).status).toBe(201);
    expect(
      (await admin.post('/api/v1/admin/content').send({ kind: 'ANNOUNCEMENT', slug: 'old-offer', title: 'عرض منتهي', endsAt: '2020-01-01T00:00:00Z' })).status,
    ).toBe(201);
    const pub = (await request(app).get('/api/v1/site/content')).body.data;
    expect(pub.map((x: { slug: string }) => x.slug)).toEqual(['how-long']);
  });
});

describe('ترحيل البيانات الحالية', () => {
  it('الطلبات القديمة بلا عقار تُربط بملفات عقارات دون تكرار، ومرة واحدة فقط', async () => {
    const { backfillProperties } = await import('../prisma/backfillProperties');
    const c = await createCustomer({ name: 'قديم', phone: '0795555555' });
    void c;
    const customer = await prisma.customer.findFirstOrThrow({ where: { name: 'قديم' } });
    const base = await prisma.serviceRequest.findFirstOrThrow();
    const make = (ref: string) =>
      prisma.serviceRequest.create({
        data: {
          ...base, id: undefined, number: undefined, ref, customerId: customer.id, propertyId: null,
          address: 'الشميساني 5', area: 'الشميساني', lat: 31.97, lng: 35.9, createdAt: undefined, updatedAt: undefined,
        } as never,
      });
    await make('OLD-1');
    await make('OLD-2');
    await prisma.counter.deleteMany({ where: { key: 'os_backfill_properties_v1' } });
    await backfillProperties(prisma);
    const rows = await prisma.serviceRequest.findMany({ where: { ref: { in: ['OLD-1', 'OLD-2'] } } });
    expect(rows.every((r) => r.propertyId)).toBe(true);
    expect(rows[0].propertyId).toBe(rows[1].propertyId);
    await backfillProperties(prisma);
    expect(await prisma.propertyContact.count({ where: { customerId: customer.id } })).toBe(1);
  });
});
