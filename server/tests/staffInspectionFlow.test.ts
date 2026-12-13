import request from 'supertest';
import { seedServices } from '../prisma/seedServices';
import { seedTemplates } from '../prisma/seedTemplates';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/**
 * المسار الكامل قبل الإطلاق:
 * الإدارة تمنح الموظف دور الفني → يدخل بحسابه → يفتح العميل والعقار المسندين → يعبّئ الفحص ويحفظه ويرسله
 * → يصل للإدارة باسم الفني والعميل → المسؤول يعتمده → الحالة تظهر للفني. ثم حذف حساب وإعادة التسجيل بنفس الرقم.
 */
type Agent = ReturnType<typeof request.agent>;
let admin: Agent;
let customer: Agent;
let tech: Agent;
let techUserId: string;
let customerId: string;
let propertyId: string;
let requestId: string;
let otherCustomerId: string;
let otherPropertyId: string;
let reportId: string;

const login = async (u: string, p = 'Strong#Pass2026') => {
  const a = request.agent(app);
  const r = await a.post('/api/v1/auth/admin/login').send({ email: u, password: p });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return a;
};

async function book(agent: Agent, name: string, phone: string, area: string, time: string, offset: number) {
  const cat = (await request(app).get('/api/v1/site-services')).body.data;
  const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
  const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
  const r = await agent.post('/api/v1/site-services/requests').send({
    serviceIds: [basic.id], zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemIds: [detail.service.problems[0].id], deviceIds: [], requestType: 'INSPECTION_REPORT',
    name, phone, phone2: '0780000001', clientType: 'INDIVIDUAL', propertyType: 'شقة', area, address: `شارع ${offset}`,
    lat: 31.9 + offset / 100, lng: 35.85, description: 'فحص', date: nextWorkingDate(2, offset), time, expectedTotal: 50, acceptTerms: true,
  });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data.id as string;
}

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  await seedTemplates(prisma);
  admin = await createAdmin();
  customer = await createCustomer({ name: 'سامر العميل', phone: '0795550001' });
  const other = await createCustomer({ name: 'عميل آخر', phone: '0795550002' });
  requestId = await book(customer, 'سامر العميل', '0795550001', 'خلدا', '09:00', 1);
  const otherRequest = await book(other, 'عميل آخر', '0795550002', 'عبدون', '11:00', 2);
  const sr = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } });
  const osr = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: otherRequest } });
  customerId = sr.customerId;
  propertyId = sr.propertyId!;
  otherCustomerId = osr.customerId;
  otherPropertyId = osr.propertyId!;
});
afterAll(() => prisma.$disconnect());

describe('1) حساب الموظف وصلاحياته', () => {
  it('الإدارة تمنح حسابًا موجودًا دور الفني، فيُنشأ له سجل فني ويمكن إسناد الزيارة له', async () => {
    // حساب موجود بدور آخر (تسويق) ثم يُمنح دور الفني
    const u = await admin.post('/api/v1/admin/users').send({ name: 'خالد الفني', username: 'khaled', role: 'STAFF', jobRole: 'MARKETING', password: 'Strong#Pass2026' });
    expect(u.status).toBe(201);
    techUserId = u.body.data.id;
    const p = await admin.patch(`/api/v1/admin/users/${techUserId}`).send({ jobRole: 'TECHNICIAN', role: 'STAFF' });
    expect(p.status).toBe(200);
    expect(p.body.data.permissions).toEqual(['reports.fill']);
    const techRec = await prisma.technician.findUniqueOrThrow({ where: { userId: techUserId } });
    expect(techRec.active).toBe(true);
    expect((await admin.patch(`/api/v1/admin/service-requests/${requestId}`).send({ technicianId: techRec.id })).status).toBe(200);
    tech = await login('khaled');
    // الفني يصله إشعار بالزيارة، ويراها في قائمته، وحسابه مربوط
    const n = await prisma.notification.findFirst({ where: { userId: techUserId }, orderBy: { createdAt: 'desc' } });
    expect(n?.link).toBe(`/admin/field/${requestId}`);
    const visits = (await tech.get('/api/v1/admin/field/visits')).body.data;
    expect(visits.map((v: { id: string }) => v.id)).toContain(requestId);
    expect((await tech.get('/api/v1/admin/field/me')).body.data).toMatchObject({ all: false, linked: true, active: true });
    // قائمة الفنيين في الطلب تميّز من ليس له حساب دخول
    await prisma.technician.create({ data: { name: 'فني قديم بلا حساب', phone: '0790000001' } });
    const techs = (await admin.get(`/api/v1/admin/service-requests/${requestId}`)).body.data.technicians;
    expect(techs.find((t: { id: string }) => t.id === techRec.id).hasLogin).toBe(true);
    expect(techs.find((t: { name: string }) => t.name === 'فني قديم بلا حساب').hasLogin).toBe(false);
  });

  it('الفني لا يمنح نفسه صلاحيات ولا يصل لصفحات الإدارة', async () => {
    const me = (await tech.get('/api/v1/auth/me')).body.data;
    expect(me.permissions).toEqual(['reports.fill']);
    expect((await tech.patch(`/api/v1/admin/users/${techUserId}`).send({ permissions: ['reports.approve'] })).status).toBe(403);
    expect((await tech.patch(`/api/v1/admin/users/${techUserId}`).send({ jobRole: 'EXECUTIVE' })).status).toBe(403);
    expect((await tech.get('/api/v1/admin/customers')).status).toBe(403);
    expect((await tech.get(`/api/v1/admin/customers/${customerId}`)).status).toBe(403);
    expect((await tech.get(`/api/v1/admin/properties/${propertyId}`)).status).toBe(403);
    expect((await tech.get('/api/v1/admin/inspection/reports')).status).toBe(403);
  });

  it('الفني يفتح ملف العميل والعقار المسندين فقط', async () => {
    const list = (await tech.get('/api/v1/admin/field/customers')).body.data;
    expect(list.map((c: { id: string }) => c.id)).toEqual([customerId]);
    const c = await tech.get(`/api/v1/admin/field/customers/${customerId}`);
    expect(c.status).toBe(200);
    expect(c.body.data.properties.map((p: { id: string }) => p.id)).toEqual([propertyId]);
    expect(c.body.data.visits[0].id).toBe(requestId);
    const p = await tech.get(`/api/v1/admin/field/properties/${propertyId}`);
    expect(p.status).toBe(200);
    expect(p.body.data.visits[0].customer.id).toBe(customerId);
    // خارج صلاحياته
    expect((await tech.get(`/api/v1/admin/field/customers/${otherCustomerId}`)).status).toBe(404);
    expect((await tech.get(`/api/v1/admin/field/properties/${otherPropertyId}`)).status).toBe(404);
  });
});

describe('2-3) تعبئة الفحص وإرساله ومراجعته واعتماده', () => {
  let rev: number;
  it('يبدأ الفحص لزيارته فقط، ويرتبط بالعميل والعقار والفني من حسابه', async () => {
    const tpl = await prisma.inspectionTemplate.findFirstOrThrow({ where: { slug: 'existing-property' } });
    const other = await prisma.serviceRequest.findFirstOrThrow({ where: { customerId: otherCustomerId } });
    expect((await tech.post('/api/v1/admin/inspection/reports').send({ requestId: other.id, templateId: tpl.id })).status).toBe(404);
    const r = await tech.post('/api/v1/admin/inspection/reports').send({ requestId, templateId: tpl.id });
    expect(r.status).toBe(201);
    reportId = r.body.data.id;
    const rep = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId }, include: { request: true } });
    expect(rep.preparedById).toBe(techUserId);
    expect(rep.request.customerId).toBe(customerId);
    expect(rep.request.propertyId).toBe(propertyId);
    expect(rep.status).toBe('DRAFT');
  });

  it('الحفظ أثناء التعبئة، والإرسال يرفض البنود الناقصة برسالة واضحة', async () => {
    const r = (await tech.get(`/api/v1/admin/inspection/reports/${reportId}`)).body.data;
    rev = r.rev;
    const items = r.results as { itemId: string }[];
    const half = items.slice(0, Math.ceil(items.length / 2)).map((x) => ({ itemId: x.itemId, score: '3' }));
    const saved = await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, results: half, summary: 'العقار بحالة جيدة' });
    expect(saved.status).toBe(200);
    rev = saved.body.data.rev;
    const bad = await tech.post(`/api/v1/admin/inspection/reports/${reportId}/submit`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.code).toBe('INCOMPLETE');
    expect(bad.body.error.details.items.length).toBe(items.length - half.length);
    const all = items.map((x) => ({ itemId: x.itemId, score: '3' }));
    rev = (await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, results: all })).body.data.rev;
    const ok = await tech.post(`/api/v1/admin/inspection/reports/${reportId}/submit`);
    expect(ok.status).toBe(200);
    const rep = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(rep.status).toBe('IN_REVIEW');
    expect(rep.submittedById).toBe(techUserId);
    expect(rep.submittedAt).not.toBeNull();
    // بعد الإرسال لا يعدّل ولا يعتمد بنفسه
    expect((await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev: rep.rev, summary: 'x' })).status).toBe(409);
    expect((await tech.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({})).status).toBe(403);
    expect((await tech.post(`/api/v1/admin/inspection/reports/${reportId}/review`).send({ decision: 'approve' })).status).toBe(403);
  });

  it('يصل للإدارة باسم العميل والفني والعقار وتاريخ الإرسال', async () => {
    const list = (await admin.get('/api/v1/admin/inspection/reports').query({ status: 'IN_REVIEW,TECH_APPROVED' })).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: reportId, status: 'IN_REVIEW', customerName: 'سامر العميل', preparedByName: 'خالد الفني' });
    expect(list[0].request.property.id).toBe(propertyId);
    expect(list[0].submittedAt).toBeTruthy();
    const mine = (await tech.get('/api/v1/admin/inspection/reports').query({ mine: 'true' })).body.data;
    expect(mine[0].status).toBe('IN_REVIEW');
  });

  it('المسؤول يعتمد مباشرة، ويُحفظ من اعتمد ومتى، والحالة تظهر للفني والعميل', async () => {
    const adminUser = await prisma.user.findFirstOrThrow({ where: { email: 'admin@test.jo' } });
    const [a, b] = await Promise.all([
      admin.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({}),
      admin.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const rep = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(rep.status).toBe('APPROVED');
    expect(rep.approvedById).toBe(adminUser.id);
    expect(rep.approvedAt).not.toBeNull();
    const mine = (await tech.get('/api/v1/admin/inspection/reports').query({ mine: 'true' })).body.data;
    expect(mine[0]).toMatchObject({ status: 'APPROVED', approvedByName: adminUser.name });
    expect(await prisma.notification.count({ where: { recipientType: 'USER', recipientId: techUserId, title: { contains: 'اعتُمد تقريرك' } } })).toBe(1);
    expect((await customer.get(`/api/v1/account/service-requests/${requestId}/inspection-report`)).status).toBe(200);
  });

  it('أي تعديل بعد الاعتماد يكون إصدارًا جديدًا يمر بالمراجعة، والمعتمد يبقى كما هو حتى يُعتمد الجديد', async () => {
    expect((await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev: 99, summary: 'تعديل' })).status).toBe(409);
    const v2 = await tech.post(`/api/v1/admin/inspection/reports/${reportId}/revise`).send({ reason: 'إضافة صورة ناقصة' });
    expect(v2.status).toBe(201);
    const nv = (await tech.get(`/api/v1/admin/inspection/reports/${v2.body.data.id}`)).body.data;
    expect(nv.status).toBe('DRAFT');
    await tech.put(`/api/v1/admin/inspection/reports/${nv.id}`).send({ rev: nv.rev, summary: 'نسخة معدلة' });
    // المحتوى المعدّل لم يُعتمد: العميل ما زال يرى الإصدار 1
    expect((await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } })).status).toBe('APPROVED');
    expect((await customer.get(`/api/v1/account/service-requests/${requestId}/inspection-report`)).body.data.version).toBe(1);
    expect((await tech.post(`/api/v1/admin/inspection/reports/${nv.id}/submit`)).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/inspection/reports/${nv.id}/approve`).send({})).status).toBe(200);
    expect((await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } })).status).toBe('SUPERSEDED');
    expect((await customer.get(`/api/v1/account/service-requests/${requestId}/inspection-report`)).body.data.version).toBe(2);
  });
});

describe('QR العقار: العميل يعرضه والفني يمسحه', () => {
  it('المالك يرى رمز عقاره، والفني يفتح العقار المسند فقط، والإدارة تفتح أي عقار', async () => {
    const mine = (await customer.get(`/api/v1/account/properties/${propertyId}`)).body.data;
    expect(mine.qrToken).toBeTruthy();
    const other = await prisma.property.findUniqueOrThrow({ where: { id: otherPropertyId } });
    const ok = await tech.get(`/api/v1/admin/field/by-qr/${mine.qrToken}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.id).toBe(propertyId);
    expect((await tech.get(`/api/v1/admin/field/by-qr/${other.qrToken}`)).status).toBe(404);
    expect((await tech.get(`/api/v1/admin/properties/by-qr/${mine.qrToken}`)).status).toBe(403);
    expect((await tech.get('/api/v1/admin/field/by-qr/not-a-token')).status).toBe(404);
    expect((await admin.get(`/api/v1/admin/properties/by-qr/${other.qrToken}`)).body.data.id).toBe(otherPropertyId);
    expect(await prisma.propertyAccessLog.count({ where: { propertyId, via: 'qr', actorId: techUserId } })).toBe(1);
  });

  it('مسح الفني للرمز عند العميل يوم الزيارة يسجّل وصوله ويفتح زيارته', async () => {
    const techRec = await prisma.technician.findUniqueOrThrow({ where: { userId: techUserId } });
    const visitId = await book(customer, 'سامر العميل', '0795550001', 'خلدا', '13:00', 3);
    await prisma.serviceRequest.update({ where: { id: visitId }, data: { propertyId, technicianId: techRec.id, status: 'TECH_ASSIGNED', scheduledAt: new Date() } });
    const token = (await prisma.property.findUniqueOrThrow({ where: { id: propertyId } })).qrToken!;
    const r = await tech.get(`/api/v1/admin/field/by-qr/${token}`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: propertyId, visitId, checkedIn: true, visitStatus: 'VISIT_IN_PROGRESS' });
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: visitId } })).status).toBe('VISIT_IN_PROGRESS');
    // مسح ثانٍ لا يكرر التسجيل
    expect((await tech.get(`/api/v1/admin/field/by-qr/${token}`)).body.data).toMatchObject({ visitId, checkedIn: false });
    // زيارة في يوم آخر: تُفتح دون تسجيل وصول
    await prisma.serviceRequest.update({ where: { id: visitId }, data: { status: 'TECH_ASSIGNED', scheduledAt: new Date(Date.now() + 3 * 86400_000) } });
    const later = (await tech.get(`/api/v1/admin/field/by-qr/${token}`)).body.data;
    expect(later).toMatchObject({ visitId, checkedIn: false });
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: visitId } })).status).toBe('TECH_ASSIGNED');
    // الإدارة لا تسجّل وصولًا
    expect((await admin.get(`/api/v1/admin/field/by-qr/${token}`)).body.data.checkedIn).toBe(false);
    await prisma.serviceRequest.update({ where: { id: visitId }, data: { status: 'CANCELLED' } });
  });
});

describe('4) حذف الحساب وإعادة التسجيل بنفس الرقم', () => {
  it('حذف عميل له حجز وعقار وتقرير معتمد ينجح ويحرر الرقم، والحساب الجديد مستقل ولا يرث شيئًا', async () => {
    const old = request.agent(app);
    await old.post('/api/v1/auth/login').send({ identifier: '0795550001', password: 'Customer@123' });
    expect((await old.get('/api/v1/auth/me')).status).toBe(200);
    const d = await admin.delete(`/api/v1/admin/customers/${customerId}`);
    expect(d.status).toBe(200);
    expect(d.body.data.mode).toBe('anonymized');
    // الجلسة القديمة تنتهي فورًا
    expect((await old.get('/api/v1/auth/me')).status).toBe(401);
    // السجلات السابقة باقية للحسابات والتقارير
    const report = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId }, include: { request: true } });
    expect(report.request.customerId).toBe(customerId);
    // التسجيل من جديد بنفس الرقم وبصيغة مختلفة
    const fresh = request.agent(app);
    const r = await fresh.post('/api/v1/auth/register').send({ name: 'سامر جديد', phone: '+962 79 555 0001', email: 'samer.new@test.jo', password: 'Customer@123' });
    expect(r.status).toBe(201);
    expect(r.body.data.id).not.toBe(customerId);
    expect(r.body.data.phone).toBe('962795550001');
    expect((await fresh.get('/api/v1/account/service-requests')).body.data.items ?? (await fresh.get('/api/v1/account/service-requests')).body.data).toHaveLength(0);
    expect((await fresh.get('/api/v1/account/properties')).body.data).toHaveLength(0);
    expect((await fresh.get(`/api/v1/account/service-requests/${requestId}/inspection-report`)).status).toBe(404);
    // ما زال ممنوعًا وجود حسابين نشطين بنفس الرقم
    const dup = await request(app).post('/api/v1/auth/register').send({ name: 'ثالث', phone: '0795550001', email: 'third@test.jo', password: 'Customer@123' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.code).toBe('PHONE_TAKEN');
    expect(await prisma.customer.count({ where: { phone: '962795550001', deletedAt: null } })).toBe(1);
  });

  it('حساب محذوف قديم ما زال يحجز الرقم (بيانات سابقة) لا يمنع التسجيل ولا يُعاد تفعيله', async () => {
    const legacy = await prisma.customer.create({ data: { name: 'قديم', phone: '962795550009', deletedAt: new Date() } });
    const r = await request(app).post('/api/v1/auth/register').send({ name: 'جديد', phone: '0795550009', email: 'legacy.new@test.jo', password: 'Customer@123' });
    expect(r.status).toBe(201);
    expect(r.body.data.id).not.toBe(legacy.id);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: legacy.id } })).deletedAt).not.toBeNull();
  });
});
