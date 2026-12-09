import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel, StatTile } from '../../components/admin/ui';
import { Button, buttonClass, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

type Meta = { stages: { key: string; label: string }[]; sources: Record<string, string>; lostReasons: Record<string, string> };
type Lead = {
  id: string; code: string; name: string; phone: string; email: string; source: string; sourceLabel: string; stage: string; stageLabel: string; serviceInterest: string; area: string;
  nextFollowUpAt: string | null; expectedValue: number; lostReason: string | null; lostNote: string | null; notes: string; createdAt: string; updatedAt: string; overdue?: boolean;
  campaign: { id: string; name: string } | null; owner?: { id: string; name: string } | null; ownerId: string | null; utm: Record<string, string> | null; customerId: string | null;
};
const STAGE_TONE: Record<string, 'neutral' | 'brand' | 'sand' | 'success' | 'danger'> = { NEW: 'sand', CONTACTED: 'neutral', INTERESTED: 'brand', INFO_REQUESTED: 'neutral', QUOTE_REQUESTED: 'brand', VISIT_BOOKED: 'brand', PROPOSAL_SENT: 'brand', AWAITING_DECISION: 'sand', WON: 'success', LOST: 'danger' };
const useMeta = () => useAdminQuery(() => api.get<Meta>('/admin/crm/meta'), []);

function CrmNav() {
  const tabs = [['/admin/crm', 'العملاء المحتملون'], ['/admin/crm/stats', 'مؤشرات التسويق'], ['/admin/crm/campaigns', 'الحملات وروابط التتبع'], ['/admin/crm/deliveries', 'سجل الإرسال']];
  const path = window.location.pathname.replace(/\/$/, '');
  return <nav className="mb-5 flex flex-wrap gap-1.5 border-b border-line pb-3" aria-label="أقسام التسويق">{tabs.map(([to, l]) => <Link key={to} to={to} className={cx('rounded-lg px-3 py-1.5 text-sm', path === to ? 'bg-ink text-white' : 'text-muted hover:bg-subtle')}>{l}</Link>)}</nav>;
}

/** خط المبيعات: العملاء المحتملون حسب المرحلة، والمتابعات المستحقة */
export default function Leads() {
  useDocumentTitle('العملاء المحتملون');
  const meta = useMeta();
  const [f, setF] = useState({ q: '', stage: '', source: '', due: false, mine: false });
  const q = useAdminQuery(() => api.get<Lead[]>('/admin/crm/leads', { q: f.q || undefined, stage: f.stage || undefined, source: f.source || undefined, due: f.due ? 'true' : undefined, ownerId: f.mine ? 'me' : undefined }), [f.q, f.stage, f.source, f.due, f.mine], { keep: true });
  const [add, setAdd] = useState(false);
  const [view, setView] = useState<'board' | 'list'>('board');
  const stages = meta.data?.stages ?? [];
  return (
    <AdminPage title="التسويق والمبيعات" description="كل من يتواصل لأول مرة يُسجل عميلًا محتملًا — من الحجز والموقع تلقائيًا أو يدويًا" actions={<Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> عميل محتمل</Button>}>
      <CrmNav />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input className="input max-w-xs" placeholder="الاسم، الهاتف، الرمز" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select className="input max-w-[180px]" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })} aria-label="المرحلة"><option value="">كل المراحل</option>{stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
        <select className="input max-w-[160px]" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} aria-label="المصدر"><option value="">كل المصادر</option>{Object.entries(meta.data?.sources ?? {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={f.due} onChange={(e) => setF({ ...f, due: e.target.checked })} /> متابعات مستحقة</label>
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={f.mine} onChange={(e) => setF({ ...f, mine: e.target.checked })} /> المسندة لي</label>
        <span className="ms-auto flex gap-1"><Button size="sm" variant={view === 'board' ? 'primary' : 'outline'} onClick={() => setView('board')}>لوحة</Button><Button size="sm" variant={view === 'list' ? 'primary' : 'outline'} onClick={() => setView('list')}>قائمة</Button></span>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={6} /> : view === 'board' ? (
        <div className="flex gap-3 overflow-x-auto pb-3">
          {stages.filter((s) => !f.stage || s.key === f.stage).map((s) => {
            const items = q.data!.filter((l) => l.stage === s.key);
            return (
              <div key={s.key} className="w-64 shrink-0 rounded-xl bg-subtle p-2">
                <p className="mb-2 flex justify-between px-1 text-sm font-semibold"><span>{s.label}</span><span className="text-muted">{items.length}</span></p>
                <ul className="space-y-2">
                  {items.map((l) => <li key={l.id}><LeadCard l={l} /></li>)}
                </ul>
              </div>
            );
          })}
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {!q.data.length && <li className="p-6 text-center text-muted">لا يوجد عملاء محتملون.</li>}
          {q.data.map((l) => (
            <li key={l.id}>
              <Link to={`/admin/crm/leads/${l.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                <span><b>{l.name}</b> <span className="ltr text-xs text-muted">{l.phone}</span><span className="block text-sm text-muted">{l.sourceLabel}{l.campaign && ` · ${l.campaign.name}`} · {l.serviceInterest || '—'}{l.owner && ` · ${l.owner.name}`}</span></span>
                <span className="flex items-center gap-2">{l.nextFollowUpAt && <span className={cx('text-xs', l.overdue ? 'text-danger' : 'text-muted')}>متابعة {formatDate(l.nextFollowUpAt)}</span>}<Tag tone={STAGE_TONE[l.stage]}>{l.stageLabel}</Tag></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {add && <LeadModal meta={meta.data ?? undefined} onClose={() => setAdd(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

function LeadCard({ l }: { l: Lead }) {
  return (
    <Link to={`/admin/crm/leads/${l.id}`} className="block rounded-lg border border-line bg-surface p-2.5 text-sm hover:shadow-lift">
      <b>{l.name}</b>
      <span className="block text-xs text-muted">{l.sourceLabel}{l.campaign && ` · ${l.campaign.name}`}</span>
      {l.serviceInterest && <span className="block truncate text-xs">{l.serviceInterest}</span>}
      <span className="mt-1 flex justify-between text-xs">
        {l.expectedValue > 0 ? <span className="tabular-nums">{formatJOD(l.expectedValue)}</span> : <span />}
        {l.nextFollowUpAt && <span className={l.overdue ? 'font-bold text-danger' : 'text-muted'}>{formatDate(l.nextFollowUpAt)}</span>}
      </span>
    </Link>
  );
}

function LeadModal({ meta, lead, onClose, onDone }: { meta?: Meta; lead?: Lead & { users: { id: string; name: string }[] }; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const camps = useAdminQuery(() => api.get<{ id: string; name: string; active: boolean }[]>('/admin/crm/campaigns'), []);
  const [v, setV] = useState({ name: lead?.name ?? '', phone: lead?.phone ?? '', email: lead?.email ?? '', source: lead?.source ?? 'WHATSAPP', campaignId: lead?.campaign?.id ?? '', serviceInterest: lead?.serviceInterest ?? '', area: lead?.area ?? '', expectedValue: String(lead?.expectedValue ?? ''), nextFollowUpAt: lead?.nextFollowUpAt?.slice(0, 10) ?? '', ownerId: lead?.ownerId ?? '', notes: lead?.notes ?? '' });
  const save = async () => {
    const body = { ...v, campaignId: v.campaignId || null, expectedValue: Number(v.expectedValue) || 0, nextFollowUpAt: v.nextFollowUpAt || null, ownerId: v.ownerId || null };
    if (!lead) delete (body as Partial<typeof body>).ownerId;
    if (await m.run('s', () => (lead ? api.patch(`/admin/crm/leads/${lead.id}`, body) : api.post('/admin/crm/leads', body)), 'تم الحفظ')) { onDone(); onClose(); }
  };
  return (
    <Modal open onClose={onClose} title={lead ? 'تعديل العميل المحتمل' : 'عميل محتمل جديد'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={save}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
        <Input label="الهاتف" dir="ltr" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} error={m.fieldErrors.phone} />
        <Select label="المصدر" value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })}>{Object.entries(meta?.sources ?? {}).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Select label="الحملة" value={v.campaignId} onChange={(e) => setV({ ...v, campaignId: e.target.value })}><option value="">—</option>{camps.data?.filter((c) => c.active || c.id === v.campaignId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Input label="الخدمة المهتم بها" value={v.serviceInterest} onChange={(e) => setV({ ...v, serviceInterest: e.target.value })} />
        <Input label="المنطقة" value={v.area} onChange={(e) => setV({ ...v, area: e.target.value })} optional />
        <Input label="القيمة المتوقعة" type="number" min={0} value={v.expectedValue} onChange={(e) => setV({ ...v, expectedValue: e.target.value })} optional />
        <Input label="موعد المتابعة القادم" type="date" value={v.nextFollowUpAt} onChange={(e) => setV({ ...v, nextFollowUpAt: e.target.value })} optional />
        {lead && <Select label="الموظف المسؤول" value={v.ownerId} onChange={(e) => setV({ ...v, ownerId: e.target.value })}><option value="">—</option>{lead.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} wrapperClassName="sm:col-span-2" optional />
      </div>
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}

type LeadDetailT = Lead & {
  activities: { id: string; kind: string; text: string; fromStage: string | null; toStage: string | null; byId: string | null; createdAt: string }[];
  customer: { id: string; name: string; phone: string } | null; request: { id: string; number: number; status: string } | null; users: { id: string; name: string }[];
  campaign: { id: string; name: string; code: string } | null;
};

export function LeadDetail() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<LeadDetailT>(`/admin/crm/leads/${id}`), [id]);
  const meta = useMeta();
  const m = useMutation();
  const [edit, setEdit] = useState(false);
  const [act, setAct] = useState({ kind: 'CALL', text: '', nextFollowUpAt: '' });
  const [stage, setStage] = useState<{ stage: string; lostReason: string; lostNote: string; note: string } | null>(null);
  useDocumentTitle(q.data?.name ?? 'عميل محتمل');
  if (q.error) return <AdminPage title="عميل محتمل"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const l = q.data;
  if (!l) return <AdminPage title="عميل محتمل"><DetailSkeleton /></AdminPage>;
  const label = (k: string | null) => meta.data?.stages.find((s) => s.key === k)?.label ?? k;
  const userName = (uid: string | null) => l.users.find((u) => u.id === uid)?.name ?? 'النظام';
  return (
    <AdminPage title={l.name} back={{ to: '/admin/crm', label: 'العملاء المحتملون' }} meta={<><Tag tone="dark"><span className="ltr">{l.code}</span></Tag><Tag tone={STAGE_TONE[l.stage]}>{l.stageLabel}</Tag></>}
      actions={<><Button size="sm" variant="outline" onClick={() => setEdit(true)}>تعديل</Button><a className={buttonClass('outline', 'sm')} href={`https://wa.me/${l.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">واتساب</a></>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="المرحلة">
            <div className="flex flex-wrap gap-1.5">
              {meta.data?.stages.map((s) => (
                <button key={s.key} type="button" disabled={s.key === l.stage} onClick={() => setStage({ stage: s.key, lostReason: '', lostNote: '', note: '' })} className={cx('rounded-full border px-3 py-1 text-xs', s.key === l.stage ? 'border-primary bg-primary text-white' : 'border-line hover:bg-subtle')}>{s.label}</button>
              ))}
            </div>
            {l.stage === 'LOST' && l.lostReason && <p className="mt-2 text-sm text-danger">سبب الخسارة: {meta.data?.lostReasons[l.lostReason]}{l.lostNote && ` — ${l.lostNote}`}</p>}
          </Panel>
          <Panel title="تسجيل تواصل">
            <div className="grid gap-2 sm:grid-cols-[140px_1fr]">
              <select className="input" value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })} aria-label="النوع"><option value="CALL">مكالمة</option><option value="WHATSAPP">واتساب</option><option value="NOTE">ملاحظة</option></select>
              <input className="input" placeholder="ما الذي تم؟" value={act.text} onChange={(e) => setAct({ ...act, text: e.target.value })} />
              <Input label="المتابعة القادمة" type="date" value={act.nextFollowUpAt} onChange={(e) => setAct({ ...act, nextFollowUpAt: e.target.value })} optional />
              <div className="flex items-end"><Button loading={m.pending === 'a'} onClick={async () => { if (await m.run('a', () => api.post(`/admin/crm/leads/${l.id}/activities`, { ...act, nextFollowUpAt: act.nextFollowUpAt || undefined }), 'سُجل')) { setAct({ kind: 'CALL', text: '', nextFollowUpAt: '' }); q.reload(); } }}>تسجيل</Button></div>
            </div>
          </Panel>
          <Panel title="سجل التواصل" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {l.activities.map((a) => (
                <li key={a.id} className="px-4 py-2">
                  {a.toStage && <span className="me-1"><Tag tone={STAGE_TONE[a.toStage]}>{a.fromStage ? `${label(a.fromStage)} ← ` : ''}{label(a.toStage)}</Tag></span>}
                  {a.kind === 'CALL' && '📞 '}{a.kind === 'WHATSAPP' && '💬 '}{a.text}
                  <span className="block text-xs text-muted">{userName(a.byId)} · {formatDate(a.createdAt, true)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
        <Panel title="البيانات">
          <dl className="space-y-2 text-sm">
            <div><dt className="text-muted">الهاتف</dt><dd className="ltr text-end">{l.phone}</dd></div>
            <div><dt className="text-muted">المصدر / الحملة</dt><dd>{l.sourceLabel}{l.campaign && ` · ${l.campaign.name}`}</dd></div>
            {l.utm && <div><dt className="text-muted">UTM</dt><dd className="ltr text-xs">{Object.entries(l.utm).map(([k, v]) => `${k}=${v}`).join(' · ')}</dd></div>}
            <div><dt className="text-muted">الخدمة</dt><dd>{l.serviceInterest || '—'}</dd></div>
            <div><dt className="text-muted">القيمة المتوقعة</dt><dd>{formatJOD(l.expectedValue)}</dd></div>
            <div><dt className="text-muted">المسؤول</dt><dd>{userName(l.ownerId)}</dd></div>
            <div><dt className="text-muted">المتابعة القادمة</dt><dd className={cx(l.nextFollowUpAt && new Date(l.nextFollowUpAt) < new Date() && 'text-danger')}>{l.nextFollowUpAt ? formatDate(l.nextFollowUpAt) : '—'}</dd></div>
            <div><dt className="text-muted">تاريخ التواصل الأول</dt><dd>{formatDate(l.createdAt, true)}</dd></div>
            {l.customer && <div><dt className="text-muted">ملف العميل</dt><dd><Link className="hover:underline" to={`/admin/customers/${l.customer.id}`}>{l.customer.name}</Link></dd></div>}
            {l.request && <div><dt className="text-muted">الطلب</dt><dd><Link className="hover:underline" to={`/admin/service-requests/${l.request.id}`}>#{l.request.number}</Link></dd></div>}
            {l.notes && <div><dt className="text-muted">ملاحظات</dt><dd className="whitespace-pre-line">{l.notes}</dd></div>}
          </dl>
        </Panel>
      </div>
      {edit && <LeadModal meta={meta.data ?? undefined} lead={l} onClose={() => setEdit(false)} onDone={q.reload} />}
      {stage && (
        <Modal open size="sm" onClose={() => setStage(null)} title={`نقل إلى: ${label(stage.stage)}`} footer={<><Button variant="outline" onClick={() => setStage(null)}>إلغاء</Button><Button loading={m.pending === 'st'} onClick={async () => { if (await m.run('st', () => api.patch(`/admin/crm/leads/${l.id}`, { stage: stage.stage, lostReason: stage.lostReason || undefined, lostNote: stage.lostNote || undefined, note: stage.note || undefined }), 'تم النقل')) { setStage(null); q.reload(); } }}>تأكيد</Button></>}>
          {stage.stage === 'LOST' && (
            <>
              <Select label="سبب عدم إتمام الصفقة" value={stage.lostReason} onChange={(e) => setStage({ ...stage, lostReason: e.target.value })} error={m.fieldErrors.lostReason}><option value="">اختر</option>{Object.entries(meta.data?.lostReasons ?? {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
              <Input label="تفاصيل" value={stage.lostNote} onChange={(e) => setStage({ ...stage, lostNote: e.target.value })} optional wrapperClassName="mt-2" />
            </>
          )}
          <Input label="ملاحظة" value={stage.note} onChange={(e) => setStage({ ...stage, note: e.target.value })} optional wrapperClassName="mt-2" />
        </Modal>
      )}
    </AdminPage>
  );
}

// ───────────── الحملات ─────────────

type Campaign = { id: string; name: string; code: string; source: string; sourceLabel: string; startDate: string | null; endDate: string | null; budget: number; spend: number; notes: string; active: boolean; _count: { leads: number }; won: number; cac: number | null };

export function Campaigns() {
  useDocumentTitle('الحملات');
  const q = useAdminQuery(() => api.get<Campaign[]>('/admin/crm/campaigns'), []);
  const meta = useMeta();
  const m = useMutation();
  const [edit, setEdit] = useState<Campaign | 'new' | null>(null);
  const [link, setLink] = useState({ campaign: '', path: '/' });
  const base = typeof window !== 'undefined' ? window.location.origin : 'https://farjarcorp.online';
  const c = q.data?.find((x) => x.code === link.campaign);
  const url = c ? `${base}${link.path.startsWith('/') ? link.path : `/${link.path}`}?utm_source=${encodeURIComponent(c.source.toLowerCase())}&utm_medium=${c.source === 'PAID_CAMPAIGN' ? 'paid' : 'social'}&utm_campaign=${encodeURIComponent(c.code)}` : '';
  return (
    <AdminPage title="الحملات وروابط التتبع" actions={<Button size="sm" onClick={() => setEdit('new')}><Icon name="plus" className="h-4 w-4" /> حملة</Button>}>
      <CrmNav />
      <Panel title="منشئ رابط التتبع (UTM)">
        <div className="grid gap-2 sm:grid-cols-[200px_200px_1fr]">
          <select className="input" value={link.campaign} onChange={(e) => setLink({ ...link, campaign: e.target.value })} aria-label="الحملة"><option value="">اختر الحملة</option>{q.data?.map((x) => <option key={x.id} value={x.code}>{x.name}</option>)}</select>
          <input className="input ltr" value={link.path} onChange={(e) => setLink({ ...link, path: e.target.value })} aria-label="الصفحة" placeholder="/services" />
          <div className="flex gap-2"><input className="input ltr flex-1 text-xs" readOnly value={url} aria-label="الرابط" /><Button size="sm" variant="outline" disabled={!url} onClick={() => navigator.clipboard?.writeText(url)}>نسخ</Button></div>
        </div>
        <p className="mt-2 text-xs text-muted">أي حجز أو طلب اشتراك يأتي من هذا الرابط يُنسب للحملة تلقائيًا.</p>
      </Panel>
      <div className="mt-4">
        {!q.data ? <SkeletonRows rows={3} /> : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
            {!q.data.length && <li className="p-6 text-center text-muted">لا توجد حملات.</li>}
            {q.data.map((x) => (
              <li key={x.id} className={cx('flex flex-wrap items-center justify-between gap-2 px-4 py-3', !x.active && 'opacity-60')}>
                <span><b>{x.name}</b> <span className="ltr text-xs text-muted">{x.code}</span><span className="block text-muted">{x.sourceLabel}{x.startDate && ` · ${formatDate(x.startDate)}`}{x.endDate && ` ← ${formatDate(x.endDate)}`}</span></span>
                <span className="flex items-center gap-3 tabular-nums">
                  <span>{x._count.leads} عميل محتمل · {x.won} بيع</span>
                  <span className="text-muted">إنفاق {formatJOD(x.spend)}{x.cac != null && ` · تكلفة الاكتساب ${formatJOD(x.cac)}`}</span>
                  <Button size="sm" variant="ghost" onClick={() => setEdit(x)}>تعديل</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {edit && <CampaignModal c={edit === 'new' ? undefined : edit} sources={meta.data?.sources ?? {}} busy={m.busy} onClose={() => setEdit(null)} onSave={async (body) => { if (await m.run('c', () => (edit === 'new' ? api.post('/admin/crm/campaigns', body) : api.patch(`/admin/crm/campaigns/${edit.id}`, body)), 'تم الحفظ')) { setEdit(null); q.reload(); } }} errors={m.fieldErrors} />}
    </AdminPage>
  );
}

function CampaignModal({ c, sources, busy, errors, onClose, onSave }: { c?: Campaign; sources: Record<string, string>; busy: boolean; errors: Record<string, string>; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ name: c?.name ?? '', code: c?.code ?? '', source: c?.source ?? 'INSTAGRAM', startDate: c?.startDate?.slice(0, 10) ?? '', endDate: c?.endDate?.slice(0, 10) ?? '', budget: String(c?.budget ?? ''), spend: String(c?.spend ?? ''), notes: c?.notes ?? '', active: c?.active ?? true });
  return (
    <Modal open onClose={onClose} title={c ? 'تعديل الحملة' : 'حملة جديدة'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={busy} onClick={() => { const b: Record<string, unknown> = { ...v, budget: Number(v.budget) || 0, spend: Number(v.spend) || 0, startDate: v.startDate || null, endDate: v.endDate || null }; if (c) delete b.code; onSave(b); }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={errors.name} />
        <Input label="الرمز (utm_campaign)" dir="ltr" value={v.code} disabled={Boolean(c)} onChange={(e) => setV({ ...v, code: e.target.value })} error={errors.code} hint="حروف لاتينية وأرقام وشرطة" />
        <Select label="المنصة" value={v.source} onChange={(e) => setV({ ...v, source: e.target.value })}>{Object.entries(sources).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <span />
        <Input label="البداية" type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} optional />
        <Input label="النهاية" type="date" value={v.endDate} onChange={(e) => setV({ ...v, endDate: e.target.value })} optional />
        <Input label="الموازنة" type="number" min={0} value={v.budget} onChange={(e) => setV({ ...v, budget: e.target.value })} optional />
        <Input label="الإنفاق الفعلي" type="number" min={0} value={v.spend} onChange={(e) => setV({ ...v, spend: e.target.value })} hint="لحساب تكلفة اكتساب العميل" />
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} wrapperClassName="sm:col-span-2" optional />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> نشطة</label>
      </div>
    </Modal>
  );
}

// ───────────── المؤشرات ─────────────

type Stats = {
  leads: number; newCustomers: number; bookings: number; won: number; lost: number; open: number; conversion: number; sales: number; cac: number | null;
  funnel: { key: string; label: string; count: number }[];
  bySource: { key: string; label: string; leads: number; won: number; conversion: number; sales: number; collected: number }[];
  byCampaign: { id: string; name: string; leads: number; won: number; spend: number; cac: number | null; sales: number; collected: number }[];
  topServices: { name: string; leads: number; won: number }[];
  lostReasons: { key: string; label: string; count: number }[];
  note: string;
};

export function CrmStats() {
  useDocumentTitle('مؤشرات التسويق');
  const [range, setRange] = useState({ from: '', to: '' });
  const q = useAdminQuery(() => api.get<Stats>('/admin/crm/stats', { from: range.from || undefined, to: range.to || undefined }), [range.from, range.to], { keep: true });
  const s = q.data;
  const maxFunnel = Math.max(1, ...(s?.funnel.map((x) => x.count) ?? [1]));
  return (
    <AdminPage title="مؤشرات التسويق">
      <CrmNav />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Input label="من" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <Input label="إلى" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <span className="pb-3 text-xs text-muted">الافتراضي: آخر 90 يومًا</span>
      </div>
      {!s ? <SkeletonRows rows={6} /> : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="العملاء المحتملون" value={s.leads} sub={`${s.open} مفتوح · ${s.lost} خسارة`} tone="brand" />
            <StatTile label="العملاء الجدد" value={s.newCustomers} />
            <StatTile label="الحجوزات" value={s.bookings} />
            <StatTile label="نسبة التحويل" value={`${s.conversion}%`} sub={`${s.won} صفقة`} tone="sand" />
            <StatTile label="قيمة المبيعات" value={formatJOD(s.sales)} />
            <StatTile label="تكلفة اكتساب العميل" value={s.cac != null ? formatJOD(s.cac) : '—'} sub="إنفاق الحملات ÷ الصفقات" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="مراحل البيع">
              <ul className="space-y-1.5 text-sm">{s.funnel.map((f) => <li key={f.key} className="grid grid-cols-[130px_1fr_40px] items-center gap-2"><span>{f.label}</span><div className="h-2 overflow-hidden rounded-full bg-subtle"><div className={cx('h-full', f.key === 'LOST' ? 'bg-danger' : f.key === 'WON' ? 'bg-success' : 'bg-primary')} style={{ width: `${(f.count / maxFunnel) * 100}%` }} /></div><span className="text-end tabular-nums">{f.count}</span></li>)}</ul>
            </Panel>
            <Panel title="أسباب خسارة العملاء">
              {!s.lostReasons.length ? <p className="text-sm text-muted">لا توجد صفقات خاسرة.</p> : <ul className="space-y-1 text-sm">{s.lostReasons.map((r) => <li key={r.key} className="flex justify-between"><span>{r.label}</span><b>{r.count}</b></li>)}</ul>}
            </Panel>
          </div>
          <Panel title="المصادر: العملاء والتحويل والإيراد المحصل" bodyClassName="p-0">
            <table className="w-full text-sm">
              <thead className="bg-subtle text-muted"><tr><th className="p-2 text-start">المصدر</th><th className="p-2">محتملون</th><th className="p-2">صفقات</th><th className="p-2">التحويل</th><th className="p-2">المبيعات</th><th className="p-2">المحصل</th></tr></thead>
              <tbody className="divide-y divide-line">{s.bySource.map((x) => <tr key={x.key}><td className="p-2">{x.label}</td><td className="p-2 text-center">{x.leads}</td><td className="p-2 text-center">{x.won}</td><td className="p-2 text-center">{x.conversion}%</td><td className="p-2 text-center tabular-nums">{formatJOD(x.sales)}</td><td className="p-2 text-center tabular-nums">{formatJOD(x.collected)}</td></tr>)}</tbody>
            </table>
          </Panel>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="أفضل الحملات">
              <ul className="space-y-1 text-sm">{s.byCampaign.map((c) => <li key={c.id} className="flex justify-between gap-2"><span>{c.name}</span><span className="tabular-nums text-muted">{c.leads} محتمل · {c.won} بيع{c.cac != null && ` · ${formatJOD(c.cac)}/عميل`}</span></li>)}{!s.byCampaign.length && <li className="text-muted">—</li>}</ul>
            </Panel>
            <Panel title="أفضل الخدمات">
              <ul className="space-y-1 text-sm">{s.topServices.map((x) => <li key={x.name} className="flex justify-between gap-2"><span className="truncate">{x.name}</span><span className="tabular-nums text-muted">{x.leads} محتمل · {x.won} بيع</span></li>)}</ul>
            </Panel>
          </div>
          <p className="text-xs text-muted">{s.note}</p>
        </div>
      )}
    </AdminPage>
  );
}

// ───────────── سجل الإرسال ─────────────

export function Deliveries() {
  useDocumentTitle('سجل الإرسال');
  const [status, setStatus] = useState('');
  const q = useAdminQuery(() => api.get<{ id: string; key: string; channel: string; to: string; subject: string; body: string; status: string; attempts: number; lastError: string | null; sentAt: string | null; createdAt: string }[]>('/admin/crm/deliveries', { status: status || undefined }), [status], { keep: true });
  const m = useMutation();
  const TONE: Record<string, 'success' | 'danger' | 'sand' | 'neutral'> = { SENT: 'success', FAILED: 'danger', PENDING: 'sand', SKIPPED: 'neutral' };
  const LABEL: Record<string, string> = { SENT: 'أُرسلت', FAILED: 'فشلت', PENDING: 'بالانتظار', SKIPPED: 'القناة غير مربوطة' };
  return (
    <AdminPage title="سجل إرسال الإشعارات" description="البريد وواتساب: حالة كل رسالة، ومحاولات الإعادة دون تكرار. واتساب يُرسل آليًا فقط مع الربط الرسمي WhatsApp Business API.">
      <CrmNav />
      <select className="input mb-4 max-w-[200px]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة"><option value="">الكل</option>{Object.entries(LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      {!q.data ? <SkeletonRows rows={5} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد رسائل.</li>}
          {q.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
              <span><b>{d.subject || d.body.slice(0, 50)}</b><span className="block text-xs text-muted">{d.channel === 'email' ? 'بريد' : d.channel === 'whatsapp' ? 'واتساب' : d.channel} · <span className="ltr">{d.to}</span> · {formatDate(d.createdAt, true)} · محاولات {d.attempts}{d.lastError && ` · ${d.lastError}`}</span></span>
              <span className="flex items-center gap-2"><Tag tone={TONE[d.status]}>{LABEL[d.status]}</Tag>{d.status === 'FAILED' && <Button size="sm" variant="ghost" loading={m.pending === d.id} onClick={async () => { if (await m.run(d.id, () => api.post(`/admin/crm/deliveries/${d.id}/retry`), 'أُعيدت للطابور')) q.reload(); }}>إعادة المحاولة</Button>}</span>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}
