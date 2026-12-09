import request from 'supertest';
import { app, createAdmin, createCustomer, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة الرابعة: المالية والموارد البشرية */
type Agent = ReturnType<typeof request.agent>;
let admin: Agent;
let accountant: { agent: Agent; id: string };
let executive: { agent: Agent; id: string };
let tech: { agent: Agent; id: string };
let customerId: string;
let cash: string;
let invoiceId: string;

async function staff(username: string, jobRole: string) {
  const res = await admin.post('/api/v1/admin/users').send({ name: username, username, role: 'STAFF', jobRole, password: 'Strong#Pass2026' });
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/admin/login').send({ email: username, password: 'Strong#Pass2026' });
  return { agent, id: res.body.data.id as string };
}
const A = '/api/v1/admin/accounting';

beforeAll(async () => {
  await resetDb();
  admin = await createAdmin();
  await createCustomer({ name: 'عميل الفواتير', phone: '0791111222' });
  customerId = (await prisma.customer.findFirstOrThrow({ where: { name: 'عميل الفواتير' } })).id;
  accountant = await staff('acc1', 'ACCOUNTANT');
  executive = await staff('exec1', 'EXECUTIVE');
  tech = await staff('tech9', 'TECHNICIAN');
  cash = (await admin.post(`${A}/accounts`).send({ name: 'الصندوق الرئيسي', kind: 'CASH', openingBalance: 100 })).body.data.id;
});
afterAll(() => prisma.$disconnect());

describe('الفواتير والتحصيل', () => {
  it('المسودة بلا رقم، الإصدار يمنح رقمًا تسلسليًا ويقفل القيمة', async () => {
    const d = await accountant.agent.post(`${A}/invoices`).send({ customerId, kind: 'INSPECTION', items: [{ description: 'فحص فيلا', qty: 1, unitPrice: 200 }], taxPercent: 16 });
    expect(d.status).toBe(201);
    invoiceId = d.body.data.id;
    expect(d.body.data.number).toBeNull();
    expect(Number(d.body.data.total)).toBe(232);
    const iss = await accountant.agent.post(`${A}/invoices/${invoiceId}/issue`).send({});
    expect(iss.status).toBe(200);
    expect(iss.body.data.number).toMatch(/^INV-\d{4}-\d{5}$/);
    const edit = await accountant.agent.put(`${A}/invoices/${invoiceId}`).send({ customerId, items: [{ description: 'x', qty: 1, unitPrice: 1 }] });
    expect(edit.status).toBe(409);
    expect((await accountant.agent.delete(`${A}/invoices/${invoiceId}`)).status).toBe(409);
  });

  it('دفعات جزئية، منع التكرار بالضغط المزدوج وبالمرجع، ومنع الدفع فوق المتبقي', async () => {
    const key = 'click-abc-12345';
    const [a, b] = await Promise.all([
      accountant.agent.post(`${A}/receipts`).send({ customerId, invoiceId, accountId: cash, amount: 100, method: 'CLIQ', reference: 'TX-1', idempotencyKey: key }),
      accountant.agent.post(`${A}/receipts`).send({ customerId, invoiceId, accountId: cash, amount: 100, method: 'CLIQ', reference: 'TX-1', idempotencyKey: key }),
    ]);
    expect([a.status, b.status].some((s) => s === 201)).toBe(true);
    expect(await prisma.receipt.count({ where: { invoiceId } })).toBe(1);
    const sameRef = await accountant.agent.post(`${A}/receipts`).send({ customerId, invoiceId, accountId: cash, amount: 50, method: 'CLIQ', reference: 'TX-1' });
    expect(sameRef.status).toBe(409);
    expect(sameRef.body.error.details.code).toBe('DUPLICATE_REFERENCE');
    let inv = (await accountant.agent.get(`${A}/invoices/${invoiceId}`)).body.data;
    expect(inv.status).toBe('PARTIAL');
    expect(inv.balance).toBe(132);
    const over = await accountant.agent.post(`${A}/receipts`).send({ customerId, invoiceId, accountId: cash, amount: 200 });
    expect(over.status).toBe(409);
    expect(over.body.error.details.code).toBe('OVERPAY');
    expect((await accountant.agent.post(`${A}/receipts`).send({ customerId, invoiceId, accountId: cash, amount: 132 })).status).toBe(201);
    inv = (await accountant.agent.get(`${A}/invoices/${invoiceId}`)).body.data;
    expect(inv.status).toBe('PAID');
  });

  it('لا حذف ولا عكس بدون صلاحية اعتماد؛ العكس بسبب يعيد الرصيد، والإلغاء ممنوع مع مقبوضات', async () => {
    const r = await prisma.receipt.findFirstOrThrow({ where: { invoiceId, amount: 132 } });
    expect((await accountant.agent.post(`${A}/receipts/${r.id}/reverse`).send({ reason: 'خطأ في المبلغ' })).status).toBe(403);
    expect((await executive.agent.post(`${A}/invoices/${invoiceId}/cancel`).send({ reason: 'إلغاء تجريبي' })).body.error.details.code).toBe('HAS_RECEIPTS');
    expect((await executive.agent.post(`${A}/receipts/${r.id}/reverse`).send({ reason: 'خطأ في المبلغ' })).status).toBe(200);
    const inv = (await accountant.agent.get(`${A}/invoices/${invoiceId}`)).body.data;
    expect(inv.status).toBe('PARTIAL');
    expect(inv.balance).toBe(132);
    expect(await prisma.receipt.count({ where: { invoiceId } })).toBe(2);
  });

  it('الدفعة المقدمة تُسجل دون فاتورة ثم تُخصص؛ والتسوية بإشعار دائن معتمد من غير منشئه', async () => {
    const adv = await accountant.agent.post(`${A}/receipts`).send({ customerId, accountId: cash, amount: 32 });
    expect(adv.body.data.advance).toBe(true);
    expect((await accountant.agent.post(`${A}/receipts/${adv.body.data.id}/allocate`).send({ invoiceId })).status).toBe(200);
    const cn = await accountant.agent.post(`${A}/invoices/${invoiceId}/credit-notes`).send({ amount: 100, reason: 'خصم رضا العميل' });
    expect(cn.status).toBe(201);
    expect((await accountant.agent.post(`${A}/credit-notes/${cn.body.data.id}/approve`)).status).toBe(403);
    expect((await executive.agent.post(`${A}/credit-notes/${cn.body.data.id}/approve`)).status).toBe(200);
    const inv = (await accountant.agent.get(`${A}/invoices/${invoiceId}`)).body.data;
    expect(inv.status).toBe('PAID');
    expect(inv.credited).toBe(100);
  });
});

describe('المصروفات وسندات الصرف', () => {
  it('الإنشاء والاعتماد منفصلان: المنشئ لا يعتمد سنده، والرصيد يُفحص، والمعتمد لا يُعدل بل يُعكس', async () => {
    // مستخدم يملك الإنشاء والاعتماد معًا: لا يعتمد سنده بنفسه
    const u = await prisma.user.findUniqueOrThrow({ where: { id: executive.id } });
    await prisma.user.update({ where: { id: executive.id }, data: { permissions: [...u.permissions, 'finance.create'] } });
    const v = await executive.agent.post(`${A}/vouchers`).send({ category: 'FUEL_TRANSPORT', amount: 50, accountId: cash, description: 'وقود سيارة الفحص' });
    expect(v.status).toBe(201);
    expect(v.body.data.number).toMatch(/^PAY-/);
    expect((await executive.agent.post(`${A}/vouchers/${v.body.data.id}/approve`)).status).toBe(403);
    expect((await accountant.agent.post(`${A}/vouchers/${v.body.data.id}/approve`)).status).toBe(403);
    expect((await admin.post(`${A}/vouchers/${v.body.data.id}/approve`)).status).toBe(200);
    expect((await accountant.agent.put(`${A}/vouchers/${v.body.data.id}`).send({ category: 'FUEL_TRANSPORT', amount: 1, accountId: cash, description: 'تعديل' })).status).toBe(409);
    const big = await accountant.agent.post(`${A}/vouchers`).send({ category: 'EQUIPMENT', amount: 100000, accountId: cash, description: 'جهاز' });
    const nf = await executive.agent.post(`${A}/vouchers/${big.body.data.id}/approve`).send({});
    expect(nf.status).toBe(409);
    expect(nf.body.error.details.code).toBe('INSUFFICIENT_FUNDS');
    expect((await executive.agent.post(`${A}/vouchers/${v.body.data.id}/reverse`).send({ reason: 'سُجل مرتين' })).status).toBe(200);
  });

  it('الاسترداد لا يتجاوز المحصل؛ وعرض السعر لا يظهر كإيراد في التقرير', async () => {
    const ref = await accountant.agent.post(`${A}/vouchers`).send({ category: 'REFUND', amount: 5000, accountId: cash, description: 'استرداد', customerId, invoiceId });
    const bad = await admin.post(`${A}/vouchers/${ref.body.data.id}/approve`).send({ allowOverdraft: true });
    expect(bad.body.error.details.code).toBe('OVER_REFUND');
    const s = (await accountant.agent.get(`${A}/reports/summary`)).body.data;
    expect(s.revenue).toBe(132); // 232 − 100 تسوية
    expect(s.collected).toBe(132); // 100 + 32 — السند المعكوس لا يُحتسب
    expect(s.expenses).toBe(0);
  });

  it('صلاحيات العرض: الفني لا يرى المالية', async () => {
    expect((await tech.agent.get(`${A}/invoices`)).status).toBe(403);
  });
});

describe('الموارد البشرية', () => {
  let empId: string;
  it('ملف الموظف: الراتب يظهر لصلاحية الرواتب فقط، والبيانات الشخصية لـ hr.manage', async () => {
    const e = await admin.post('/api/v1/admin/hr/employees').send({ name: 'فني الفحص', userId: tech.id, jobTitle: 'مفتش', department: 'الفحص الفني', baseSalary: 600, nationalId: '9991234567' });
    expect(e.status).toBe(201);
    empId = e.body.data.id;
    expect(e.body.data.code).toMatch(/^EMP-/);
    const viewer = await staff('viewer1', 'EXECUTIVE');
    const asExec = (await viewer.agent.get(`/api/v1/admin/hr/employees/${empId}`)).body.data;
    expect(asExec.baseSalary).toBeUndefined();
    const asAcc = (await accountant.agent.get(`/api/v1/admin/hr/employees/${empId}`)).body.data;
    expect(asAcc.baseSalary).toBe(600);
    expect(asAcc.nationalId).toBeUndefined();
    expect((await viewer.agent.patch(`/api/v1/admin/hr/employees/${empId}`).send({ baseSalary: 9999 })).status).toBe(403);
    // الموظف يرى ملفه
    expect((await tech.agent.get('/api/v1/admin/hr/me')).body.data.employee.baseSalary).toBe(600);
  });

  it('الحضور الذاتي مرة واحدة، والإجازة: لا تداخل، لا تجاوز للرصيد، ولا يعتمدها الموظف لنفسه', async () => {
    expect((await tech.agent.post('/api/v1/admin/hr/me/check-in')).status).toBe(200);
    expect((await tech.agent.post('/api/v1/admin/hr/me/check-in')).status).toBe(409);
    const l = await tech.agent.post('/api/v1/admin/hr/leaves').send({ type: 'ANNUAL', fromDay: '2031-03-01', toDay: '2031-03-03' });
    expect(l.status).toBe(201);
    expect((await tech.agent.post('/api/v1/admin/hr/leaves').send({ type: 'SICK', fromDay: '2031-03-02', toDay: '2031-03-02' })).body.error.details.code).toBe('OVERLAP');
    expect((await tech.agent.post('/api/v1/admin/hr/leaves').send({ type: 'ANNUAL', fromDay: '2031-04-01', toDay: '2031-05-30' })).body.error.details.code).toBe('NO_BALANCE');
    expect((await tech.agent.post(`/api/v1/admin/hr/leaves/${l.body.data.id}/decide`).send({ approve: true })).status).toBe(403);
    expect((await admin.post(`/api/v1/admin/hr/leaves/${l.body.data.id}/decide`).send({ approve: true })).status).toBe(200);
  });

  it('الترقية لا تعتمد على النقاط وحدها', async () => {
    const lv3 = await prisma.careerLevel.findUniqueOrThrow({ where: { rank: 3 } });
    const noEval = await admin.post(`/api/v1/admin/hr/employees/${empId}/promote`).send({ toLevelId: lv3.id, skillsConfirmed: true, safetyConfirmed: true, technicalApproval: true, reason: 'أداء ممتاز' });
    expect(noEval.body.error.details.code).toBe('NO_EVALUATION');
    const crit = (await admin.get('/api/v1/admin/hr/criteria')).body.data as { key: string }[];
    const ev = await admin.post(`/api/v1/admin/hr/employees/${empId}/evaluations`).send({ period: '2026-Q4', scores: Object.fromEntries(crit.map((c) => [c.key, 9])) });
    expect(ev.body.data.total).toBe(90);
    const noSafety = await admin.post(`/api/v1/admin/hr/employees/${empId}/promote`).send({ toLevelId: lv3.id, skillsConfirmed: true, safetyConfirmed: false, technicalApproval: true, reason: 'أداء ممتاز' });
    expect(noSafety.status).toBe(400);
    expect((await admin.post(`/api/v1/admin/hr/employees/${empId}/promote`).send({ toLevelId: lv3.id, skillsConfirmed: true, safetyConfirmed: true, technicalApproval: true, reason: 'أداء ممتاز' })).status).toBe(201);
  });

  it('مسير الرواتب: لا تكرار للشهر، الخصم يحتاج سببًا، والصرف ينشئ سند رواتب مرة واحدة', async () => {
    const run = await accountant.agent.post('/api/v1/admin/hr/payroll').send({ period: '2026-11' });
    expect(run.status).toBe(201);
    expect((await accountant.agent.post('/api/v1/admin/hr/payroll').send({ period: '2026-11' })).status).toBe(409);
    const d = (await accountant.agent.get(`/api/v1/admin/hr/payroll/${run.body.data.id}`)).body.data;
    expect(d.total).toBe(600);
    const line = d.lines[0];
    expect((await accountant.agent.put(`/api/v1/admin/hr/payroll/${d.id}/lines/${line.id}`).send({ overtime: 0, deductions: 20 })).status).toBe(400);
    expect((await accountant.agent.put(`/api/v1/admin/hr/payroll/${d.id}/lines/${line.id}`).send({ overtime: 50, deductions: 20, deductionNote: 'سلفة' })).status).toBe(200);
    expect((await executive.agent.post(`/api/v1/admin/hr/payroll/${d.id}/approve`)).status).toBe(403); // لا يملك salaries.view
    expect((await admin.post(`/api/v1/admin/hr/payroll/${d.id}/approve`)).status).toBe(200);
    const [p1, p2] = await Promise.all([
      admin.post(`/api/v1/admin/hr/payroll/${d.id}/pay`).send({ accountId: cash }),
      admin.post(`/api/v1/admin/hr/payroll/${d.id}/pay`).send({ accountId: cash }),
    ]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    const v = await prisma.voucher.findFirstOrThrow({ where: { payrollRunId: d.id } });
    expect(Number(v.amount)).toBe(630);
    expect((await tech.agent.get('/api/v1/admin/hr/payroll')).status).toBe(403);
  });
});
