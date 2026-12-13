import request from 'supertest';
import { app, createAdmin, prisma, resetDb } from './helpers';

const login = (email: string, password = 'Strong#Pass2026') => request(app).post('/api/v1/auth/admin/login').send({ email, password });

describe('دخول الموظف برقم الهاتف', () => {
  beforeAll(async () => {
    await resetDb();
    const admin = await createAdmin();
    const mk = (username: string, phone: string) =>
      admin.post('/api/v1/admin/users').send({ name: 'فني', phone, username, password: 'Strong#Pass2026', role: 'STAFF', jobRole: 'TECHNICIAN', active: true });
    expect((await mk('tech111111', '0791111111')).status).toBe(201);
    expect((await mk('tech222222', '0792222222')).status).toBe(201);
    expect((await mk('tech222223', '+962 79 222 2222')).status).toBe(201);
    expect((await mk('tech545545', '+0794545545')).status).toBe(201);
  });
  afterAll(() => prisma.$disconnect());

  it('يدخل برقم هاتفه بأي صيغة', async () => {
    expect((await login('0791111111')).status).toBe(200);
    expect((await login('+962791111111')).status).toBe(200);
    expect((await login('٠٧٩١١١١١١١')).status).toBe(200);
  });
  it('رقم مخزّن بصيغة +07 يعمل', async () => {
    expect((await login('0794545545')).status).toBe(200);
  });
  it('كلمة مرور خاطئة تُرفض', async () => {
    expect((await login('0791111111', 'Wrong#Pass2026')).status).toBe(401);
  });
  it('رقم مشترك بين حسابين لا يُستخدم للدخول', async () => {
    expect((await login('0792222222')).status).toBe(401);
    expect((await login('tech222222')).status).toBe(200);
  });
  it('اسم الشخص بالعربي يعطي رسالة واضحة', async () => {
    const r = await login('عبدالحق');
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('وليس اسم الشخص');
  });
});
