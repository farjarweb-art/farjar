import request from 'supertest';
import { seedServices } from '../prisma/seedServices';
import { runCareAlerts } from '../src/jobs/careAlerts';
import { enqueue, processOutbox } from '../src/services/outbox';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة الخامسة: CRM و FARJAR CARE والإشعارات */
type Agent = ReturnType<typeof request.agent>;
let admin: Agent;
let customer: Agent;
let customerId: string;
let requestId: string;
let planId: string;
let contractId: string;

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  admin = await createAdmin();
  customer = await createCustomer({ name: 'عميل الحملة', phone: '0795551234' });
  customerId = (await prisma.customer.findFirstOrThrow({ where: { name: 'عميل الحملة' } })).id;
});
afterAll(() => prisma.$disconnect());

describe('CRM: العملاء المحتملون والحملات', () => {
  it('الحجز من رابط حملة يُسجل عميلًا محتملًا بمصدره وحملته، ويتقدم حتى البيع تلقائيًا', async () => {
    await admin.post('/api/v1/admin/crm/campaigns').send({ name: 'رطوبة الشتاء', code: 'winter-damp', source: 'INSTAGRAM', spend: 120 });
    const cat = (await request(app).get('/api/v1/site-services')).body.data;
    const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
    const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
    const r = await customer.post('/api/v1/site-services/requests').send({
      serviceIds: [basic.id], zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemIds: [detail.service.problems[0].id], deviceIds: [], requestType: 'INSPECTION_REPORT',
      name: 'عميل الحملة', phone: '0795551234', phone2: '0785551234', clientType: 'INDIVIDUAL', propertyType: 'شقة', area: 'خلدا', address: 'شارع 1',
      lat: 31.99, lng: 35.83, description: 'رطوبة', date: nextWorkingDate(2, 3), time: '11:00', expectedTotal: 50, acceptTerms: true,
      utm: { utm_source: 'instagram', utm_medium: 'paid', utm_campaign: 'winter-damp' },
    });
    expect(r.status).toBe(201);
    requestId = r.body.data.id;
    const leads = (await admin.get('/api/v1/admin/crm/leads')).body.data;
    expect(leads).toHaveLength(1);
    expect(leads[0].source).toBe('INSTAGRAM');
    expect(leads[0].stage).toBe('VISIT_BOOKED');
    expect(leads[0].campaign.name).toBe('رطوبة الشتاء');
    const q = await admin.post(`/api/v1/admin/service-requests/${requestId}/quotes`).send({ title: 'معالجة', items: [{ description: 'عزل', qty: 1, unitPrice: 400 }], send: true, deductVisitFee: false });
    expect((await prisma.lead.findFirstOrThrow()).stage).toBe('PROPOSAL_SENT');
    expect((await customer.post(`/api/v1/account/service-requests/${requestId}/quotes/${q.body.data.id}/accept`)).status).toBe(200);
    const won = await prisma.lead.findFirstOrThrow();
    expect(won.stage).toBe('WON');
    const camps = (await admin.get('/api/v1/admin/crm/campaigns')).body.data;
    expect(camps[0].cac).toBe(120);
  });

  it('لا تكرار للعميل المحتمل المفتوح، وسبب الخسارة إلزامي', async () => {
    const a = await admin.post('/api/v1/admin/crm/leads').send({ name: 'مهتم', phone: '0791112223', source: 'WHATSAPP', serviceInterest: 'فحص ما قبل الشراء' });
    expect(a.status).toBe(201);
    const dup = await admin.post('/api/v1/admin/crm/leads').send({ name: 'مهتم', phone: '+962791112223' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.code).toBe('DUPLICATE_LEAD');
    expect((await admin.patch(`/api/v1/admin/crm/leads/${a.body.data.id}`).send({ stage: 'LOST' })).status).toBe(400);
    expect((await admin.patch(`/api/v1/admin/crm/leads/${a.body.data.id}`).send({ stage: 'LOST', lostReason: 'PRICE', note: 'السعر مرتفع' })).status).toBe(200);
    const s = (await admin.get('/api/v1/admin/crm/stats')).body.data;
    expect(s.leads).toBe(2);
    expect(s.won).toBe(1);
    expect(s.conversion).toBe(50);
    expect(s.lostReasons[0]).toMatchObject({ key: 'PRICE', count: 1 });
  });

  it('لا رسائل تسويقية دون موافقة صريحة: التسجيل بدون موافقة = غير مشترك', async () => {
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })).emailOptIn).toBe(false);
  });

  it('صلاحيات: الفني لا يصل لـ CRM', async () => {
    await admin.post('/api/v1/admin/users').send({ name: 'tech5', username: 'tech5', role: 'STAFF', jobRole: 'TECHNICIAN', password: 'Strong#Pass2026' });
    const t = request.agent(app);
    await t.post('/api/v1/auth/admin/login').send({ email: 'tech5', password: 'Strong#Pass2026' });
    expect((await t.get('/api/v1/admin/crm/leads')).status).toBe(403);
    expect((await t.get('/api/v1/admin/care/contracts')).status).toBe(403);
  });
});

describe('FARJAR CARE', () => {
  it('الباقة لا تُقبل دون تحديد غير المشمول أو الحدود، وتظهر في الموقع', async () => {
    expect((await admin.post('/api/v1/admin/care/plans').send({ name: 'رعاية', visitsPerYear: 2, price: 120 })).status).toBe(400);
    const p = await admin.post('/api/v1/admin/care/plans').send({ name: 'رعاية المنزل', visitsPerYear: 2, price: 120, included: ['فحص الرطوبة', 'فحص الكهرباء'], excluded: ['قطع الغيار', 'أعمال الإنشاء'], eligibleTypes: ['شقة', 'فيلا'] });
    expect(p.status).toBe(201);
    planId = p.body.data.id;
    const pub = (await request(app).get('/api/v1/care/plans')).body.data;
    expect(pub[0].excluded).toContain('قطع الغيار');
  });

  it('العقد يرتبط بعقار العميل فقط، والتفعيل يولد جدول الزيارات، والعميل يرى عقده فقط', async () => {
    const prop = await prisma.propertyContact.findFirstOrThrow({ where: { customerId } });
    const other = await prisma.property.create({ data: { code: 'FP-X-1', title: 'عقار آخر', type: 'شقة', qrToken: 'qr-other-1' } });
    expect((await admin.post('/api/v1/admin/care/contracts').send({ customerId, planId, propertyIds: [other.id], startDate: '2026-12-01' })).status).toBe(400);
    const c = await admin.post('/api/v1/admin/care/contracts').send({ customerId, planId, propertyIds: [prop.propertyId], startDate: '2026-12-01' });
    expect(c.status).toBe(201);
    contractId = c.body.data.id;
    expect(c.body.data.number).toMatch(/^CARE-/);
    // تعديل الباقة بعد التعاقد لا يغير شروط العقد
    await admin.patch(`/api/v1/admin/care/plans/${planId}`).send({ price: 999 });
    const act = await admin.post(`/api/v1/admin/care/contracts/${contractId}/activate`);
    expect(act.body.data.visits).toBe(2);
    expect((await admin.post(`/api/v1/admin/care/contracts/${contractId}/activate`)).status).toBe(409);
    const mine = (await customer.get('/api/v1/account/care')).body.data;
    expect(mine).toHaveLength(1);
    expect(mine[0].plan.price).toBe(120);
    expect(mine[0].visitsRemaining).toBe(2);
    const stranger = await createCustomer({ name: 'غريب', phone: '0796669999' });
    expect((await stranger.get('/api/v1/account/care')).body.data).toHaveLength(0);
  });

  it('التنبيهات تُرسل مرة واحدة فقط مهما تكرر تشغيلها', async () => {
    const v = await prisma.careVisit.findFirstOrThrow({ where: { contractId }, orderBy: { seq: 'asc' } });
    const now = new Date(v.dueDate.getTime() - 3 * 86400000);
    const a = await runCareAlerts(now);
    const b = await runCareAlerts(now);
    expect(a.sent).toBeGreaterThanOrEqual(1);
    expect(b.sent).toBe(0);
    expect(await prisma.notification.count({ where: { recipientId: customerId, title: 'موعد الصيانة الدورية قريب' } })).toBe(1);
  });

  it('التجديد مرة واحدة، والإلغاء يحتاج سببًا ويحفظ أثره المالي والتعاقدي', async () => {
    const r1 = await admin.post(`/api/v1/admin/care/contracts/${contractId}/renew`);
    expect(r1.status).toBe(201);
    expect((await admin.post(`/api/v1/admin/care/contracts/${contractId}/renew`)).status).toBe(409);
    const inv = await admin.post(`/api/v1/admin/care/contracts/${contractId}/invoice`).send({});
    expect(inv.status).toBe(201);
    expect(inv.body.data.kind).toBe('SUBSCRIPTION');
    expect((await admin.post(`/api/v1/admin/care/contracts/${contractId}/invoice`).send({})).status).toBe(409);
    expect((await admin.post(`/api/v1/admin/care/contracts/${contractId}/cancel`).send({})).status).toBe(400);
    const done = await admin.post(`/api/v1/admin/care/contracts/${contractId}/cancel`).send({ reason: 'انتقال العميل لمدينة أخرى', settlementNote: 'لا مبالغ محصلة' });
    expect(done.status).toBe(200);
    const c = await prisma.careContract.findUniqueOrThrow({ where: { id: contractId } });
    expect(c.status).toBe('CANCELLED');
    expect((c.cancellation as { visitsCancelled: number; value: number }).visitsCancelled).toBe(2);
    expect((c.cancellation as { value: number }).value).toBe(120);
    expect(await prisma.careVisit.count({ where: { contractId, status: 'CANCELLED' } })).toBe(2);
  });

  it('طلب الاشتراك من الموقع يُسجل عميلًا محتملًا مهتمًا', async () => {
    const r = await request(app).post('/api/v1/care/interest').send({ planId, name: 'زائر', phone: '0797778888', area: 'عبدون' });
    expect(r.status).toBe(201);
    const l = await prisma.lead.findFirstOrThrow({ where: { phone: { contains: '797778888' } } });
    expect(l.stage).toBe('INTERESTED');
    expect(l.serviceInterest).toContain('FARJAR CARE');
  });
});

describe('سجل الإرسال', () => {
  it('لا تكرار للرسالة نفسها، والقناة غير المربوطة تُسجل كمتجاوزة', async () => {
    const a = await enqueue({ key: 'test:k1', channel: 'whatsapp', to: '0790000000', body: 'x' });
    const b = await enqueue({ key: 'test:k1', channel: 'whatsapp', to: '0790000000', body: 'x' });
    expect(a).not.toBeNull();
    expect(b).toBeNull();
    await processOutbox();
    await processOutbox();
    const d = await prisma.notificationDelivery.findUniqueOrThrow({ where: { key: 'test:k1' } });
    expect(d.status).toBe('SKIPPED');
    expect(d.attempts).toBe(1);
  });
});
