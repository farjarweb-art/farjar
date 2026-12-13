import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAdminQuery, useFilters, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Alert, Button, ButtonA, ErrorState, Icon, Input, Select, SkeletonRows, Tag } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, displayPhone, formatDate } from '../../lib/format';
import { REPORT_STATUS_LABEL, reportTone, type ReportStatus } from '../../lib/inspection';
import { statusTone, type SrStatus } from '../../lib/siteServices';
import { useDocumentTitle } from '../../lib/useAsync';

type Visit = {
  id: string;
  customerId: string;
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

/** تبويبات واجهة الفني: الزيارات، العملاء، التقارير — أزرار كبيرة مناسبة للمس */
export function FieldTabs() {
  const path = window.location.pathname.replace(/\/$/, '');
  const tabs = [['/admin/field', 'زياراتي'], ['/admin/field/customers', 'عملائي وعقاراتهم'], ['/admin/field/reports', 'تقاريري']];
  return (
    <nav className="mb-4 grid grid-cols-3 gap-1 rounded-xl bg-subtle p-1" aria-label="أقسام العمل الميداني">
      {tabs.map(([to, l]) => (
        <Link key={to} to={to} className={cx('grid min-h-[48px] place-items-center rounded-lg px-2 text-center text-[15px] font-semibold', path === to ? 'bg-surface shadow-sm' : 'text-muted')}>{l}</Link>
      ))}
    </nav>
  );
}

/** زياراتي (الفني): قائمة مبسطة للتابلت والهاتف */
export function FieldList() {
  useDocumentTitle('زياراتي الميدانية');
  const f = useFilters(['scope'] as const);
  const scope = f.values.scope || 'upcoming';
  const q = useAdminQuery(() => api.get<Visit[]>('/admin/field/visits', { scope }), [scope], { keep: true });
  const me = useAdminQuery(() => api.get<{ all: boolean; linked: boolean; active: boolean }>('/admin/field/me'), []);
  const notLinked = me.data && !me.data.all && (!me.data.linked || !me.data.active);
  return (
    <AdminPage title="الزيارات الميدانية" description="زياراتك المعيّنة — افتح الزيارة لتسجيل الوصول وتعبئة التقرير">
      <FieldTabs />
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
        <p className="rounded-xl bg-subtle p-6 text-center text-muted">
          {notLinked ? 'حسابك غير مربوط كفني فعّال، لذلك لا تظهر لك زيارات. اطلب من الإدارة تعيين دورك «فني» من صفحة المستخدمين.' : scope === 'upcoming' ? 'لا توجد زيارات مسندة لك حاليًا. عند تعيينك على زيارة يصلك إشعار وتظهر هنا.' : 'لا توجد زيارات.'}
        </p>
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
                <span className="mt-2 flex flex-wrap gap-1.5">
                  {v.urgency !== 'NORMAL' && <Tag tone="danger">{v.urgency === 'EMERGENCY' ? 'طارئة' : 'عاجلة'}</Tag>}
                  {v.inspectionReports[0] ? <Tag tone={reportTone(v.inspectionReports[0].status)}>الفحص: {REPORT_STATUS_LABEL[v.inspectionReports[0].status]}</Tag> : <Tag>لم يبدأ الفحص</Tag>}
                </span>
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
  const [params] = useSearchParams();
  const arrived = params.get('arrived') === '1';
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
      {arrived && (
        <Alert tone="success" className="mb-4">تم تسجيل وصولك بمسح رمز العقار، وبدأت الزيارة. ابدأ تعبئة التقرير من «التقرير الفني».</Alert>
      )}
      {!arrived && ['CONFIRMED', 'TECH_ASSIGNED', 'EN_ROUTE'].includes(v.status) && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-subtle p-3 text-sm">
          <Icon name="camera" className="mt-0.5 h-5 w-5 shrink-0" />
          <span>عند الوصول: اطلب من العميل فتح «عقاراتي» في حسابه، وامسح رمز العقار بكاميرا الآيباد — يُسجَّل وصولك تلقائيًا ويفتح لك الفحص.</span>
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="تفاصيل الزيارة">
            <dl className="grid gap-2 text-[15px] sm:grid-cols-2">
              <div><dt className="text-xs text-muted">الموعد</dt><dd>{formatDate(v.scheduledAt, true)}</dd></div>
              <div><dt className="text-xs text-muted">العميل</dt><dd><Link className="font-semibold text-brand-700 underline dark:text-brand-300" to={`/admin/field/customers/${v.customerId}`}>{v.name}</Link> · <span className="ltr">{displayPhone(v.phone)}</span>{v.phone2 && <> / <span className="ltr">{displayPhone(v.phone2)}</span></>}</dd></div>
              <div><dt className="text-xs text-muted">العقار</dt><dd>{v.property ? <Link className="font-semibold text-brand-700 underline dark:text-brand-300" to={`/admin/field/properties/${v.property.id}`}>{v.property.title} ({v.property.code})</Link> : v.propertyType}</dd></div>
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
              <Button size="lg" variant="outline" loading={m.pending === 'EN_ROUTE'} onClick={() => status('EN_ROUTE')}>في الطريق</Button>
              <Button size="lg" variant="outline" loading={m.pending === 'VISIT_IN_PROGRESS'} onClick={() => status('VISIT_IN_PROGRESS')}>وصلت — بدء الزيارة</Button>
              <Button size="lg" variant="outline" loading={m.pending === 'INSPECTED'} onClick={() => status('INSPECTED')}>انتهى الفحص</Button>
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
                <Button block size="lg" onClick={() => navigate(`/admin/inspection/${report.id}`)}>{report.status === 'DRAFT' || report.status === 'CHANGES_REQUESTED' ? 'متابعة تعبئة الفحص' : 'فتح الفحص'}</Button>
              </div>
            ) : (
              <div className="space-y-2">
                <Select label="نموذج الفحص" value={template || defaultTpl} onChange={(e) => setTemplate(e.target.value)}>
                  {v.templates?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
                <Button
                  block
                  size="lg"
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
  submittedAt: string | null;
  approvedAt: string | null;
  preparedByName: string | null;
  approvedByName: string | null;
  customerName: string;
  reviewNote: string | null;
  template: { name: string };
  request: { id: string; number: number; name: string; customerId: string; property: { id: string; code: string; title: string; area: string } | null; technician: { name: string } | null };
};

function ReportRows({ rows, admin }: { rows: QueueRow[]; admin: boolean }) {
  if (!rows.length) return <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا توجد تقارير.</p>;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
      {rows.map((r) => (
        <li key={r.id}>
          <Link to={`/admin/inspection/${r.id}`} className="grid min-h-[64px] gap-2 px-4 py-3 hover:bg-subtle/60 md:grid-cols-[1.3fr_1fr_1fr_0.9fr_auto] md:items-center">
            <span className="min-w-0">
              <span className="block font-semibold">{r.customerName}</span>
              <span className="block text-xs text-muted"><span className="ltr">{r.number}</span>{r.version > 1 && ` · إصدار ${r.version}`} · زيارة #{r.request.number}</span>
            </span>
            <span className="text-sm"><span className="text-xs text-muted md:hidden">العقار: </span>{r.request.property ? `${r.request.property.title} (${r.request.property.code})` : '—'}</span>
            {admin && <span className="text-sm"><span className="text-xs text-muted md:hidden">الفني: </span>{r.preparedByName ?? '—'}</span>}
            <span className="text-sm text-muted"><span className="text-xs md:hidden">أُرسل: </span>{r.submittedAt ? formatDate(r.submittedAt, true) : 'لم يُرسل بعد'}</span>
            <span className="flex flex-wrap items-center gap-2">
              {r.score != null && <span className={cx('rounded-lg px-2 py-1 text-sm font-bold tabular-nums', r.hasCritical ? 'bg-danger text-white' : 'bg-subtle')}>{r.score}</span>}
              <Tag tone={reportTone(r.status)}>{REPORT_STATUS_LABEL[r.status]}</Tag>
            </span>
            {r.status === 'CHANGES_REQUESTED' && r.reviewNote && <span className="text-xs text-danger md:col-span-5">ملاحظة الإدارة: {r.reviewNote}</span>}
            {r.status === 'APPROVED' && r.approvedByName && <span className="text-xs text-success md:col-span-5">اعتمده {r.approvedByName}{r.approvedAt && ` · ${formatDate(r.approvedAt, true)}`}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** الفحوص الواردة للإدارة: اسم العميل والفني والعقار وتاريخ الإرسال والحالة */
export function InspectionQueue() {
  useDocumentTitle('الفحوص الواردة');
  const f = useFilters(['status'] as const);
  const status = f.values.status || 'IN_REVIEW,TECH_APPROVED';
  const q = useAdminQuery(() => api.get<QueueRow[]>('/admin/inspection/reports', { status: status === 'all' ? undefined : status }), [status], { keep: true });
  return (
    <AdminPage title="الفحوص الواردة من الفنيين" description="افتح الفحص لمراجعته ثم اعتمده أو أعده للفني مع ملاحظة" actions={<Link className="text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300" to="/admin/inspection-templates">النماذج والأوزان ←</Link>}>
      <div className="mb-4 flex flex-wrap gap-1">
        {[['IN_REVIEW,TECH_APPROVED', 'بانتظار مراجعة الإدارة'], ['CHANGES_REQUESTED', 'أُعيدت للفني'], ['DRAFT', 'مسودات قيد التعبئة'], ['APPROVED', 'معتمدة'], ['all', 'الكل']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => f.set({ status: k })} className={cx('min-h-[44px] rounded-lg px-4 text-sm', status === k ? 'bg-ink font-semibold text-bg' : 'bg-subtle text-muted')}>{l}</button>
        ))}
      </div>
      <div className="mb-1 hidden grid-cols-[1.3fr_1fr_1fr_0.9fr_auto] gap-2 px-4 text-xs font-semibold text-muted md:grid">
        <span>العميل</span><span>العقار</span><span>الفني</span><span>تاريخ الإرسال</span><span>الحالة</span>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : <ReportRows rows={q.data} admin />}
    </AdminPage>
  );
}

/** تقاريري (الفني): حالة كل فحص أعددته — مسودة، بانتظار المراجعة، مُعاد، معتمد */
export function MyReports() {
  useDocumentTitle('تقاريري');
  const q = useAdminQuery(() => api.get<QueueRow[]>('/admin/inspection/reports', { mine: 'true' }), [], { keep: true });
  const rows = q.data ?? [];
  const count = (s: ReportStatus[]) => rows.filter((r) => s.includes(r.status)).length;
  return (
    <AdminPage title="تقاريري" description="حالة الفحوص التي أعددتها">
      <FieldTabs />
      {q.data && (
        <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([['مسودات', ['DRAFT']], ['أُعيدت لك', ['CHANGES_REQUESTED']], ['بانتظار الإدارة', ['IN_REVIEW', 'TECH_APPROVED']], ['معتمدة', ['APPROVED']]] as [string, ReportStatus[]][]).map(([l, st]) => (
            <div key={l} className="rounded-xl border border-line bg-surface p-3"><p className="text-xs text-muted">{l}</p><p className="text-2xl font-bold tabular-nums">{count(st)}</p></div>
          ))}
        </div>
      )}
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={4} /> : <ReportRows rows={rows} admin={false} />}
    </AdminPage>
  );
}

type FieldCustomerRow = { id: string; name: string; phone: string; area: string; visits: number; properties: number; nextVisit: string | null; lastVisit: string | null };
type FieldVisitRow = { id: string; number: number; status: SrStatus; statusLabel: string; scheduledAt: string; services: { name: string }[]; inspectionReports: { id: string; number: string; version: number; status: ReportStatus; completion: number | null; submittedAt: string | null; approvedAt: string | null }[] };

function VisitRows({ visits }: { visits: FieldVisitRow[] }) {
  if (!visits.length) return <p className="p-4 text-sm text-muted">لا توجد زيارات مسندة إليك هنا.</p>;
  return (
    <ul className="divide-y divide-line">
      {visits.map((v) => {
        const rep = v.inspectionReports[0];
        return (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span>
              <b>زيارة #{v.number}</b> — {v.services.map((s) => s.name).join('، ')}
              <span className="block text-sm text-muted">{formatDate(v.scheduledAt, true)} · {v.statusLabel}</span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {rep && <Tag tone={reportTone(rep.status)}>{REPORT_STATUS_LABEL[rep.status]}</Tag>}
              {rep ? (
                <Link to={`/admin/inspection/${rep.id}`} className="grid min-h-[44px] place-items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg">{rep.status === 'DRAFT' || rep.status === 'CHANGES_REQUESTED' ? 'متابعة الفحص' : 'عرض الفحص'}</Link>
              ) : (
                <Link to={`/admin/field/${v.id}`} className="grid min-h-[44px] place-items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg">بدء الفحص</Link>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** عملائي: عملاء زياراتي المسندة فقط */
export function FieldCustomers() {
  useDocumentTitle('عملائي');
  const [search, setSearch] = useState('');
  const q = useAdminQuery(() => api.get<FieldCustomerRow[]>('/admin/field/customers', { q: search.trim() || undefined }), [search], { keep: true });
  return (
    <AdminPage title="عملائي" description="العملاء الذين لديك زيارات عندهم — افتح العميل ثم العقار لبدء الفحص">
      <FieldTabs />
      <input className="input mb-4 h-12 text-base" type="search" placeholder="ابحث بالاسم أو الهاتف أو المنطقة" value={search} onChange={(e) => setSearch(e.target.value)} />
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={4} /> : !q.data.length ? <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا يوجد عملاء مسندون إليك.</p> : (
        <ul className="grid gap-3 md:grid-cols-2">
          {q.data.map((c) => (
            <li key={c.id}>
              <Link to={`/admin/field/customers/${c.id}`} className="block min-h-[88px] rounded-2xl border border-line bg-surface p-4 hover:shadow-lift">
                <p className="text-lg font-semibold">{c.name}</p>
                <p className="text-sm text-muted"><span className="ltr">{displayPhone(c.phone)}</span> · {c.area}</p>
                <p className="mt-1 text-sm">{c.properties} عقار · {c.visits} زيارة{c.nextVisit && <> · القادمة {formatDate(c.nextVisit, true)}</>}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}

type FieldCustomerDetail = { id: string; name: string; phone: string; email: string | null; companyName: string | null; properties: { id: string; code: string; title: string; type: string; area: string; address: string }[]; visits: (FieldVisitRow & { propertyId: string | null })[] };

/** ملف العميل (للفني): التواصل والعقارات والزيارات المسندة */
export function FieldCustomer() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<FieldCustomerDetail>(`/admin/field/customers/${id}`), [id]);
  useDocumentTitle(q.data?.name ?? 'العميل');
  if (q.error) return <AdminPage title="العميل" back={{ to: '/admin/field/customers', label: 'عملائي' }}><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const c = q.data;
  if (!c) return <AdminPage title="العميل"><DetailSkeleton /></AdminPage>;
  return (
    <AdminPage title={c.name} back={{ to: '/admin/field/customers', label: 'عملائي' }} actions={<ButtonA href={`tel:${c.phone}`} variant="outline" size="sm"><Icon name="phone" className="h-4 w-4" /> اتصال</ButtonA>}>
      <p className="mb-4 text-sm text-muted"><span className="ltr">{displayPhone(c.phone)}</span>{c.companyName && ` · ${c.companyName}`}</p>
      <h2 className="mb-2 text-base font-bold">العقارات</h2>
      <ul className="mb-6 grid gap-3 md:grid-cols-2">
        {c.properties.map((p) => (
          <li key={p.id}>
            <Link to={`/admin/field/properties/${p.id}`} className="block min-h-[80px] rounded-2xl border border-line bg-surface p-4 hover:shadow-lift">
              <p className="font-semibold">{p.title} <span className="ltr text-xs text-muted">{p.code}</span></p>
              <p className="text-sm text-muted">{p.type} · {p.area} — {p.address}</p>
              <p className="mt-1 text-sm text-brand-700 dark:text-brand-300">فتح العقار والفحص ←</p>
            </Link>
          </li>
        ))}
        {!c.properties.length && <li className="text-sm text-muted">لا يوجد عقار مرتبط بزياراتك.</li>}
      </ul>
      <Panel title="الزيارات المسندة إليك" bodyClassName="p-0"><VisitRows visits={c.visits} /></Panel>
    </AdminPage>
  );
}

type FieldPropertyDetail = { id: string; code: string; title: string; type: string; usage: string; city: string; area: string; address: string; lat: number | null; lng: number | null; sizeSqm: number | null; floors: number | null; ageYears: number | null; notes: string; visits: (FieldVisitRow & { customer: { id: string; name: string; phone: string } })[] };

/** ملف العقار (للفني): بيانات العقار وزياراته وفحوصه */
export function FieldProperty() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<FieldPropertyDetail>(`/admin/field/properties/${id}`), [id]);
  useDocumentTitle(q.data?.title ?? 'العقار');
  if (q.error) return <AdminPage title="العقار" back={{ to: '/admin/field/customers', label: 'عملائي' }}><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const p = q.data;
  if (!p) return <AdminPage title="العقار"><DetailSkeleton /></AdminPage>;
  const owner = p.visits[0]?.customer;
  const map = p.lat != null && p.lng != null ? `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}` : null;
  return (
    <AdminPage
      title={p.title}
      back={owner ? { to: `/admin/field/customers/${owner.id}`, label: owner.name } : { to: '/admin/field/customers', label: 'عملائي' }}
      meta={<Tag tone="dark"><span className="ltr">{p.code}</span></Tag>}
      actions={map && <ButtonA href={map} target="_blank" rel="noreferrer" variant="outline" size="sm"><Icon name="navigation" className="h-4 w-4" /> الاتجاهات</ButtonA>}
    >
      <Panel title="بيانات العقار">
        <dl className="grid gap-3 text-[15px] sm:grid-cols-3">
          <div><dt className="text-xs text-muted">النوع</dt><dd>{p.type}{p.usage && ` · ${p.usage}`}</dd></div>
          <div><dt className="text-xs text-muted">الموقع</dt><dd>{[p.city, p.area].filter(Boolean).join(' — ')}</dd></div>
          <div><dt className="text-xs text-muted">العنوان</dt><dd>{p.address || '—'}</dd></div>
          <div><dt className="text-xs text-muted">المساحة</dt><dd>{p.sizeSqm ? `${p.sizeSqm} م²` : '—'}</dd></div>
          <div><dt className="text-xs text-muted">الطوابق</dt><dd>{p.floors ?? '—'}</dd></div>
          <div><dt className="text-xs text-muted">عمر العقار</dt><dd>{p.ageYears != null ? `${p.ageYears} سنة` : '—'}</dd></div>
          {p.notes && <div className="sm:col-span-3"><dt className="text-xs text-muted">ملاحظات</dt><dd className="whitespace-pre-line">{p.notes}</dd></div>}
        </dl>
      </Panel>
      <div className="mt-4"><Panel title="الزيارات والفحوص" bodyClassName="p-0"><VisitRows visits={p.visits} /></Panel></div>
    </AdminPage>
  );
}
