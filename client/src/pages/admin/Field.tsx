import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAdminQuery, useFilters, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Button, ButtonA, ErrorState, Icon, Input, Select, SkeletonRows, Tag } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, displayPhone, formatDate } from '../../lib/format';
import { REPORT_STATUS_LABEL, reportTone, type ReportStatus } from '../../lib/inspection';
import { statusTone, type SrStatus } from '../../lib/siteServices';
import { useDocumentTitle } from '../../lib/useAsync';

type Visit = {
  id: string;
  number: number;
  status: SrStatus;
  statusLabel: string;
  statusReason: string | null;
  scheduledAt: string;
  name: string;
  phone: string;
  phone2: string | null;
  area: string;
  address: string;
  lat: number | null;
  lng: number | null;
  propertyType: string;
  description: string;
  problemLocation: string | null;
  notes: string | null;
  adminNotes: string | null;
  services: { name: string; includes?: string[] }[];
  problems: { name: string }[];
  devices: { name: string }[];
  urgency: string;
  technician: { name: string } | null;
  property: { id: string; code: string; title: string; sizeSqm: number | null; floors: number | null; ageYears: number | null } | null;
  inspectionReports: { id: string; number: string; version: number; status: ReportStatus; completion: number | null }[];
  templates?: { id: string; name: string; slug: string }[];
};

const SCOPES = [
  ['upcoming', 'القادمة والجارية'],
  ['today', 'اليوم'],
  ['done', 'المنجزة'],
  ['all', 'الكل'],
] as const;

/** زياراتي (الفني): قائمة مبسطة للتابلت والهاتف */
export function FieldList() {
  useDocumentTitle('زياراتي الميدانية');
  const f = useFilters(['scope'] as const);
  const scope = f.values.scope || 'upcoming';
  const q = useAdminQuery(() => api.get<Visit[]>('/admin/field/visits', { scope }), [scope], { keep: true });
  return (
    <AdminPage title="الزيارات الميدانية" description="زياراتك المعيّنة — افتح الزيارة لتسجيل الوصول وتعبئة التقرير">
      <div className="mb-4 flex gap-1 overflow-x-auto">
        {SCOPES.map(([k, l]) => (
          <button key={k} type="button" onClick={() => f.set({ scope: k === 'upcoming' ? '' : k })} className={cx('min-h-[44px] shrink-0 rounded-lg px-4 text-sm', scope === k ? 'bg-ink font-semibold text-bg' : 'bg-subtle text-muted')}>
            {l}
          </button>
        ))}
      </div>
      {q.error ? (
        <ErrorState message={q.error.message} onRetry={q.retry} />
      ) : !q.data ? (
        <SkeletonRows rows={4} />
      ) : q.data.length === 0 ? (
        <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا توجد زيارات.</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {q.data.map((v) => (
            <li key={v.id}>
              <Link to={`/admin/field/${v.id}`} className="block rounded-2xl border border-line bg-surface p-4 transition-shadow hover:shadow-lift">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold">#{v.number} — {v.services.map((s) => s.name).join('، ')}</p>
                  <Tag tone={statusTone(v.status)}>{v.statusLabel}</Tag>
                </div>
                <p className="mt-1 text-sm">{formatDate(v.scheduledAt, true)}</p>
                <p className="text-sm text-muted">{v.name} · {v.area}{v.property ? ` · ${v.property.code}` : ''}</p>
                {v.urgency !== 'NORMAL' && <Tag tone="danger">{v.urgency === 'EMERGENCY' ? 'طارئة' : 'عاجلة'}</Tag>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}

/** الزيارة الميدانية: الاتصال والخريطة، تسجيل الحالة، وبدء التقرير */
export function FieldVisit() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<Visit>(`/admin/field/visits/${id}`), [id]);
  const m = useMutation();
  const navigate = useNavigate();
  const [template, setTemplate] = useState('');
  const [note, setNote] = useState('');
  useDocumentTitle(q.data ? `زيارة #${q.data.number}` : 'الزيارة');
  if (q.error) return <AdminPage title="الزيارة"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const v = q.data;
  if (!v) return <AdminPage title="الزيارة"><DetailSkeleton /></AdminPage>;
  const report = v.inspectionReports[0];
  const status = async (s: string) => {
    if (await m.run(s, () => api.post(`/admin/field/visits/${v.id}/status`, { status: s, note }), 'تم التسجيل')) {
      setNote('');
      q.reload();
    }
  };
  const map = v.lat != null && v.lng != null ? `https://www.google.com/maps/dir/?api=1&destination=${v.lat},${v.lng}` : null;
  const defaultTpl = v.templates?.find((t) => t.slug === (v.services.some((s) => /شامل|شراء/.test(s.name)) ? 'pre-purchase' : 'existing-property'))?.id ?? v.templates?.[0]?.id ?? '';

  return (
    <AdminPage
      title={`زيارة #${v.number}`}
      back={{ to: '/admin/field', label: 'زياراتي' }}
      meta={<Tag tone={statusTone(v.status)}>{v.statusLabel}</Tag>}
      actions={
        <>
          <ButtonA href={`tel:${v.phone}`} variant="outline" size="sm"><Icon name="phone" className="h-4 w-4" /> اتصال</ButtonA>
          {map && <ButtonA href={map} target="_blank" rel="noreferrer" variant="outline" size="sm"><Icon name="navigation" className="h-4 w-4" /> الاتجاهات</ButtonA>}
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="تفاصيل الزيارة">
            <dl className="grid gap-2 text-[15px] sm:grid-cols-2">
              <div><dt className="text-xs text-muted">الموعد</dt><dd>{formatDate(v.scheduledAt, true)}</dd></div>
              <div><dt className="text-xs text-muted">العميل</dt><dd>{v.name} · <span className="ltr">{displayPhone(v.phone)}</span>{v.phone2 && <> / <span className="ltr">{displayPhone(v.phone2)}</span></>}</dd></div>
              <div><dt className="text-xs text-muted">العقار</dt><dd>{v.property ? `${v.property.title} (${v.property.code})` : v.propertyType}</dd></div>
              <div><dt className="text-xs text-muted">العنوان</dt><dd>{v.area} — {v.address}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted">الخدمة</dt><dd>{v.services.map((s) => s.name).join('، ')}</dd></div>
              {v.problems.length > 0 && <div className="sm:col-span-2"><dt className="text-xs text-muted">سبب الطلب</dt><dd>{v.problems.map((p) => p.name).join('، ')}</dd></div>}
              {v.devices.length > 0 && <div className="sm:col-span-2"><dt className="text-xs text-muted">الأجهزة المطلوبة</dt><dd>{v.devices.map((d) => d.name).join('، ')}</dd></div>}
              <div className="sm:col-span-2"><dt className="text-xs text-muted">وصف العميل</dt><dd className="whitespace-pre-line">{v.description}</dd></div>
              {v.adminNotes && <div className="sm:col-span-2 rounded-lg bg-warn/10 p-2"><dt className="text-xs text-muted">تعليمات للفريق</dt><dd className="whitespace-pre-line">{v.adminNotes}</dd></div>}
            </dl>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="الحالة الميدانية">
            <div className="grid gap-2">
              <Button variant="outline" loading={m.pending === 'EN_ROUTE'} onClick={() => status('EN_ROUTE')}>في الطريق</Button>
              <Button variant="outline" loading={m.pending === 'VISIT_IN_PROGRESS'} onClick={() => status('VISIT_IN_PROGRESS')}>وصلت — بدء الزيارة</Button>
              <Button variant="outline" loading={m.pending === 'INSPECTED'} onClick={() => status('INSPECTED')}>انتهى الفحص</Button>
              <Input label="سبب تعذّر التنفيذ" value={note} onChange={(e) => setNote(e.target.value)} error={m.fieldErrors.note} />
              <Button variant="ghost" className="text-danger" loading={m.pending === 'VISIT_FAILED'} onClick={() => status('VISIT_FAILED')}>تعذّر تنفيذ الزيارة</Button>
            </div>
          </Panel>
          <Panel title="التقرير الفني">
            {report ? (
              <div className="space-y-2">
                <p className="text-sm"><span className="ltr">{report.number}</span> · إصدار {report.version}</p>
                <Tag tone={reportTone(report.status)}>{REPORT_STATUS_LABEL[report.status]}</Tag>
                {report.completion != null && <p className="text-sm text-muted">الاكتمال {report.completion}%</p>}
                <Button block onClick={() => navigate(`/admin/inspection/${report.id}`)}>فتح التقرير</Button>
              </div>
            ) : (
              <div className="space-y-2">
                <Select label="نموذج الفحص" value={template || defaultTpl} onChange={(e) => setTemplate(e.target.value)}>
                  {v.templates?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
                <Button
                  block
                  loading={m.pending === 'create'}
                  onClick={async () => {
                    const r = await m.run('create', () => api.post<{ id: string }>('/admin/inspection/reports', { requestId: v.id, templateId: template || defaultTpl }));
                    if (r) navigate(`/admin/inspection/${r.id}`);
                  }}
                >
                  بدء تعبئة التقرير
                </Button>
              </div>
            )}
          </Panel>
        </div>
      </div>
    </AdminPage>
  );
}

type QueueRow = {
  id: string;
  number: string;
  version: number;
  status: ReportStatus;
  score: number | null;
  completion: number | null;
  hasCritical: boolean;
  grade: string | null;
  updatedAt: string;
  template: { name: string };
  request: { id: string; number: number; name: string; property: { code: string; title: string } | null; technician: { name: string } | null };
};

/** التقارير الفنية: قائمة المراجعة والاعتماد */
export function InspectionQueue() {
  useDocumentTitle('التقارير الفنية');
  const f = useFilters(['status'] as const);
  const q = useAdminQuery(() => api.get<QueueRow[]>('/admin/inspection/reports', { status: f.values.status || undefined }), [f.values.status], { keep: true });
  return (
    <AdminPage title="التقارير الفنية" description="مراجعة واعتماد تقارير الفحص — النتائج محسوبة تلقائيًا (Auto Score)" actions={<Link className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300" to="/admin/inspection-templates">النماذج والأوزان ←</Link>}>
      <div className="mb-4 flex flex-wrap gap-1">
        {[['', 'الكل'], ['IN_REVIEW', 'بانتظار المراجعة'], ['TECH_APPROVED', 'بانتظار الاعتماد النهائي'], ['DRAFT', 'مسودات'], ['APPROVED', 'معتمدة']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => f.set({ status: k })} className={cx('min-h-[40px] rounded-lg px-3 text-sm', (f.values.status || '') === k ? 'bg-ink text-bg' : 'bg-subtle text-muted')}>{l}</button>
        ))}
      </div>
      {!q.data ? (
        <SkeletonRows rows={5} />
      ) : q.data.length === 0 ? (
        <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا توجد تقارير.</p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {q.data.map((r) => (
            <li key={r.id}>
              <Link to={`/admin/inspection/${r.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-subtle/60">
                <span className="min-w-0">
                  <span className="block font-semibold"><span className="ltr">{r.number}</span> · {r.template.name}{r.version > 1 && ` (إصدار ${r.version})`}</span>
                  <span className="text-sm text-muted">زيارة #{r.request.number} — {r.request.name}{r.request.property && ` · ${r.request.property.code}`} · {r.request.technician?.name ?? '—'}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  {r.score != null && <span className={cx('rounded-lg px-2 py-1 text-sm font-bold tabular-nums', r.hasCritical ? 'bg-danger text-white' : 'bg-subtle')}>{r.score}</span>}
                  {r.hasCritical && <Tag tone="danger">عيوب حرجة</Tag>}
                  <Tag tone={reportTone(r.status)}>{REPORT_STATUS_LABEL[r.status]}</Tag>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}
