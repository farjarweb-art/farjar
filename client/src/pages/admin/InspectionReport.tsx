import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Button, ButtonLink, ErrorState, Icon, Input, Modal, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { ApiError, api } from '../../lib/api';
import { computeScore } from '../../lib/autoScore';
import { cx, formatDate } from '../../lib/format';
import {
  CERTAINTY_LABEL,
  REPORT_STATUS_LABEL,
  SCORE_OPTIONS,
  SEVERITY_LABEL,
  reportTone,
  type InspectionReport,
  type Issue,
  type Measurement,
  type Result,
} from '../../lib/inspection';
import { useDocumentTitle } from '../../lib/useAsync';

type Draft = {
  results: Result[];
  measurements: Measurement[];
  issues: Issue[];
  team: string;
  devicesUsed: string;
  equipmentIds: string[];
  summary: string;
  recommendations: string;
  limitations: string;
  inaccessible: string;
  arrivedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};
type Sync = 'saved' | 'saving' | 'pending' | 'offline' | 'conflict' | 'error';

const SYNC_LABEL: Record<Sync, string> = {
  saved: 'محفوظ',
  saving: 'جارٍ الحفظ…',
  pending: 'تعديلات لم تُحفظ بعد',
  offline: 'دون إنترنت — محفوظ على هذا الجهاز وسيُرسل تلقائيًا',
  conflict: 'تعارض: عُدّل التقرير من جهاز آخر',
  error: 'تعذر الحفظ — سنعيد المحاولة',
};

const localKey = (id: string) => `farjar:report:${id}`;
const split = (s: string) => s.split(/[،,\n]/).map((x) => x.trim()).filter(Boolean);

function draftOf(r: InspectionReport): Draft {
  return {
    results: r.results,
    measurements: r.measurements,
    issues: r.issues,
    team: r.team.join('، '),
    devicesUsed: r.devicesUsed.join('، '),
    equipmentIds: r.equipmentIds ?? [],
    summary: r.summary,
    recommendations: r.recommendations,
    limitations: r.limitations,
    inaccessible: r.inaccessible,
    arrivedAt: r.arrivedAt,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
  };
}

const payload = (d: Draft, rev: number) => ({
  rev,
  results: d.results.map(({ itemId, score, note, location, reason, device, photoIds }) => ({ itemId, score, note, location, reason, device, photoIds })),
  measurements: d.measurements.filter((m) => m.kind.trim() && m.value.trim()),
  issues: d.issues.filter((i) => i.location.trim() && i.description.trim().length >= 3),
  team: split(d.team),
  devicesUsed: split(d.devicesUsed),
  equipmentIds: d.equipmentIds ?? [],
  summary: d.summary,
  recommendations: d.recommendations,
  limitations: d.limitations,
  inaccessible: d.inaccessible,
  arrivedAt: d.arrivedAt,
  startedAt: d.startedAt,
  finishedAt: d.finishedAt,
});

/** محرر التقرير الفني: يعمل على التابلت، يحفظ تلقائيًا، ويحتفظ بالعمل على الجهاز عند انقطاع الإنترنت */
export default function InspectionReportPage() {
  const { id = '' } = useParams();
  const { admin } = useAdmin();
  const q = useAdminQuery(() => api.get<InspectionReport>(`/admin/inspection/reports/${id}`), [id]);
  const r = q.data;
  useDocumentTitle(r ? `${r.number} — إصدار ${r.version}` : 'التقرير الفني');

  const canFill = hasPerm(admin, 'reports.fill');
  const canReview = hasPerm(admin, 'reports.review');
  const canApprove = hasPerm(admin, 'reports.approve');
  const editable = Boolean(r && canFill && (r.status === 'DRAFT' || r.status === 'CHANGES_REQUESTED'));

  const [draft, setDraft] = useState<Draft | null>(null);
  const [rev, setRev] = useState(0);
  const [sync, setSync] = useState<Sync>('saved');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [localBackup, setLocalBackup] = useState<Draft | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<number>();

  // تحميل: إن وُجدت نسخة محلية لم تُرسل (انقطاع إنترنت) تُستعاد
  useEffect(() => {
    if (!r) return;
    setRev(r.rev);
    let local: { rev: number; draft: Draft } | null = null;
    try {
      local = JSON.parse(localStorage.getItem(localKey(r.id)) ?? 'null');
    } catch {
      local = null;
    }
    if (local && editable) {
      if (local.rev === r.rev) {
        setDraft(local.draft);
        dirty.current = true;
        setSync('pending');
      } else {
        setDraft(draftOf(r));
        setLocalBackup(local.draft);
      }
    } else setDraft(draftOf(r));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r?.id, r?.rev, r?.status]);

  const save = useCallback(
    async (d: Draft, base: number) => {
      if (!r) return;
      setSync('saving');
      try {
        const res = await api.put<{ rev: number; savedAt: string }>(`/admin/inspection/reports/${r.id}`, payload(d, base));
        setRev(res.rev);
        setSavedAt(res.savedAt);
        dirty.current = false;
        localStorage.removeItem(localKey(r.id));
        setSync('saved');
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setSync('conflict');
          return;
        }
        // دون إنترنت أو خطأ مؤقت: يبقى العمل على الجهاز ويُعاد إرساله
        localStorage.setItem(localKey(r.id), JSON.stringify({ rev: base, draft: d }));
        setSync(navigator.onLine ? 'error' : 'offline');
      }
    },
    [r],
  );

  // حفظ تلقائي بعد توقف الكتابة 2.5 ثانية، وإعادة المحاولة عند عودة الإنترنت
  const update = (fn: (d: Draft) => Draft) => {
    setDraft((d) => {
      if (!d) return d;
      const next = fn(d);
      dirty.current = true;
      setSync('pending');
      if (r) localStorage.setItem(localKey(r.id), JSON.stringify({ rev, draft: next }));
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(next, rev), 2500);
      return next;
    });
  };
  useEffect(() => {
    const retry = () => draft && dirty.current && sync !== 'conflict' && void save(draft, rev);
    window.addEventListener('online', retry);
    const t = window.setInterval(() => (sync === 'error' || sync === 'offline') && retry(), 15000);
    return () => {
      window.removeEventListener('online', retry);
      window.clearInterval(t);
    };
  }, [draft, rev, sync, save]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const live = useMemo(() => (r && draft ? computeScore(r.snapshot, draft.results) : null), [r, draft]);

  if (q.error) return <AdminPage title="التقرير الفني"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  if (!r || !draft || !live) return <AdminPage title="التقرير الفني"><DetailSkeleton /></AdminPage>;

  const setResult = (itemId: string, patch: Partial<Result>) => update((d) => ({ ...d, results: d.results.map((x) => (x.itemId === itemId ? { ...x, ...patch } : x)) }));
  const photoUrl = (pid: string) => r.photos.find((p) => p.id === pid)?.url;

  return (
    <AdminPage
      title={`${r.snapshot.templateName}`}
      back={{ to: `/admin/field/${r.request.id}`, label: `زيارة #${r.request.number}` }}
      meta={
        <>
          <Tag tone="dark"><span className="ltr">{r.number}</span></Tag>
          <Tag>إصدار {r.version}</Tag>
          <Tag tone={reportTone(r.status)}>{REPORT_STATUS_LABEL[r.status]}</Tag>
          {r.request.property && <Link className="text-sm text-muted hover:underline" to={hasPerm(admin, 'properties.view', 'properties.manage') ? `/admin/properties/${r.request.property.id}` : `/admin/field/properties/${r.request.property.id}`}>{r.request.property.code} — {r.request.property.title}</Link>}
        </>
      }
      actions={
        <>
          <ButtonLink to={`/admin/inspection/${r.id}/print`} variant="outline" size="sm"><Icon name="printer" className="h-4 w-4" /> PDF</ButtonLink>
        </>
      }
    >
      {editable && (
        <div className={cx('sticky top-16 z-10 mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2 text-sm', sync === 'saved' ? 'border-line bg-surface' : sync === 'conflict' || sync === 'error' ? 'border-danger/40 bg-danger/10' : 'border-warn/40 bg-warn/10')}>
          <span>
            <span className={cx('me-2 inline-block h-2 w-2 rounded-full', sync === 'saved' ? 'bg-success' : sync === 'saving' ? 'bg-primary' : 'bg-warn')} />
            {SYNC_LABEL[sync]}
            {sync === 'saved' && savedAt && <span className="text-muted"> · {formatDate(savedAt, true)}</span>}
          </span>
          {sync === 'conflict' && (
            <span className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { localStorage.setItem(localKey(r.id), JSON.stringify({ rev: -1, draft })); q.reload(); }}>
                تحميل أحدث نسخة
              </Button>
            </span>
          )}
          <span className="flex flex-wrap gap-2">
            {(sync === 'pending' || sync === 'error' || sync === 'offline') && <Button size="sm" variant="outline" onClick={() => save(draft, rev)}>احفظ الآن</Button>}
            <Button size="sm" className="lg:hidden" onClick={() => document.getElementById('report-workflow')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              {live.completion}% · إلى الإرسال ↓
            </Button>
          </span>
        </div>
      )}
      {localBackup && editable && (
        <div className="mb-4 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm">
          لديك تعديلات محفوظة على هذا الجهاز من نسخة أقدم.
          <span className="ms-2 inline-flex gap-2">
            <button type="button" className="font-semibold underline" onClick={() => { setDraft(localBackup); setLocalBackup(null); void save(localBackup, rev); }}>تطبيقها على أحدث نسخة</button>
            <button type="button" className="text-muted underline" onClick={() => { localStorage.removeItem(localKey(r.id)); setLocalBackup(null); }}>تجاهلها</button>
          </span>
        </div>
      )}

      <ScoreCard live={live} />

      {r.reviewNote && r.status === 'CHANGES_REQUESTED' && <p className="mb-4 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">ملاحظة المشرف: {r.reviewNote}</p>}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {r.snapshot.sections.map((sec) => {
            const s = live.sections.find((x) => x.code === sec.code)!;
            return (
              <Panel
                key={sec.code}
                title={
                  <span className="flex items-center gap-2">
                    <span className="grid h-6 w-6 place-items-center rounded bg-primary text-xs font-bold text-primary-fg">{sec.code}</span>
                    {sec.name}
                    <span className="text-xs font-normal text-muted">({sec.weight} نقطة{sec.critical ? ' · قسم حرج' : ''})</span>
                  </span>
                }
                actions={<span className="text-sm tabular-nums text-muted">{s.rated ? `${s.points} / ${sec.weight}` : 'غير مقيّم'}</span>}
                bodyClassName="p-0"
              >
                <ul className="divide-y divide-line">
                  {sec.items.map((it) => {
                    const res = draft.results.find((x) => x.itemId === it.id)!;
                    const needsReason = res.score === 'NA' || res.score === 'NI';
                    return (
                      <li key={it.id} id={`item-${it.id}`} className={cx('scroll-mt-32 space-y-2 px-4 py-3', showMissing && !res.score && 'bg-danger/5 ring-1 ring-inset ring-danger/40')}>
                        <p className="font-medium">
                          {it.name} {it.essential && <span className="text-xs text-danger">• أساسي</span>}
                        </p>
                        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={it.name}>
                          {SCORE_OPTIONS.map((o) => (
                            <button
                              key={o.v}
                              type="button"
                              role="radio"
                              aria-checked={res.score === o.v}
                              disabled={!editable}
                              title={o.hint}
                              onClick={() => setResult(it.id, { score: res.score === o.v ? null : o.v })}
                              className={cx(
                                'h-11 min-w-[3rem] touch-manipulation rounded-lg border px-2.5 text-base font-bold transition-colors disabled:cursor-default',
                                res.score === o.v
                                  ? o.v === '0' || o.v === '1'
                                    ? 'border-danger bg-danger text-white'
                                    : o.v === 'NA' || o.v === 'NI'
                                      ? 'border-ink bg-ink text-bg'
                                      : 'border-primary bg-primary text-primary-fg'
                                  : 'border-line bg-surface hover:bg-subtle',
                              )}
                            >
                              {o.label}
                            </button>
                          ))}
                        </div>
                        {(editable || res.note || res.reason) && (
                          <div className="grid gap-2 sm:grid-cols-2">
                            <input className="input" disabled={!editable} placeholder="الملاحظة والموقع الدقيق داخل العقار" value={res.note} onChange={(e) => setResult(it.id, { note: e.target.value })} />
                            {needsReason && (
                              <input
                                className={cx('input', res.reason.trim().length < 3 && 'input-error')}
                                disabled={!editable}
                                placeholder={res.score === 'NA' ? 'سبب عدم الانطباق (إلزامي)' : 'سبب عدم الفحص (إلزامي)'}
                                value={res.reason}
                                onChange={(e) => setResult(it.id, { reason: e.target.value })}
                              />
                            )}
                          </div>
                        )}
                        <PhotoStrip
                          reportId={r.id}
                          ids={res.photoIds}
                          url={photoUrl}
                          editable={editable}
                          onAdd={(ids) => {
                            setResult(it.id, { photoIds: [...res.photoIds, ...ids] });
                            q.reload();
                          }}
                        />
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            );
          })}

          <MeasurementsPanel rows={draft.measurements} editable={editable} sections={r.snapshot.sections.map((s) => s.code)} onChange={(m) => update((d) => ({ ...d, measurements: m }))} />
          <IssuesPanel rows={draft.issues} editable={editable} sections={r.snapshot.sections.map((s) => s.code)} onChange={(x) => update((d) => ({ ...d, issues: x }))} />

          <Panel title="الخلاصة والتوصيات وحدود الفحص">
            <div className="grid gap-3">
              <Textarea label="الخلاصة الفنية" rows={3} disabled={!editable} value={draft.summary} onChange={(e) => update((d) => ({ ...d, summary: e.target.value }))} />
              <Textarea label="التوصيات" rows={3} disabled={!editable} value={draft.recommendations} onChange={(e) => update((d) => ({ ...d, recommendations: e.target.value }))} />
              <Textarea label="المناطق التي تعذّر الوصول إليها وسبب ذلك" rows={2} disabled={!editable} value={draft.inaccessible} onChange={(e) => update((d) => ({ ...d, inaccessible: e.target.value }))} />
              <Textarea label="حدود الفحص والاستثناءات" rows={2} disabled={!editable} value={draft.limitations} onChange={(e) => update((d) => ({ ...d, limitations: e.target.value }))} />
            </div>
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title="الزيارة">
            <div className="space-y-3 text-sm">
              <p>
                <b>{r.request.name}</b> · زيارة #{r.request.number}
                <span className="block text-muted">{r.request.property?.title ?? r.request.propertyType} — {r.request.area}</span>
              </p>
              {(['arrivedAt', 'startedAt', 'finishedAt'] as const).map((k) => (
                <div key={k} className="flex items-center justify-between gap-2">
                  <span className="text-muted">{k === 'arrivedAt' ? 'وقت الوصول' : k === 'startedAt' ? 'بدء الفحص' : 'انتهاء الفحص'}</span>
                  {draft[k] ? (
                    <span className="tabular-nums">{formatDate(draft[k]!, true)}</span>
                  ) : editable ? (
                    <Button size="sm" variant="outline" onClick={() => update((d) => ({ ...d, [k]: new Date().toISOString() }))}>الآن</Button>
                  ) : (
                    '—'
                  )}
                </div>
              ))}
              <Input label="أعضاء الفريق" disabled={!editable} value={draft.team} onChange={(e) => update((d) => ({ ...d, team: e.target.value }))} hint="افصل بفاصلة" />
              <Input label="الأجهزة المستخدمة" disabled={!editable} value={draft.devicesUsed} onChange={(e) => update((d) => ({ ...d, devicesUsed: e.target.value }))} hint="كاميرا حرارية، جهاز قياس الرطوبة…" />
              <EquipmentPicker disabled={!editable} value={draft.equipmentIds ?? []} onChange={(ids) => update((d) => ({ ...d, equipmentIds: ids }))} />
            </div>
          </Panel>

          <div id="report-workflow" className="scroll-mt-32" />
          <Workflow
            r={r}
            canFill={canFill}
            canReview={canReview}
            canApprove={canApprove}
            selfId={admin?.id}
            missing={r.snapshot.sections.flatMap((sec) => sec.items.filter((it) => !draft.results.find((x) => x.itemId === it.id)?.score).map((it) => ({ id: it.id, name: it.name })))}
            noReason={draft.results.filter((x) => (x.score === 'NA' || x.score === 'NI') && x.reason.trim().length < 3).map((x) => x.itemId)}
            onShowMissing={() => setShowMissing(true)}
            flush={async () => { if (dirty.current) await save(draft, rev); }}
            onDone={q.reload}
          />

          {r.versions && r.versions.length > 1 && (
            <Panel title="الإصدارات">
              <ul className="space-y-2 text-sm">
                {r.versions.map((v) => (
                  <li key={v.id} className="flex items-start justify-between gap-2">
                    <Link to={`/admin/inspection/${v.id}`} className={cx('hover:underline', v.id === r.id && 'font-bold')}>إصدار {v.version}</Link>
                    <span className="text-end text-xs text-muted">
                      {REPORT_STATUS_LABEL[v.status]}
                      {v.changeReason && <span className="block">السبب: {v.changeReason}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </AdminPage>
  );
}

function ScoreCard({ live }: { live: NonNullable<ReturnType<typeof computeScore>> }) {
  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-4">
      <div className={cx('rounded-xl p-4', live.hasCritical ? 'bg-danger text-white' : 'bg-inverse text-inverse-fg')}>
        <p className="text-xs opacity-75">النتيجة (Auto Score)</p>
        <p className="text-3xl font-bold tabular-nums">{live.score ?? '—'}<span className="text-base opacity-60"> / 100</span></p>
        <p className="text-sm font-semibold">{live.grade ?? 'بانتظار التقييم'}</p>
      </div>
      <div className="card p-4">
        <p className="text-xs text-muted">نسبة اكتمال الفحص</p>
        <p className="text-2xl font-bold tabular-nums">{live.completion}%</p>
        <div className="mt-2 h-1.5 rounded-full bg-subtle"><div className="h-full rounded-full bg-primary" style={{ width: `${live.completion}%` }} /></div>
      </div>
      <div className="card p-4">
        <p className="text-xs text-muted">بنود لم تُفحص (NI)</p>
        <p className="text-2xl font-bold tabular-nums">{live.notInspected.length}</p>
        <p className="text-xs text-muted">لم تُقيَّم بعد: {live.unanswered}</p>
      </div>
      <div className={cx('rounded-xl border p-4', live.zeroItems.length ? 'border-danger bg-danger/10' : 'border-line')}>
        <p className="text-xs text-muted">بنود حرجة</p>
        <p className="text-2xl font-bold tabular-nums">{live.criticalItems.length}</p>
        {live.zeroItems.length > 0 && <p className="text-xs font-semibold text-danger">تحذير: {live.zeroItems.map((z) => z.name).join('، ')}</p>}
      </div>
    </div>
  );
}

function PhotoStrip({ reportId, ids, url, editable, onAdd }: { reportId: string; ids: string[]; url: (id: string) => string | undefined; editable: boolean; onAdd: (ids: string[]) => void }) {
  const m = useMutation();
  if (!ids.length && !editable) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {ids.map((pid) => (url(pid) ? <img key={pid} src={url(pid)} alt="" className="h-14 w-14 rounded-lg object-cover" /> : null))}
      {editable && (
        <label className="inline-flex h-14 cursor-pointer items-center gap-1 rounded-lg border border-dashed border-line px-3 text-xs text-muted hover:bg-subtle">
          <Icon name="camera" className="h-4 w-4" /> {m.busy ? 'جارٍ الرفع…' : 'صورة'}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="sr-only"
            onChange={async (e) => {
              const files = [...(e.target.files ?? [])];
              if (!files.length) return;
              const fd = new FormData();
              files.forEach((f) => fd.append('photos', f));
              const rows = await m.run('up', () => api.post<{ id: string }[]>(`/admin/inspection/reports/${reportId}/photos`, fd));
              if (rows) onAdd(rows.map((x) => x.id));
              e.target.value = '';
            }}
          />
        </label>
      )}
    </div>
  );
}

const emptyM = (): Measurement => ({ sectionCode: '', kind: '', location: '', value: '', unit: '', device: '', reference: '', note: '' });

function MeasurementsPanel({ rows, editable, sections, onChange }: { rows: Measurement[]; editable: boolean; sections: string[]; onChange: (r: Measurement[]) => void }) {
  const set = (i: number, p: Partial<Measurement>) => onChange(rows.map((x, k) => (k === i ? { ...x, ...p } : x)));
  return (
    <Panel title={`القياسات الفنية (${rows.length})`} actions={editable && <Button size="sm" variant="outline" onClick={() => onChange([...rows, emptyM()])}><Icon name="plus" className="h-4 w-4" /> قياس</Button>}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">لا توجد قياسات.</p>
      ) : (
        <div className="space-y-3">
          {rows.map((m, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-6">
              <select className="input" disabled={!editable} value={m.sectionCode} onChange={(e) => set(i, { sectionCode: e.target.value })} aria-label="القسم">
                <option value="">القسم</option>
                {sections.map((s) => <option key={s}>{s}</option>)}
              </select>
              <input className="input sm:col-span-2" disabled={!editable} placeholder="نوع القياس (رطوبة، جهد، ضغط…)" value={m.kind} onChange={(e) => set(i, { kind: e.target.value })} />
              <input className="input" disabled={!editable} placeholder="الموقع" value={m.location} onChange={(e) => set(i, { location: e.target.value })} />
              <input className="input" disabled={!editable} placeholder="القراءة" value={m.value} onChange={(e) => set(i, { value: e.target.value })} />
              <input className="input" disabled={!editable} placeholder="الوحدة" value={m.unit} onChange={(e) => set(i, { unit: e.target.value })} />
              <input className="input sm:col-span-2" disabled={!editable} placeholder="الجهاز" value={m.device} onChange={(e) => set(i, { device: e.target.value })} />
              <input className="input sm:col-span-2" disabled={!editable} placeholder="القيمة المرجعية" value={m.reference} onChange={(e) => set(i, { reference: e.target.value })} />
              {editable && <button type="button" className="text-sm text-danger" onClick={() => onChange(rows.filter((_, k) => k !== i))}>حذف</button>}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

const emptyIssue = (): Issue => ({
  sectionCode: '', location: '', description: '', cause: '', certainty: 'LIKELY', severity: 'MEDIUM', action: '', priority: 2, estCost: null, device: '', measurements: '', treatmentStatus: 'OPEN', recheckResult: '', photoIds: [],
});

function IssuesPanel({ rows, editable, sections, onChange }: { rows: Issue[]; editable: boolean; sections: string[]; onChange: (r: Issue[]) => void }) {
  const set = (i: number, p: Partial<Issue>) => onChange(rows.map((x, k) => (k === i ? { ...x, ...p } : x)));
  return (
    <Panel title={`المشكلات المكتشفة (${rows.length})`} actions={editable && <Button size="sm" variant="outline" onClick={() => onChange([...rows, emptyIssue()])}><Icon name="plus" className="h-4 w-4" /> مشكلة</Button>}>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">لم تُسجل مشكلات.</p>
      ) : (
        <ol className="space-y-3">
          {rows.map((x, i) => (
            <li key={i} className="space-y-2 rounded-lg border border-line p-3">
              <div className="flex items-center justify-between">
                <b>مشكلة {i + 1}</b>
                {editable && <button type="button" className="text-sm text-danger" onClick={() => onChange(rows.filter((_, k) => k !== i))}>حذف</button>}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <input className="input" disabled={!editable} placeholder="الموقع داخل العقار" value={x.location} onChange={(e) => set(i, { location: e.target.value })} />
                <select className="input" disabled={!editable} value={x.sectionCode} onChange={(e) => set(i, { sectionCode: e.target.value })} aria-label="القسم">
                  <option value="">القسم</option>
                  {sections.map((s) => <option key={s}>{s}</option>)}
                </select>
                <textarea className="input sm:col-span-2" rows={2} disabled={!editable} placeholder="وصف المشكلة" value={x.description} onChange={(e) => set(i, { description: e.target.value })} />
                <input className="input" disabled={!editable} placeholder="السبب المحتمل" value={x.cause} onChange={(e) => set(i, { cause: e.target.value })} />
                <select className="input" disabled={!editable} value={x.certainty} onChange={(e) => set(i, { certainty: e.target.value as Issue['certainty'] })} aria-label="درجة الثقة">
                  {Object.entries(CERTAINTY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <select className="input" disabled={!editable} value={x.severity} onChange={(e) => set(i, { severity: e.target.value as Issue['severity'] })} aria-label="الخطورة">
                  {Object.entries(SEVERITY_LABEL).map(([k, l]) => <option key={k} value={k}>الخطورة: {l}</option>)}
                </select>
                <input className="input" disabled={!editable} placeholder="الإجراء المقترح" value={x.action} onChange={(e) => set(i, { action: e.target.value })} />
                <input className="input" disabled={!editable} placeholder="القياسات" value={x.measurements} onChange={(e) => set(i, { measurements: e.target.value })} />
                <input className="input" disabled={!editable} placeholder="الجهاز المستخدم" value={x.device} onChange={(e) => set(i, { device: e.target.value })} />
                <input className="input" type="number" min={0} disabled={!editable} placeholder="التكلفة التقديرية (د.أ)" value={x.estCost ?? ''} onChange={(e) => set(i, { estCost: e.target.value ? Number(e.target.value) : null })} />
                <select className="input" disabled={!editable} value={x.priority} onChange={(e) => set(i, { priority: Number(e.target.value) })} aria-label="الأولوية">
                  {[1, 2, 3, 4, 5].map((p) => <option key={p} value={p}>الأولوية {p}</option>)}
                </select>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function Workflow({
  r, canFill, canReview, canApprove, selfId, missing, noReason, onShowMissing, flush, onDone,
}: { r: InspectionReport; canFill: boolean; canReview: boolean; canApprove: boolean; selfId?: string; missing: { id: string; name: string }[]; noReason: string[]; onShowMissing: () => void; flush: () => Promise<void>; onDone: () => void }) {
  const m = useMutation();
  const navigate = useNavigate();
  const [note, setNote] = useState('');
  const [exception, setException] = useState('');
  const [revise, setRevise] = useState(false);
  const own = r.preparedById === selfId;
  const act = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    if (await m.run(key, fn, msg)) onDone();
  };
  const jump = (id: string) => document.getElementById(`item-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const submit = async () => {
    if (missing.length || noReason.length) {
      onShowMissing();
      jump(missing[0]?.id ?? noReason[0]);
      return;
    }
    await flush();
    await act('submit', () => api.post(`/admin/inspection/reports/${r.id}/submit`), 'أُرسل الفحص للإدارة للمراجعة');
  };
  const editableByMe = canFill && (r.status === 'DRAFT' || r.status === 'CHANGES_REQUESTED');
  const reviewable = r.status === 'IN_REVIEW' && (canReview || canApprove);
  return (
    <Panel title="الإرسال والمراجعة والاعتماد">
      <div className="space-y-3 text-sm">
        <ol className="flex items-center gap-1 text-xs" aria-label="مراحل التقرير">
          {(['مسودة', 'بانتظار مراجعة الإدارة', 'معتمد'] as const).map((l, i) => {
            const stage = r.status === 'APPROVED' || r.status === 'SUPERSEDED' ? 2 : r.status === 'IN_REVIEW' || r.status === 'TECH_APPROVED' ? 1 : 0;
            return <li key={l} className={cx('flex-1 rounded-md px-2 py-1.5 text-center', i < stage ? 'bg-success/15 text-success' : i === stage ? 'bg-primary font-bold text-primary-fg' : 'bg-subtle text-muted')}>{l}</li>;
          })}
        </ol>
        <dl className="space-y-1">
          <div className="flex justify-between gap-2"><dt className="text-muted">الفني</dt><dd>{r.preparedBy ?? '—'}</dd></div>
          {r.submittedAt && <div className="flex justify-between gap-2"><dt className="text-muted">أُرسل للإدارة</dt><dd>{formatDate(r.submittedAt, true)}</dd></div>}
          <div className="flex justify-between gap-2"><dt className="text-muted">راجعه</dt><dd>{r.reviewedBy ?? '—'}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted">اعتمده</dt><dd>{r.approvedBy ? `${r.approvedBy}${r.approvedAt ? ` · ${formatDate(r.approvedAt, true)}` : ''}` : '—'}</dd></div>
        </dl>
        {editableByMe && (
          <div className="space-y-2">
            {(missing.length > 0 || noReason.length > 0) && (
              <div className="rounded-lg border border-warn/40 bg-warn/10 p-2 text-xs">
                <p className="font-semibold">قبل الإرسال: {missing.length > 0 && `${missing.length} بند بدون تقييم`}{missing.length > 0 && noReason.length > 0 && ' · '}{noReason.length > 0 && `${noReason.length} بند N/A أو NI بدون سبب`}</p>
                <ul className="mt-1 space-y-0.5">
                  {missing.slice(0, 5).map((x) => <li key={x.id}><button type="button" className="min-h-[32px] text-start underline" onClick={() => { onShowMissing(); jump(x.id); }}>{x.name}</button></li>)}
                  {missing.length > 5 && <li className="text-muted">و{missing.length - 5} بنود أخرى</li>}
                </ul>
              </div>
            )}
            <Button block size="lg" loading={m.pending === 'submit'} onClick={submit}>
              إرسال الفحص للإدارة
            </Button>
            <p className="text-xs text-muted">بعد الإرسال لا يمكن التعديل إلا إذا أعادته الإدارة لك.</p>
          </div>
        )}
        {r.status === 'IN_REVIEW' && !reviewable && <p className="rounded-lg bg-brand-100 p-2 text-brand-900 dark:bg-brand-500/15 dark:text-brand-100">أُرسل الفحص — بانتظار مراجعة الإدارة.</p>}
        {r.status === 'APPROVED' && <p className="rounded-lg bg-success/15 p-2 text-success">اعتُمد التقرير{r.approvedBy ? ` من ${r.approvedBy}` : ''} وأصبح متاحًا للعميل.</p>}
        {reviewable && (
          <div className="space-y-2">
            {own && <p className="text-xs text-warn">أنت معدّ هذا التقرير — لا يمكنك مراجعته أو اعتماده بنفسك.</p>}
            {r.auto.notInspected.some((x) => x.essential) && canApprove && (
              <Textarea label="استثناء موثق لبنود أساسية لم تُفحص" rows={2} value={exception} onChange={(e) => setException(e.target.value)} error={m.fieldErrors.exceptionNote} />
            )}
            {canApprove && (
              <Button block size="lg" loading={m.pending === 'ap'} onClick={() => act('ap', () => api.post(`/admin/inspection/reports/${r.id}/approve`, { exceptionNote: exception || undefined }), 'اعتُمد الفحص وأُرسل للعميل')}>
                اعتماد الفحص
              </Button>
            )}
            {canReview && !canApprove && (
              <Button block loading={m.pending === 'ok'} onClick={() => act('ok', () => api.post(`/admin/inspection/reports/${r.id}/review`, { decision: 'approve', note }), 'اعتُمد فنيًا — بانتظار الاعتماد النهائي')}>اعتماد فني</Button>
            )}
            <Textarea label="ملاحظة للفني (مطلوبة عند الإعادة)" rows={2} value={note} onChange={(e) => setNote(e.target.value)} error={m.fieldErrors.note} />
            <Button block variant="outline" loading={m.pending === 'ch'} onClick={() => act('ch', () => api.post(`/admin/inspection/reports/${r.id}/review`, { decision: 'changes', note }), 'أُعيد الفحص للفني للتعديل')}>إعادة للفني للتعديل</Button>
          </div>
        )}
        {canApprove && r.status === 'TECH_APPROVED' && (
          <div className="space-y-2">
            {r.auto.notInspected.some((x) => x.essential) && (
              <Textarea label="استثناء موثق لبنود أساسية لم تُفحص" rows={2} value={exception} onChange={(e) => setException(e.target.value)} error={m.fieldErrors.exceptionNote} />
            )}
            <Button block size="lg" loading={m.pending === 'ap'} onClick={() => act('ap', () => api.post(`/admin/inspection/reports/${r.id}/approve`, { exceptionNote: exception || undefined }), 'اعتُمد الفحص وأُرسل للعميل')}>
              الاعتماد النهائي وإرسال للعميل
            </Button>
          </div>
        )}
        {r.status === 'APPROVED' && (canFill || canReview || canApprove) && (
          <Button block variant="outline" onClick={() => setRevise(true)}>تعديل (إصدار جديد يحتاج اعتمادًا)</Button>
        )}
        {r.exceptionNote && <p className="rounded-lg bg-subtle p-2 text-xs">استثناء: {r.exceptionNote}</p>}
      </div>
      {revise && <ReviseDialog id={r.id} onClose={() => setRevise(false)} onDone={(nid) => navigate(`/admin/inspection/${nid}`)} />}
    </Panel>
  );
}

function ReviseDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (id: string) => void }) {
  const m = useMutation();
  const [reason, setReason] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="إصدار جديد من التقرير"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button loading={m.busy} onClick={async () => { const r = await m.run('rv', () => api.post<{ id: string }>(`/admin/inspection/reports/${id}/revise`, { reason }), 'أُنشئ الإصدار الجديد'); if (r) onDone(r.id); }}>إنشاء</Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">تبقى النسخة المعتمدة الحالية محفوظة وظاهرة للعميل حتى اعتماد الإصدار الجديد.</p>
      <Input label="سبب التعديل" value={reason} onChange={(e) => setReason(e.target.value)} error={m.fieldErrors.reason} />
    </Modal>
  );
}


/** ربط الأجهزة المسجلة (من ملف المعدات) بالتقرير — لتتبع استخدام كل جهاز */
function EquipmentPicker({ value, onChange, disabled }: { value: string[]; onChange: (ids: string[]) => void; disabled: boolean }) {
  const q = useAdminQuery(() => api.get<{ id: string; code: string; name: string }[]>('/admin/field/equipment').catch(() => []), []);
  if (!q.data?.length) return null;
  return (
    <div>
      <p className="mb-1 text-sm font-medium">أجهزة الشركة المستخدمة</p>
      <div className="flex flex-wrap gap-1.5">
        {q.data.map((e) => {
          const on = value.includes(e.id);
          return (
            <button key={e.id} type="button" disabled={disabled} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== e.id) : [...value, e.id])} className={on ? 'rounded-lg border border-primary bg-primary/10 px-2.5 py-1 text-sm' : 'rounded-lg border border-line px-2.5 py-1 text-sm'}>
              {e.name} <span className="ltr text-xs text-muted">{e.code}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
