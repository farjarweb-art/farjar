import request from 'supertest';
import bcrypt from 'bcryptjs';
import { seedServices } from '../prisma/seedServices';
import { seedTemplates } from '../prisma/seedTemplates';
import { computeScore, type Snapshot } from '../src/services/autoScore';
import { app, createAdmin, createCustomer, nextWorkingDate, prisma, resetDb } from './helpers';

/** FARJAR OS — اختبارات قبول المرحلة الثانية (البند 27: اختبار الفحص واختبار عرض السعر) */
let admin: Awaited<ReturnType<typeof createAdmin>>;
let customer: ReturnType<typeof request.agent>;
let tech: ReturnType<typeof request.agent>;
let supervisor: ReturnType<typeof request.agent>;
let requestId: string;
let otherRequestId: string;

async function staff(username: string, jobRole: string) {
  const res = await admin.post('/api/v1/admin/users').send({ name: username, username, role: 'STAFF', jobRole, password: 'Strong#Pass2026' });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/admin/login').send({ email: username, password: 'Strong#Pass2026' });
  return { agent, id: res.body.data.id as string };
}

beforeAll(async () => {
  await resetDb();
  await seedServices(prisma);
  await seedTemplates(prisma);
  admin = await createAdmin();
  const cat = (await request(app).get('/api/v1/site-services')).body.data;
  const basic = cat.services.find((s: { slug: string }) => s.slug === 'basic-package');
  const detail = (await request(app).get('/api/v1/site-services/basic-package')).body.data;
  customer = await createCustomer({ name: 'مشتري', phone: '0796666666' });
  const book = (time: string, offset: number) =>
    customer.post('/api/v1/site-services/requests').send({
      serviceIds: [basic.id], zoneId: cat.zones.find((z: { name: string }) => z.name === 'عمّان').id, problemIds: [detail.service.problems[0].id], deviceIds: [], requestType: 'INSPECTION_REPORT',
      name: 'مشتري', phone: '0796666666', phone2: '0786666666', clientType: 'INDIVIDUAL', propertyType: 'شقة سكنية', area: 'الرابية', address: `شارع ${offset}`,
      lat: 31.96 + offset / 1000, lng: 35.86, description: 'فحص قبل الشراء', date: nextWorkingDate(2, offset), time, expectedTotal: 50, acceptTerms: true,
    });
  requestId = (await book('09:00', 1)).body.data.id;
  otherRequestId = (await book('11:00', 2)).body.data.id;
  const t = await staff('tech1', 'TECHNICIAN');
  tech = t.agent;
  supervisor = (await staff('super1', 'TECH_SUPERVISOR')).agent;
  const techRec = await prisma.technician.findUniqueOrThrow({ where: { userId: t.id } });
  await admin.patch(`/api/v1/admin/service-requests/${requestId}`).send({ technicianId: techRec.id });
});
afterAll(() => prisma.$disconnect());

describe('Auto Score', () => {
  const snap: Snapshot = {
    templateId: 't',
    templateName: 'x',
    bands: [],
    sections: [
      { code: 'A', name: 'إنشائي', weight: 60, critical: true, items: [{ id: 'a1', name: 'a1', essential: true }, { id: 'a2', name: 'a2', essential: false }] },
      { code: 'B', name: 'تشطيبات', weight: 40, critical: false, items: [{ id: 'b1', name: 'b1', essential: false }, { id: 'b2', name: 'b2', essential: false }, { id: 'b3', name: 'b3', essential: false }] },
    ],
  };

  it('يحسب الأقسام والنتيجة من البنود المفحوصة، ويستبعد N/A من المقام، ولا يعتبر NI ناجحًا', () => {
    const s = computeScore(snap, [
      { itemId: 'a1', score: '4' },
      { itemId: 'a2', score: '2' },
      { itemId: 'b1', score: '4' },
      { itemId: 'b2', score: 'NA' },
      { itemId: 'b3', score: 'NI' },
    ]);
    // A: (4+2)/2=3 → 3/4×60=45 · B: مفحوص 1 من 2 منطبقين (نصف) → مقيّم: 4/4×40=40 → 85/100
    expect(s.sections.map((x) => x.points)).toEqual([45, 40]);
    expect(s.score).toBe(85);
    expect(s.grade).toBe('جيد');
    expect(s.completion).toBe(75);
    expect(s.notInspected.map((x) => x.itemId)).toEqual(['b3']);
  });

  it('قاعدة التغطية: قسم فُحص أقل من نصف بنوده لا يُقيَّم ويُستبعد وزنه', () => {
    const s = computeScore(snap, [
      { itemId: 'a1', score: '4' },
      { itemId: 'a2', score: '4' },
      { itemId: 'b1', score: '0' },
      { itemId: 'b2', score: 'NI' },
      { itemId: 'b3', score: 'NI' },
    ]);
    expect(s.sections[1].rated).toBe(false);
    expect(s.score).toBe(100);
    // لكن البند الصفري يبقى ظاهرًا ولا يخفيه المعدل
    expect(s.hasCritical).toBe(true);
    expect(s.grade).toBe('توجد عيوب حرجة');
  });

  it('درجة 1 في قسم حرج تجعل التقييم "توجد عيوب حرجة" مهما كانت النتيجة', () => {
    const s = computeScore(snap, [
      { itemId: 'a1', score: '1' },
      { itemId: 'a2', score: '4' },
      { itemId: 'b1', score: '4' },
      { itemId: 'b2', score: '4' },
      { itemId: 'b3', score: '4' },
    ]);
    expect(s.score).toBeGreaterThan(70);
    expect(s.grade).toBe('توجد عيوب حرجة');
  });
});

describe('دورة الفحص الكاملة', () => {
  let reportId: string;
  let rev: number;
  let tpl: { id: string; sections: { code: string; weight: number; items: { id: string; essential: boolean }[] }[] };

  it('الفني يرى زيارته فقط بلا أسعار، ويسجل في الطريق وبدء الزيارة', async () => {
    const list = (await tech.get('/api/v1/admin/field/visits').query({ scope: 'all' })).body.data;
    expect(list.map((v: { id: string }) => v.id)).toEqual([requestId]);
    expect(list[0].total).toBeUndefined();
    expect((await tech.get(`/api/v1/admin/field/visits/${otherRequestId}`)).status).toBe(404);
    expect((await tech.post(`/api/v1/admin/field/visits/${requestId}/status`).send({ status: 'EN_ROUTE' })).status).toBe(200);
    expect((await tech.post(`/api/v1/admin/field/visits/${requestId}/status`).send({ status: 'VISIT_IN_PROGRESS' })).status).toBe(200);
  });

  it('الفني ينشئ تقريرًا من نموذج "قبل الشراء" — تقرير واحد فعّال للزيارة، ولا يصل لزيارة غيره', async () => {
    const t = (await tech.get('/api/v1/admin/inspection/templates')).body.data;
    expect(t.templates).toHaveLength(10);
    tpl = t.templates.find((x: { slug: string }) => x.slug === 'pre-purchase');
    expect(tpl.sections.reduce((a: number, s: { weight: number }) => a + s.weight, 0)).toBe(100);
    const res = await tech.post('/api/v1/admin/inspection/reports').send({ requestId, templateId: tpl.id });
    expect(res.status).toBe(201);
    reportId = res.body.data.id;
    expect((await tech.post('/api/v1/admin/inspection/reports').send({ requestId, templateId: tpl.id })).status).toBe(409);
    expect((await tech.post('/api/v1/admin/inspection/reports').send({ requestId: otherRequestId, templateId: tpl.id })).status).toBe(404);
    const r = (await tech.get(`/api/v1/admin/inspection/reports/${reportId}`)).body.data;
    expect(r.number).toMatch(/^RPT-\d{4}-\d{5}$/);
    rev = r.rev;
  });

  it('الحفظ يحسب Auto Score، ويرفض نسخة قديمة (تعارض جهازين أو بعد انقطاع الإنترنت)', async () => {
    const items = tpl.sections.flatMap((s) => s.items);
    const firstEssential = tpl.sections[0].items.find((i) => i.essential)!;
    const results = items.map((i) => ({ itemId: i.id, score: i.id === firstEssential.id ? 'NI' : '3', reason: i.id === firstEssential.id ? 'مغطى بالأثاث' : '' }));
    const ok = await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({
      rev, results,
      measurements: [{ sectionCode: 'B', kind: 'رطوبة جدار', location: 'غرفة النوم', value: '18', unit: '%', device: 'جهاز قياس الرطوبة', reference: '12%' }],
      issues: [{ sectionCode: 'B', location: 'سقف الحمام', description: 'بقعة رطوبة', cause: 'تسرب من الطابق العلوي', certainty: 'NEEDS_TESTING', severity: 'MEDIUM', action: 'فحص تمديدات الطابق العلوي', estCost: 120 }],
      devicesUsed: ['كاميرا حرارية'], summary: 'حالة جيدة عمومًا',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.score).toBe(75);
    expect(ok.body.data.completion).toBeLessThan(100);
    // حفظ من جهاز آخر بنسخة قديمة
    const stale = await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, summary: 'نسخة قديمة' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.code).toBe('STALE');
    rev = ok.body.data.rev;
  });

  it('لا يرسل للمراجعة وفيه بند غير مقيّم، أو N/A بدون سبب', async () => {
    const tplItem = tpl.sections[1].items[0];
    await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, results: [{ itemId: tplItem.id, score: 'NA', reason: '' }] });
    const r = (await tech.get(`/api/v1/admin/inspection/reports/${reportId}`)).body.data;
    rev = r.rev;
    const bad = await tech.post(`/api/v1/admin/inspection/reports/${reportId}/submit`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.code).toBe('REASON_REQUIRED');
    rev = (await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, results: [{ itemId: tplItem.id, score: 'NA', reason: 'لا يوجد عزل ظاهر' }] })).body.data.rev;
    expect((await tech.post(`/api/v1/admin/inspection/reports/${reportId}/submit`)).status).toBe(200);
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } })).status).toBe('REPORT_IN_REVIEW');
    // بعد الإرسال يُقفل على الفني
    expect((await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev, summary: 'تعديل' })).status).toBe(409);
  });

  it('الفني لا يراجع ولا يعتمد تقريره؛ المشرف يعيده للتعديل ثم يعتمده فنيًا', async () => {
    expect((await tech.post(`/api/v1/admin/inspection/reports/${reportId}/review`).send({ decision: 'approve' })).status).toBe(403);
    expect((await supervisor.post(`/api/v1/admin/inspection/reports/${reportId}/review`).send({ decision: 'changes' })).status).toBe(400);
    expect((await supervisor.post(`/api/v1/admin/inspection/reports/${reportId}/review`).send({ decision: 'changes', note: 'أضف صورة البقعة' })).status).toBe(200);
    const r = (await tech.get(`/api/v1/admin/inspection/reports/${reportId}`)).body.data;
    expect(r.status).toBe('CHANGES_REQUESTED');
    rev = (await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev: r.rev, summary: 'أضيفت الصورة' })).body.data.rev;
    await tech.post(`/api/v1/admin/inspection/reports/${reportId}/submit`);
    expect((await supervisor.post(`/api/v1/admin/inspection/reports/${reportId}/review`).send({ decision: 'approve' })).status).toBe(200);
    // المشرف لا يملك الاعتماد النهائي
    expect((await supervisor.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({})).status).toBe(403);
  });

  it('الاعتماد النهائي يتطلب استثناءً موثقًا لبند أساسي غير مفحوص، ثم يظهر للعميل مع رمز تحقق عام', async () => {
    const no = await admin.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({});
    expect(no.status).toBe(400);
    expect(no.body.error.details.code).toBe('ESSENTIAL_NI');
    const yes = await admin.post(`/api/v1/admin/inspection/reports/${reportId}/approve`).send({ exceptionNote: 'تعذر الوصول — مذكور في حدود الفحص' });
    expect(yes.status).toBe(200);
    const token = yes.body.data.verifyToken;
    const v = (await request(app).get(`/api/v1/verify/${token}`)).body.data;
    expect(v).toMatchObject({ valid: true, version: 1, score: 75 });
    expect(JSON.stringify(v)).not.toContain('0796666666');
    const mine = await customer.get(`/api/v1/account/service-requests/${requestId}/inspection-report`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.issues[0].certainty).toBe('NEEDS_TESTING');
    expect(mine.body.data.reviewNote).toBeUndefined();
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: requestId } })).status).toBe('REPORT_SENT');
  });

  it('تعديل تقرير معتمد ينشئ إصدارًا جديدًا ويُبقي القديم؛ اعتماد الجديد يجعل القديم "مستبدلًا"', async () => {
    expect((await tech.put(`/api/v1/admin/inspection/reports/${reportId}`).send({ rev: 99, summary: 'x' })).status).toBe(409);
    expect((await tech.post(`/api/v1/admin/inspection/reports/${reportId}/revise`).send({})).status).toBe(400);
    const nv = await tech.post(`/api/v1/admin/inspection/reports/${reportId}/revise`).send({ reason: 'تصحيح قراءة الرطوبة' });
    expect(nv.status).toBe(201);
    expect(nv.body.data.version).toBe(2);
    const v2 = (await tech.get(`/api/v1/admin/inspection/reports/${nv.body.data.id}`)).body.data;
    expect(v2.versions).toHaveLength(2);
    expect(v2.changeReason).toBe('تصحيح قراءة الرطوبة');
    await tech.put(`/api/v1/admin/inspection/reports/${v2.id}`).send({ rev: v2.rev, measurements: [{ kind: 'رطوبة جدار', value: '16', unit: '%' }] });
    await tech.post(`/api/v1/admin/inspection/reports/${v2.id}/submit`);
    await supervisor.post(`/api/v1/admin/inspection/reports/${v2.id}/review`).send({ decision: 'approve' });
    expect((await admin.post(`/api/v1/admin/inspection/reports/${v2.id}/approve`).send({ exceptionNote: 'كما في الإصدار السابق' })).status).toBe(200);
    expect((await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } })).status).toBe('SUPERSEDED');
    const old = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } });
    const v = (await request(app).get(`/api/v1/verify/${old.verifyToken}`)).body.data;
    expect(v).toMatchObject({ valid: false, superseded: true, latestVersion: 2 });
  });

  it('تغيير الأوزان من الإدارة لا يغيّر نتائج التقارير السابقة، ويُوثَّق المعتمد', async () => {
    const t = (await admin.get('/api/v1/admin/inspection/templates')).body.data.templates.find((x: { slug: string }) => x.slug === 'pre-purchase');
    const sections = t.sections.map((s: { code: string; name: string; weight: number; critical: boolean; items: { id: string; name: string; essential: boolean; active: boolean }[] }, i: number) => ({
      ...s,
      weight: i === 0 ? s.weight + 5 : i === 1 ? s.weight - 5 : s.weight,
    }));
    expect((await supervisor.put(`/api/v1/admin/inspection/templates/${t.id}`).send({ ...t, sections })).status).toBe(403);
    expect((await admin.put(`/api/v1/admin/inspection/templates/${t.id}`).send({ ...t, sections: sections.map((s: { weight: number }) => ({ ...s, weight: 1 })) })).status).toBe(400);
    expect((await admin.put(`/api/v1/admin/inspection/templates/${t.id}`).send({ ...t, sections, reason: 'اعتماد المهندس' })).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entity: 'inspection_template', action: 'update' } });
    expect(log.reason).toBe('اعتماد المهندس');
    const old = await prisma.inspectionReport.findUniqueOrThrow({ where: { id: reportId } });
    expect(Number(old.score)).toBe(75);
    expect((old.snapshot as unknown as Snapshot).sections[0].weight).toBe(25);
  });
});

describe('عروض الأسعار والموافقات', () => {
  let quoteId: string;

  it('العرض يحتاج اعتمادًا قبل الإرسال لمن لا يملك صلاحية الاعتماد', async () => {
    const svc = (await staff('cs1', 'TECH_SUPERVISOR')).agent;
    const body = { title: 'إصلاح الرطوبة', items: [{ description: 'عزل', qty: 10, unitPrice: 12, kind: 'LABOR' }], paymentTerms: '50% مقدم', warranty: 'سنة', durationDays: 5, validUntil: nextWorkingDate(20), send: true };
    expect((await svc.post(`/api/v1/admin/service-requests/${requestId}/quotes`).send(body)).status).toBe(400);
    const created = await svc.post(`/api/v1/admin/service-requests/${requestId}/quotes`).send({ ...body, send: false });
    expect(created.status).toBe(201);
    quoteId = created.body.data.id;
    await svc.post(`/api/v1/admin/service-requests/${requestId}/quotes/${quoteId}/submit`);
    expect((await svc.post(`/api/v1/admin/service-requests/${requestId}/quotes/${quoteId}/send`)).status).toBe(400);
    expect((await admin.post(`/api/v1/admin/service-requests/${requestId}/quotes/${quoteId}/approve`)).status).toBe(200);
    expect((await svc.post(`/api/v1/admin/service-requests/${requestId}/quotes/${quoteId}/send`)).status).toBe(200);
  });

  it('العميل يشاهد العرض، وتعديل العرض بعد إرساله ينشئ نسخة جديدة ولا تنتقل الموافقة للقديمة', async () => {
    const d = (await customer.get(`/api/v1/account/service-requests/${requestId}`)).body.data;
    expect(d.quotes[0].status).toBe('VIEWED');
    expect(d.inspectionReports[0].version).toBe(2);
    const v2 = await admin.patch(`/api/v1/admin/service-requests/${requestId}/quotes/${quoteId}`).send({
      title: 'إصلاح الرطوبة', items: [{ description: 'عزل', qty: 10, unitPrice: 10 }], paymentTerms: '50% مقدم', validUntil: nextWorkingDate(20), send: true,
    });
    expect(v2.status).toBe(200);
    expect(v2.body.data.version).toBe(2);
    const old = await customer.post(`/api/v1/account/service-requests/${requestId}/quotes/${quoteId}/accept`);
    expect(old.status).toBe(400);
    expect(old.body.error.details.code).toBe('QUOTE_REVISED');
    const acc = await customer.post(`/api/v1/account/service-requests/${requestId}/quotes/${v2.body.data.id}/accept`).set('User-Agent', 'Tablet');
    expect(acc.status).toBe(200);
    // الضغط مرة أخرى لا يكرر الموافقة
    expect((await customer.post(`/api/v1/account/service-requests/${requestId}/quotes/${v2.body.data.id}/accept`)).status).toBe(400);
    const ap = await prisma.quoteApproval.findMany({ where: { quoteId: v2.body.data.id } });
    expect(ap).toHaveLength(1);
    expect(ap[0]).toMatchObject({ version: 2, decision: 'ACCEPT', userAgent: 'Tablet' });
    expect(Number(ap[0].total)).toBe(100);
    expect(await prisma.quoteApproval.count({ where: { quoteId } })).toBe(0);
    // لا يُعدَّل عرض مقبول
    expect((await admin.patch(`/api/v1/admin/service-requests/${requestId}/quotes/${v2.body.data.id}`).send({ items: [{ description: 'x', qty: 1, unitPrice: 1 }] })).status).toBe(400);
  });
});

describe('لوحة الفني', () => {
  it('حساب الفني لا يرى طلبات المعاينات العامة ولا المالية', async () => {
    expect((await tech.get('/api/v1/admin/service-requests')).status).toBe(403);
    expect((await tech.get('/api/v1/admin/finance/payments')).status).toBe(403);
    void bcrypt;
  });
});
