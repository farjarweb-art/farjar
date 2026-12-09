import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAdminQuery } from '../../components/admin/hooks';
import { AdminPage } from '../../components/admin/ui';
import { LogoMark } from '../../components/layout/Logo';
import { Button, ErrorState, SkeletonRows } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { cx, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

type Unit = 'count' | 'money' | 'percent' | 'days' | 'hours' | 'score';
type Kpi = { key: string; label: string; value: number | null; unit: Unit; formula: string; source: string; link?: string; sub?: string };
type Board = { key: string; label: string; period: string; sections: { title: string; kpis: Kpi[] }[] };
type FilterOptions = { areas: string[]; services: string[]; employees: { id: string; name: string }[]; sources: Record<string, string> };
type F = { from: string; to: string; area: string; service: string; source: string; employeeId: string; projectStatus: string };

const fmt = (v: number | null, u: Unit) => {
  if (v == null) return '—';
  if (u === 'money') return formatJOD(v);
  if (u === 'percent') return `${v}%`;
  if (u === 'days') return `${v} يوم`;
  if (u === 'hours') return `${v} ساعة`;
  if (u === 'score') return `${v}/100`;
  return v.toLocaleString('en-US');
};
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const thisMonth = () => { const n = new Date(); return { from: ymd(new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1))), to: ymd(n) }; };
const KEY = 'farjar:analytics:filters';
function useAnalyticsFilters() {
  const [f, setF] = useState<F>(() => {
    try { return { ...thisMonth(), area: '', service: '', source: '', employeeId: '', projectStatus: '', ...JSON.parse(sessionStorage.getItem(KEY) ?? '{}') }; } catch { return { ...thisMonth(), area: '', service: '', source: '', employeeId: '', projectStatus: '' }; }
  });
  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify(f)); } catch { /* */ } }, [f]);
  const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Record<string, string>;
  return { f, setF, params };
}

/** شريط التصفية: التاريخ، الشهر، السنة، المنطقة، الخدمة، المصدر، الموظف، حالة المشروع */
function Filters({ f, setF, opts }: { f: F; setF: (f: F) => void; opts?: FilterOptions }) {
  const now = new Date();
  const preset = (from: Date, to: Date) => setF({ ...f, from: ymd(from), to: ymd(to) });
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return (
    <div className="mb-5 space-y-2 rounded-xl border border-line bg-surface p-3 print:hidden">
      <div className="flex flex-wrap gap-1.5 text-sm">
        <Button size="sm" variant="outline" onClick={() => preset(new Date(Date.UTC(y, m, 1)), now)}>هذا الشهر</Button>
        <Button size="sm" variant="outline" onClick={() => preset(new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 0)))}>الشهر الماضي</Button>
        <Button size="sm" variant="outline" onClick={() => preset(new Date(Date.UTC(y, m - 2, 1)), now)}>آخر 3 أشهر</Button>
        <Button size="sm" variant="outline" onClick={() => preset(new Date(Date.UTC(y, 0, 1)), now)}>هذه السنة</Button>
        <Button size="sm" variant="outline" onClick={() => preset(new Date(Date.UTC(y - 1, 0, 1)), new Date(Date.UTC(y - 1, 11, 31)))}>السنة الماضية</Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-7">
        <label className="text-xs">من<input className="input mt-0.5" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="text-xs">إلى<input className="input mt-0.5" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="text-xs">المنطقة<select className="input mt-0.5" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })}><option value="">الكل</option>{opts?.areas.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <label className="text-xs">الخدمة<select className="input mt-0.5" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })}><option value="">الكل</option>{opts?.services.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <label className="text-xs">مصدر العميل<select className="input mt-0.5" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}><option value="">الكل</option>{Object.entries(opts?.sources ?? {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="text-xs">الموظف<select className="input mt-0.5" value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}><option value="">الكل</option>{opts?.employees.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label className="text-xs">حالة المشروع<select className="input mt-0.5" value={f.projectStatus} onChange={(e) => setF({ ...f, projectStatus: e.target.value })}><option value="">الكل</option><option value="IN_PROGRESS">قيد التنفيذ</option><option value="AWAITING_HANDOVER">بانتظار الاستلام</option><option value="CLOSED">مغلق</option></select></label>
      </div>
    </div>
  );
}

function exportUrl(path: string, params: Record<string, string>, format: string) {
  return api.url(`${path}?${new URLSearchParams({ ...params, format }).toString()}`);
}
function confirmExport() {
  return window.confirm('هذا التصدير قد يحتوي بيانات مالية أو شخصية. سيُسجل التصدير باسمك في سجل التدقيق. متابعة؟');
}

/** لوحات الأقسام: كل رقم قابل للنقر للانتقال إلى السجلات التي كونته */
export default function AnalyticsBoard() {
  const { key } = useParams();
  const navigate = useNavigate();
  const { admin } = useAdmin();
  const boards = useAdminQuery(() => api.get<{ key: string; label: string }[]>('/admin/analytics/boards'), []);
  const opts = useAdminQuery(() => api.get<FilterOptions>('/admin/analytics/filters'), []);
  const { f, setF, params } = useAnalyticsFilters();
  const current = key ?? boards.data?.[0]?.key;
  const q = useAdminQuery(() => (current ? api.get<Board>(`/admin/analytics/board/${current}`, params) : Promise.resolve(null)), [current, JSON.stringify(params)], { keep: true });
  useDocumentTitle(q.data ? `لوحة ${q.data.label}` : 'التحليل');
  useEffect(() => { if (!key && boards.data?.[0]) navigate(`/admin/analytics/${boards.data[0].key}`, { replace: true }); }, [key, boards.data, navigate]);
  const canExport = hasPerm(admin, 'data.export');
  return (
    <AdminPage
      title={q.data ? `لوحة ${q.data.label}` : 'التحليل ولوحات الأقسام'}
      description="كل المؤشرات محسوبة من بيانات النظام — اضغط على أي رقم لرؤية السجلات"
      actions={
        <>
          {hasPerm(admin, 'analytics.view') && <Link to="/admin/analytics-pareto" className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle">تحليل 80/20</Link>}
          {canExport && current && <a className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle" href={exportUrl(`/admin/analytics/board/${current}/export`, params, 'xlsx')} onClick={(e) => { if (!confirmExport()) e.preventDefault(); }}>Excel</a>}
          {canExport && current && <a className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle" href={exportUrl(`/admin/analytics/board/${current}/export`, params, 'csv')} onClick={(e) => { if (!confirmExport()) e.preventDefault(); }}>CSV</a>}
          <Button size="sm" variant="outline" onClick={() => window.print()}>PDF</Button>
        </>
      }
    >
      <nav className="mb-4 flex flex-wrap gap-1.5 print:hidden" aria-label="اللوحات">
        {boards.data?.map((b) => <Link key={b.key} to={`/admin/analytics/${b.key}`} className={cx('rounded-lg px-3 py-1.5 text-sm', b.key === current ? 'bg-ink text-white' : 'text-muted hover:bg-subtle')}>{b.label}</Link>)}
      </nav>
      <Filters f={f} setF={setF} opts={opts.data ?? undefined} />
      {boards.data && !boards.data.length && <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا تملك صلاحية أي لوحة تحليل.</p>}
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={6} /> : (
        <div className="print-doc space-y-6">
          <p className="hidden text-sm print:block">لوحة {q.data.label} · {q.data.period}</p>
          {q.data.sections.map((s) => (
            <section key={s.title}>
              <h2 className="mb-2 text-base font-bold">{s.title}</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {s.kpis.map((k) => {
                  const body = (
                    <>
                      <p className="text-[13px] font-medium text-muted">{k.label}</p>
                      <p className={cx('mt-1 text-2xl font-bold tabular-nums', k.unit === 'money' && (k.value ?? 0) < 0 && 'text-danger')}>{fmt(k.value, k.unit)}</p>
                      {k.sub && <p className="text-xs text-muted">{k.sub}</p>}
                      <p className="mt-2 text-[11px] leading-snug text-muted" title={`المصدر: ${k.source}`}>المعادلة: {k.formula}</p>
                    </>
                  );
                  return k.link ? (
                    <Link key={k.key} to={k.link} className="group rounded-xl border border-line bg-surface p-4 transition-shadow hover:shadow-lift">{body}<span className="mt-1 block text-xs text-primary opacity-0 transition-opacity group-hover:opacity-100 print:hidden">عرض السجلات ←</span></Link>
                  ) : (
                    <div key={k.key} className="rounded-xl border border-line bg-surface p-4">{body}</div>
                  );
                })}
              </div>
            </section>
          ))}
          <p className="text-xs text-muted">الفترة: {q.data.period}. المؤشرات تشغيلية، والمالية منها تحتاج مراجعة المحاسب المختص قبل اعتمادها محاسبيًا.</p>
        </div>
      )}
    </AdminPage>
  );
}

type ParetoItem = { label: string; value: number; share: number; cumulative: number; top: boolean; extra?: Record<string, number | string | null>; link?: string };
type Pareto = { key: string; title: string; metric: string; unit: Unit; note?: string; total: number; topCount: number; items: ParetoItem[] };

/** تقرير 80/20 الشهري: أعلى العناصر تأثيرًا مع التمييز بين الإيراد والتكلفة والربح والوقت */
export function ParetoReport() {
  useDocumentTitle('تحليل 80/20');
  const { admin } = useAdmin();
  const opts = useAdminQuery(() => api.get<FilterOptions>('/admin/analytics/filters'), []);
  const { f, setF, params } = useAnalyticsFilters();
  const q = useAdminQuery(() => api.get<{ analyses: Pareto[] }>('/admin/analytics/pareto', params), [JSON.stringify(params)], { keep: true });
  const canExport = hasPerm(admin, 'data.export');
  return (
    <AdminPage
      title="تحليل 80/20"
      back={{ to: '/admin/analytics', label: 'اللوحات' }}
      description="العناصر المظللة تكوّن 80% من النتيجة — لاحظ الفرق بين الإيراد والربح والوقت المستهلك"
      actions={
        <>
          {canExport && <a className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle" href={exportUrl('/admin/analytics/pareto/export', params, 'xlsx')} onClick={(e) => { if (!confirmExport()) e.preventDefault(); }}>Excel</a>}
          {canExport && <a className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-subtle" href={exportUrl('/admin/analytics/pareto/export', params, 'csv')} onClick={(e) => { if (!confirmExport()) e.preventDefault(); }}>CSV</a>}
          <Button size="sm" onClick={() => window.print()}>PDF / طباعة</Button>
        </>
      }
    >
      <Filters f={f} setF={setF} opts={opts.data ?? undefined} />
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={8} /> : (
        <div className="print-doc space-y-5">
          <header className="hidden items-center justify-between border-b-4 border-[#F4A62A] pb-3 print:flex">
            <div className="flex items-center gap-2"><LogoMark className="h-10 w-auto" /><b>تقرير 80/20</b></div>
            <span className="text-sm">{f.from} → {f.to}</span>
          </header>
          <div className="grid gap-4 lg:grid-cols-2">
            {q.data.analyses.map((a) => (
              <section key={a.key} className="rounded-xl border border-line bg-surface p-4 [break-inside:avoid]">
                <h2 className="font-bold">{a.title}</h2>
                <p className="text-xs text-muted">{a.metric} · الإجمالي {fmt(a.total, a.unit)}{a.items.length > 0 && ` · ${a.topCount} من ${a.items.length} عنصر تكوّن 80%`}</p>
                {a.note && <p className="mt-1 rounded bg-sand-100 px-2 py-1 text-xs text-sand-700">{a.note}</p>}
                {!a.items.length ? <p className="mt-3 text-sm text-muted">لا توجد بيانات في الفترة.</p> : (
                  <ul className="mt-3 space-y-1.5">
                    {a.items.slice(0, 10).map((i) => (
                      <li key={i.label} className={cx('rounded-lg px-2 py-1.5 text-sm', i.top && 'bg-primary/10')}>
                        <div className="flex items-center justify-between gap-2">
                          {i.link ? <Link className="truncate hover:underline" to={i.link}>{i.label}</Link> : <span className="truncate">{i.label}</span>}
                          <span className="shrink-0 tabular-nums"><b>{fmt(i.value, a.unit)}</b> <span className="text-xs text-muted">{i.share}% · تراكمي {i.cumulative}%</span></span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle"><div className={cx('h-full', i.top ? 'bg-primary' : 'bg-line-strong')} style={{ width: `${i.share}%` }} /></div>
                        {i.extra && <p className="mt-0.5 text-[11px] text-muted">{Object.entries(i.extra).map(([k, v]) => `${k}: ${v ?? '—'}`).join(' · ')}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>
        </div>
      )}
    </AdminPage>
  );
}
