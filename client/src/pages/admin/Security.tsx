import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, Panel } from '../../components/admin/ui';
import { Button, buttonClass, Input, Tag } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

/** أمان الحساب: المصادقة الثنائية لكل موظف، وتصدير بيانات الشركة للمالك */
export default function Security() {
  useDocumentTitle('أمان الحساب');
  const { admin } = useAdmin();
  const q = useAdminQuery(() => api.get<{ enabled: boolean; enabledAt: string | null }>('/auth/admin/mfa'), []);
  const m = useMutation();
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [img, setImg] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (setup) QRCode.toDataURL(setup.otpauth, { margin: 1, width: 240 }).then(setImg).catch(() => setImg(''));
  }, [setup]);

  const enabled = q.data?.enabled;
  return (
    <AdminPage title="أمان الحساب" description="المصادقة الثنائية تحمي الحساب حتى لو عُرفت كلمة المرور">
      <div className="grid max-w-3xl gap-4">
        <Panel title="المصادقة الثنائية (تطبيق المصادقة)" actions={enabled ? <Tag tone="success">مفعّلة</Tag> : <Tag tone="sand">غير مفعّلة</Tag>}>
          {enabled ? (
            <div className="space-y-3">
              <p className="text-sm text-muted">مفعّلة منذ {q.data?.enabledAt ? formatDate(q.data.enabledAt) : '—'}. عند الدخول يُطلب الرمز من تطبيق المصادقة على هاتفك.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="كلمة المرور" type="password" value={password} onChange={(e) => setPassword(e.target.value)} error={m.fieldErrors.password} />
                <Input label="رمز التطبيق" dir="ltr" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} error={m.fieldErrors.code} />
              </div>
              <Button
                variant="outline"
                loading={m.busy}
                onClick={async () => {
                  if (await m.run('off', () => api.post('/auth/admin/mfa/disable', { code, password }), 'تم إيقاف المصادقة الثنائية')) {
                    setCode('');
                    setPassword('');
                    q.reload();
                  }
                }}
              >
                إيقاف المصادقة الثنائية
              </Button>
            </div>
          ) : setup ? (
            <div className="space-y-3">
              <ol className="list-decimal space-y-1 ps-5 text-sm">
                <li>افتح تطبيق Google Authenticator أو Microsoft Authenticator.</li>
                <li>امسح الرمز التالي، أو أدخل المفتاح يدويًا.</li>
                <li>اكتب الرمز المكوّن من 6 أرقام لتأكيد التفعيل.</li>
              </ol>
              {img ? <img src={img} alt="رمز إعداد المصادقة الثنائية" className="h-48 w-48 rounded-lg bg-white p-2" /> : <div className="h-48 w-48 animate-pulse rounded-lg bg-subtle" />}
              <p className="text-sm">
                المفتاح: <code className="ltr break-all rounded bg-subtle px-2 py-1">{setup.secret}</code>
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <Input label="الرمز" dir="ltr" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} error={m.fieldErrors.code} />
                <Button
                  loading={m.busy}
                  onClick={async () => {
                    if (await m.run('on', () => api.post('/auth/admin/mfa/enable', { code }), 'تم تفعيل المصادقة الثنائية')) {
                      setSetup(null);
                      setCode('');
                      q.reload();
                    }
                  }}
                >
                  تفعيل
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted">ننصح بتفعيلها لحسابات المالك والمدير التنفيذي والمحاسب، وأي حساب يرى بيانات مالية أو بيانات عملاء.</p>
              <Button loading={m.busy} onClick={async () => setSetup((await m.run('setup', () => api.post<{ secret: string; otpauth: string }>('/auth/admin/mfa/setup'))) ?? null)}>
                بدء التفعيل
              </Button>
            </div>
          )}
        </Panel>

        {admin?.role === 'ADMIN' && (
          <Panel title="تصدير بيانات الشركة">
            <p className="mb-3 text-sm text-muted">
              ملف JSON بكل جداول النظام (بدون كلمات المرور وأسرار الدخول) — احفظه في مكان آمن خارج الخادم. تُسجَّل كل عملية تصدير في سجل التدقيق.
            </p>
            <a className={buttonClass('outline')} href="/api/v1/admin/system/export">تنزيل نسخة كاملة</a>
          </Panel>
        )}
      </div>
    </AdminPage>
  );
}
