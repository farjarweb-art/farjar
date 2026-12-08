import request from 'supertest';
import { seedServices } from '../prisma/seedServices';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة الثالثة (البند 27: اختبار المشروع) */
let admin: Awaited<ReturnType<typeof createAdmin>>;
let customer: ReturnType<typeof request.agent>;
let worker: { agent: ReturnType<typeof request.agent>; id: string };
let quoteId: string;
let projectId: string;
let materialId: string;

async function staff(username: string, jobRole: string) {
  const res = await admin.post('/api/v1/admin/users').send({ name: username, username, role: 'STAFF', jobRole, password: 'Strong#Pass2026' });
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/admin/login').send({ email: username, password: 'Strong#Pass2026' });
  return { agent, id: res.body.data.id as string };
}

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  admin = await createAdmin();
  const cat = (await request(app).get('/api/v1/site-services')).body.data;
  const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
  const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
  customer = await createCustomer({ name: 'صاحب فيلا', phone: '0797777777' });
  const r = await customer.post('/api/v1/site-services/requests').send({
    serviceIds: [basic.id], zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemIds: [detail.service.problems[0].id], deviceIds: [], requestType: 'INSPECTION_REPORT',
    name: 'صاحب فيلا', phone: '0797777777', phone2: '0787777777', clientType: 'INDIVIDUAL', propertyType: 'فيلا', area: 'دابوق', address: 'شارع الملكة رانيا 5',
    lat: 31.98, lng: 35.81, description: 'رطوبة', date: nextWorkingDate(2, 1), time: '09:00', expectedTotal: 50, acceptTerms: true,
  });
  const requestId = r.body.data.id;
  const q = await admin.post(`/api/v1/admin/service-requests/${requestId}/quotes`).send({ title: 'عزل السطح', items: [{ description: 'عزل', qty: 1, unitPrice: 900 }], send: true, deductVisitFee: false });
  quoteId = q.body.data.id;
  worker = await staff('worker1', 'WORKER');
});
afterAll(() => prisma.$disconnect());

describe('أمر العمل والمشروع', () => {
  it('لا يُنشأ أمر عمل قبل موافقة العميل (إلا باستثناء موثق)، ولا يتكرر للعرض نفسه', async () => {
    const no = await admin.post('/api/v1/admin/projects').send({ quoteId });
    expect(no.status).toBe(400);
    expect(no.body.error.details.code).toBe('QUOTE_NOT_ACCEPTED');
    const requestId = (await prisma.serviceQuote.findUniqueOrThrow({ where: { id: quoteId } })).requestId;
    expect((await customer.post(`/api/v1/account/service-requests/${requestId}/quotes/${quoteId}/accept`)).status).toBe(200);
    // ضغط متكرر متزامن
    const [a, b] = await Promise.all([
      admin.post('/api/v1/admin/projects').send({ quoteId, teamIds: [worker.id], estimatedCost: 500 }),
      admin.post('/api/v1/admin/projects').send({ quoteId, teamIds: [worker.id], estimatedCost: 500 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    projectId = (a.status === 201 ? a : b).body.data.id;
    const p = (await admin.get(`/api/v1/admin/projects/${projectId}`)).body.data;
    expect(p.code).toMatch(/^PRJ-\d{4}-\d{5}$/);
    expect(p.contractValue).toBe(900);
    expect(p.property.code).toMatch(/^FP-/);
  });

  it('المهام: العامل يرى مشروعه بلا أرقام مالية ويحدّث حالة مهمته فقط', async () => {
    const t = await admin.post(`/api/v1/admin/projects/${projectId}/tasks`).send({ title: 'تنظيف السطح', assigneeId: worker.id, dueDate: '2030-01-01' });
    expect(t.status).toBe(201);
    const list = (await worker.agent.get('/api/v1/admin/projects')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].contractValue).toBeUndefined();
    const mine = (await worker.agent.get(`/api/v1/admin/projects/${projectId}`)).body.data;
    expect(mine.costs).toBeNull();
    expect((await worker.agent.patch(`/api/v1/admin/projects/${projectId}/tasks/${t.body.data.id}`).send({ title: 'تغيير' })).status).toBe(403);
    expect((await worker.agent.patch(`/api/v1/admin/projects/${projectId}/tasks/${t.body.data.id}`).send({ status: 'DONE', result: 'تم' })).status).toBe(200);
    expect((await worker.agent.post(`/api/v1/admin/projects/${projectId}/tasks`).send({ title: 'x' })).status).toBe(403);
  });

  it('المخزون: شراء يحدد متوسط التكلفة، صرف لمشروع بحركة موثقة، ولا صرف فوق المتاح ولا تعديل مباشر للكمية', async () => {
    materialId = (await admin.post('/api/v1/admin/inventory/materials').send({ name: 'رولات عزل', unit: 'رول', minStock: 2 })).body.data.id;
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'PURCHASE', qty: 10, unitCost: 20 })).status).toBe(201);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'PURCHASE', qty: 10, unitCost: 30 })).status).toBe(201);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'ISSUE', qty: 5 })).status).toBe(400);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'ISSUE', qty: 25, projectId })).status).toBe(409);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'ISSUE', qty: 8, projectId })).status).toBe(201);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'RETURN', qty: 1, projectId })).status).toBe(201);
    expect((await admin.patch(`/api/v1/admin/inventory/materials/${materialId}`).send({ onHand: 100 })).status).toBe(403);
    const m = (await admin.get('/api/v1/admin/inventory/materials')).body.data[0];
    expect(m.onHand).toBe(13);
    expect(m.avgCost).toBe(25);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'ADJUST', qty: -1 })).status).toBe(400);
    expect((await admin.post('/api/v1/admin/inventory/movements').send({ materialId, type: 'ADJUST', qty: -1, note: 'نقص بالجرد' })).status).toBe(201);
  });

  it('المعدات: لا يُسلَّم الجهاز لموظفين في الوقت نفسه، والموظف يؤكد استلام عهدته', async () => {
    const e = (await admin.post('/api/v1/admin/equipment').send({ name: 'كاميرا حرارية FLIR', type: 'كاميرا حرارية', serial: 'FL-1', purchasePrice: 1800 })).body.data;
    expect(e.code).toBe('EQ-0001');
    const adminUser = await prisma.user.findFirstOrThrow({ where: { email: 'admin@test.jo' } });
    expect((await admin.post(`/api/v1/admin/equipment/${e.id}/issue`).send({ userId: worker.id, condition: 'سليمة' })).status).toBe(201);
    const twice = await admin.post(`/api/v1/admin/equipment/${e.id}/issue`).send({ userId: adminUser.id, condition: 'سليمة' });
    expect(twice.status).toBe(409);
    const mine = (await worker.agent.get('/api/v1/admin/my-custody')).body.data;
    expect(mine).toHaveLength(1);
    expect((await worker.agent.post(`/api/v1/admin/my-custody/${mine[0].id}/confirm`)).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/equipment/${e.id}/return`).send({ condition: 'خدش بسيط' })).status).toBe(200);
    expect((await admin.post(`/api/v1/admin/equipment/${e.id}/issue`).send({ userId: adminUser.id, condition: 'خدش بسيط' })).status).toBe(201);
    // العامل لا يدير المعدات
    expect((await worker.agent.get('/api/v1/admin/equipment')).status).toBe(403);
  });

  it('الإغلاق يتطلب فحص جودة ناجحًا واستلام العميل؛ العميل يؤكد الاستلام من حسابه', async () => {
    const no = await admin.post(`/api/v1/admin/projects/${projectId}/close`).send({});
    expect(no.status).toBe(400);
    expect(no.body.error.details.missing).toEqual(['فحص جودة ناجح', 'استلام العميل']);
    await admin.patch(`/api/v1/admin/projects/${projectId}`).send({ status: 'IN_PROGRESS' });
    const fail = await admin.post(`/api/v1/admin/projects/${projectId}/quality-check`).send({ items: [{ key: 'spec', label: 'مطابقة', ok: true }, { key: 'cleanup', label: 'نظافة', ok: false, note: 'بقايا مواد' }] });
    expect(fail.body.data.passed).toBe(false);
    expect((await customer.post(`/api/v1/account/projects/${projectId}/accept`)).status).toBe(409);
    await admin.post(`/api/v1/admin/projects/${projectId}/quality-check`).send({ items: [{ key: 'spec', label: 'مطابقة', ok: true }, { key: 'cleanup', label: 'نظافة', ok: true }] });
    const list = (await customer.get('/api/v1/account/projects')).body.data;
    expect(list[0]).toMatchObject({ status: 'AWAITING_HANDOVER', canAccept: true });
    expect((await customer.post(`/api/v1/account/projects/${projectId}/accept`)).status).toBe(200);
    expect((await customer.post(`/api/v1/account/projects/${projectId}/accept`)).status).toBe(409);
    // الضمان مرتبط بالعمل المنفذ وشروطه
    expect((await admin.post(`/api/v1/admin/projects/${projectId}/warranties`).send({ workType: 'عزل السطح', startDate: '2026-12-10', months: 24 })).status).toBe(400);
    expect((await admin.post(`/api/v1/admin/projects/${projectId}/warranties`).send({ workType: 'عزل السطح', startDate: '2026-12-10', months: 24, terms: 'يشمل التسرب من العزل' })).status).toBe(201);
    expect((await admin.post(`/api/v1/admin/projects/${projectId}/close`).send({})).status).toBe(200);
  });

  it('التكلفة والربحية: المواد المصروفة بعد المرتجع + إعادة العمل', async () => {
    await admin.post(`/api/v1/admin/projects/${projectId}/reworks`).send({ description: 'إعادة دهان', cost: 40 });
    const c = (await admin.get(`/api/v1/admin/projects/${projectId}`)).body.data.costs;
    // صرف 8 ثم إرجاع 1 بمتوسط 25 = 175، + 40 إعادة عمل
    expect(c.materials).toBe(175);
    expect(c.rework).toBe(40);
    expect(c.margin).toBe(900 - 215);
  });

  it('ملف العقار يحتوي المشروع والضمان', async () => {
    const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const f = (await admin.get(`/api/v1/admin/properties/${p.propertyId}`)).body.data;
    expect(f.projects[0].warranties[0].workType).toBe('عزل السطح');
    expect(f.timeline.some((x: { kind: string }) => x.kind === 'project')).toBe(true);
  });
});
