import request from 'supertest';
import { seedServices } from '../prisma/seedServices';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة السادسة: اللوحات ومؤشرات الأداء و80/20 والتصدير */
type Agent = ReturnType<typeof request.agent>;
let admin: Agent;
let tech: Agent;
let accountant: Agent;

async function staff(username: string, jobRole: string) {
  await admin.post('/api/v1/admin/users').send({ name: username, username, role: 'STAFF', jobRole, password: 'Strong#Pass2026' });
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/admin/login').send({ email: username, password: 'Strong#Pass2026' });
  return agent;
}
const A = '/api/v1/admin/analytics';
const find = (sections: { kpis: { key: string; value: number | null; formula: string; link?: string }[] }[], key: string) => sections.flatMap((s) => s.kpis).find((k) => k.key === key)!;

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  admin = await createAdmin();
  tech = await staff('tech6', 'TECHNICIAN');
  accountant = await staff('acc6', 'ACCOUNTANT');
  const customer = await createCustomer({ name: 'عميل التحليل', phone: '0794445555' });
  const cat = (await request(app).get('/api/v1/site-services')).body.data;
  const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
  const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
  const r = await customer.post('/api/v1/site-services/requests').send({
    serviceIds: [basic.id], zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemIds: [detail.service.problems[0].id], deviceIds: [], requestType: 'INSPECTION_REPORT',
    name: 'عميل التحليل', phone: '0794445555', phone2: '0784445555', clientType: 'INDIVIDUAL', propertyType: 'شقة', area: 'الصويفية', address: 'شارع 9',
    lat: 31.95, lng: 35.86, description: 'تشققات', date: nextWorkingDate(2, 4), time: '13:00', expectedTotal: 50, acceptTerms: true,
  });
  // عرض سعر مرسل (ليس إيرادًا) + فاتورة صادرة ومحصلة (إيراد)
  await admin.post(`/api/v1/admin/service-requests/${r.body.data.id}/quotes`).send({ title: 'إصلاح', items: [{ description: 'ترميم', qty: 1, unitPrice: 1000 }], send: true, deductVisitFee: false });
  const customerId = (await prisma.customer.findFirstOrThrow({ where: { name: 'عميل التحليل' } })).id;
  const acc = (await admin.post('/api/v1/admin/accounting/accounts').send({ name: 'صندوق', openingBalance: 0 })).body.data.id;
  const inv = (await admin.post('/api/v1/admin/accounting/invoices').send({ customerId, kind: 'INSPECTION', items: [{ description: 'فحص', qty: 1, unitPrice: 300 }] })).body.data.id;
  await admin.post(`/api/v1/admin/accounting/invoices/${inv}/issue`).send({});
  await admin.post('/api/v1/admin/accounting/receipts').send({ customerId, invoiceId: inv, accountId: acc, amount: 300 });
  const v = (await admin.post('/api/v1/admin/accounting/vouchers').send({ category: 'MARKETING', amount: 80, accountId: acc, description: 'إعلان' })).body.data.id;
  await admin.post(`/api/v1/admin/accounting/vouchers/${v}/approve`).send({});
  const v2 = (await admin.post('/api/v1/admin/accounting/vouchers').send({ category: 'FUEL_TRANSPORT', amount: 20, accountId: acc, description: 'وقود' })).body.data.id;
  await admin.post(`/api/v1/admin/accounting/vouchers/${v2}/approve`).send({});
});
afterAll(() => prisma.$disconnect());

describe('لوحات الإدارة والأقسام', () => {
  it('اللوحات المتاحة حسب الصلاحية فقط', async () => {
    const all = (await admin.get(`${A}/boards`)).body.data.map((b: { key: string }) => b.key);
    expect(all).toEqual(expect.arrayContaining(['executive', 'finance', 'marketing', 'hr', 'inspection', 'execution', 'maintenance']));
    const t = (await tech.get(`${A}/boards`)).body.data.map((b: { key: string }) => b.key);
    expect(t).not.toContain('executive');
    expect(t).not.toContain('finance');
    expect((await tech.get(`${A}/board/finance`)).status).toBe(403);
    expect((await accountant.get(`${A}/board/finance`)).status).toBe(200);
  });

  it('المؤشرات من بيانات النظام: عرض السعر ليس إيرادًا، ولكل مؤشر معادلة ومصدر ورابط', async () => {
    const b = (await admin.get(`${A}/board/executive`)).body.data;
    expect(find(b.sections, 'revenue').value).toBe(300);
    expect(find(b.sections, 'quotesValue').value).toBe(1000);
    expect(find(b.sections, 'collected').value).toBe(300);
    expect(find(b.sections, 'expenses').value).toBe(100);
    expect(find(b.sections, 'profit').value).toBe(200);
    expect(find(b.sections, 'visits').value).toBe(1);
    expect(find(b.sections, 'visits').link).toMatch(/^\/admin\/service-requests\?from=/);
    for (const k of b.sections.flatMap((s: { kpis: { formula: string }[] }) => s.kpis)) expect(k.formula.length).toBeGreaterThan(5);
  });

  it('المرشحات: المنطقة تغير النتيجة', async () => {
    const other = (await admin.get(`${A}/board/executive`).query({ area: 'العقبة' })).body.data;
    expect(find(other.sections, 'visits').value).toBe(0);
    const same = (await admin.get(`${A}/board/executive`).query({ area: 'الصويفية' })).body.data;
    expect(find(same.sections, 'visits').value).toBe(1);
  });
});

describe('تحليل 80/20 والتصدير', () => {
  it('يحدد العناصر التي تكوّن 80% ويميز الإيراد عن الربح', async () => {
    const p = (await admin.get(`${A}/pareto`)).body.data.analyses as { key: string; total: number; topCount: number; items: { label: string; value: number; cumulative: number; top: boolean }[] }[];
    expect(p).toHaveLength(10);
    const exp = p.find((x) => x.key === 'expenses')!;
    expect(exp.items[0]).toMatchObject({ value: 80, top: true, cumulative: 80 });
    expect(exp.items[1].top).toBe(false);
    const sp = p.find((x) => x.key === 'serviceProfit')!;
    expect(sp).toBeDefined();
    expect((await tech.get(`${A}/pareto`)).status).toBe(403);
  });

  it('التصدير Excel يحتاج صلاحية التصدير ويُسجل في التدقيق', async () => {
    const x = await admin.get(`${A}/pareto/export`).query({ format: 'xlsx' }).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (c: Buffer) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect(await prisma.auditLog.count({ where: { action: 'export', entity: 'pareto_report' } })).toBe(1);
    const csv = await accountant.get(`${A}/board/finance/export`).query({ format: 'csv' });
    expect(csv.status).toBe(200);
    expect((await tech.get(`${A}/board/inspection/export`)).status).toBe(403);
  });
});
