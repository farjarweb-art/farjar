import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { CustomerPicker, type PickedCustomer } from '../../components/admin/CustomerPicker';
import { AdminPage, DetailSkeleton, Panel, StatTile } from '../../components/admin/ui';
import { Button, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

type Plan = { id: string; name: string; description: string; visitsPerYear: number; included: string[]; excluded: string[]; limits: string; price: number; durationMonths: number; renewalTerms: string; cancellationTerms: string; priority: string; eligibleTypes: string[]; showOnHome: boolean; active: boolean; sortOrder: number; _count?: { contracts: number } };
type ContractRow = { id: string; number: string; status: string; statusLabel: string; startDate: string; endDate: string; value: number; customer: { id: string; name: string; phone: string }; plan: { name: string }; visitsTotal: number; visitsDone: number; visitsOverdue: number; daysLeft: number };
const STATUS_TONE: Record<string, 'neutral' | 'brand' | 'sand' | 'success' | 'danger'> = { DRAFT: 'sand', ACTIVE: 'success', SUSPENDED: 'sand', EXPIRED: 'neutral', CANCELLED: 'danger', RENEWED: 'brand' };
const PRIORITY: Record<string, string> = { STANDARD: 'عادية', HIGH: 'مرتفعة', URGENT: 'عاجلة' };
const VISIT: Record<string, [string, 'neutral' | 'brand' | 'sand' | 'success' | 'danger']> = { SCHEDULED: ['مجدولة', 'neutral'], BOOKED: ['محجوزة', 'brand'], DONE: ['منفذة', 'success'], MISSED: ['فائتة', 'danger'], CANCELLED: ['ملغاة', 'neutral'] };

function CareNav() {
  const tabs = [['/admin/care', 'العقود والزيارات'], ['/admin/care/plans', 'الباقات']];
  const path = window.location.pathname.replace(/\/$/, '');
  return <nav className="mb-5 flex flex-wrap gap-1.5 border-b border-line pb-3" aria-label="أقسام FARJAR CARE">{tabs.map(([to, l]) => <Link key={to} to={to} className={cx('rounded-lg px-3 py-1.5 text-sm', path === to ? 'bg-ink text-white' : 'text-muted hover:bg-subtle')}>{l}</Link>)}</nav>;
}

/** FARJAR CARE: العقود (نشطة، منتهية، معلقة، ملغاة) والزيارات الدورية القادمة والمتأخرة */
export default function CareContracts() {
  useDocumentTitle('FARJAR CARE');
  const [f, setF] = useState({ status: '', q: '' });
  const q = useAdminQuery(() => api.get<ContractRow[]>('/admin/care/contracts', { status: f.status || undefined, q: f.q || undefined }), [f.status, f.q], { keep: true });
  const visits = useAdminQuery(() => api.get<{ id: string; dueDate: string; status: string; seq: number; overdue: boolean; contract: { id: string; number: string; customer: { name: string; phone: string } }; property: { title: string; area: string } | null }[]>('/admin/care/visits', { days: 30 }), [], { keep: true });
  const [add, setAdd] = useState(false);
  const rows = q.data ?? [];
  return (
    <AdminPage title="FARJAR CARE" description="اشتراكات الصيانة الدورية — حدود الخدمة واضحة، والزيارات تُتابع حتى تنفيذها" actions={<Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> عقد</Button>}>
      <CareNav />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="عقود نشطة" value={rows.filter((c) => c.status === 'ACTIVE').length} tone="brand" />
        <StatTile label="قيمة الاشتراكات النشطة" value={formatJOD(rows.filter((c) => c.status === 'ACTIVE').reduce((a, c) => a + c.value, 0))} />
        <StatTile label="تنتهي خلال 30 يومًا" value={rows.filter((c) => c.status === 'ACTIVE' && c.daysLeft <= 30).length} tone="sand" />
        <StatTile label="زيارات متأخرة" value={visits.data?.filter((v) => v.overdue).length ?? 0} tone="warn" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <div className="mb-3 flex flex-wrap gap-2">
            <input className="input max-w-xs" placeholder="رقم العقد أو اسم العميل" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
            <select className="input max-w-[180px]" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="الحالة"><option value="">كل الحالات</option>{['DRAFT', 'ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED', 'RENEWED'].map((s) => <option key={s} value={s}>{({ DRAFT: 'بانتظار التفعيل', ACTIVE: 'نشط', SUSPENDED: 'معلق', EXPIRED: 'منتهي', CANCELLED: 'ملغى', RENEWED: 'مُجدد' } as Record<string, string>)[s]}</option>)}</select>
          </div>
          {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={4} /> : (
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {!rows.length && <li className="p-6 text-center text-muted">لا توجد عقود.</li>}
              {rows.map((c) => (
                <li key={c.id}>
                  <Link to={`/admin/care/contracts/${c.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                    <span><b>{c.customer.name}</b> <span className="ltr text-xs text-muted">{c.number}</span><span className="block text-sm text-muted">{c.plan.name} · {formatDate(c.startDate)} ← {formatDate(c.endDate)} · زيارات {c.visitsDone}/{c.visitsTotal}{c.visitsOverdue > 0 && <span className="text-danger"> · {c.visitsOverdue} متأخرة</span>}</span></span>
                    <span className="flex items-center gap-2"><span className="tabular-nums text-sm">{formatJOD(c.value)}</span>{c.status === 'ACTIVE' && c.daysLeft <= 30 && <Tag tone="sand">ينتهي خلال {c.daysLeft} يوم</Tag>}<Tag tone={STATUS_TONE[c.status]}>{c.statusLabel}</Tag></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Panel title="الزيارات خلال 30 يومًا" bodyClassName="p-0">
          <ul className="divide-y divide-line text-sm">
            {!visits.data?.length && <li className="p-4 text-muted">لا توجد زيارات قريبة.</li>}
            {visits.data?.map((v) => (
              <li key={v.id} className="px-4 py-2">
                <Link className="hover:underline" to={`/admin/care/contracts/${v.contract.id}`}>{v.contract.customer.name}</Link> <Tag tone={VISIT[v.status][1]}>{VISIT[v.status][0]}</Tag>
                <span className={cx('block text-xs', v.overdue ? 'font-bold text-danger' : 'text-muted')}>{formatDate(v.dueDate)}{v.overdue && ' · متأخرة'} · {v.property?.title} {v.property?.area}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      {add && <ContractModal onClose={() => setAdd(false)} />}
    </AdminPage>
  );
}

function ContractModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const plans = useAdminQuery(() => api.get<Plan[]>('/admin/care/plans'), []);
  const m = useMutation();
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const props = useAdminQuery(() => (customer ? api.get<{ items: { id: string; code: string; title: string; type: string }[] }>('/admin/properties', { customerId: customer.id, pageSize: 50 }).then((r) => r.items) : Promise.resolve([])), [customer?.id]);
  const [v, setV] = useState({ planId: '', propertyIds: [] as string[], startDate: new Date().toISOString().slice(0, 10), value: '', notes: '' });
  const plan = plans.data?.find((p) => p.id === v.planId);
  return (
    <Modal open size="lg" onClose={onClose} title="عقد FARJAR CARE جديد" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { const r = await m.run('c', () => api.post<{ id: string }>('/admin/care/contracts', { ...v, customerId: customer?.id, value: v.value ? Number(v.value) : undefined }), 'أُنشئ العقد (بانتظار التفعيل)'); if (r) navigate(`/admin/care/contracts/${r.id}`); }}>إنشاء</Button></>}>
      <div className="space-y-3">
        <CustomerPicker label="العميل" value={customer} onChange={(c) => { setCustomer(c); setV({ ...v, propertyIds: [] }); }} error={m.fieldErrors.customerId} />
        <Select label="الباقة" value={v.planId} onChange={(e) => setV({ ...v, planId: e.target.value })} error={m.fieldErrors.planId}><option value="">اختر</option>{plans.data?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name} — {formatJOD(p.price)} / {p.durationMonths} شهر · {p.visitsPerYear} زيارات سنويًا</option>)}</Select>
        {plan && <p className="rounded-lg bg-subtle p-2 text-xs">مشمول: {plan.included.join('، ') || '—'} · غير مشمول: {plan.excluded.join('، ') || '—'}{plan.eligibleTypes.length > 0 && ` · العقارات المؤهلة: ${plan.eligibleTypes.join('، ')}`}</p>}
        {customer && (
          <div>
            <p className="label">العقارات المشمولة</p>
            {!props.data?.length ? <p className="text-sm text-muted">لا توجد عقارات لهذا العميل — أضفها من ملف العميل أولًا.</p> : (
              <div className="flex flex-wrap gap-1.5">{props.data.map((p) => { const on = v.propertyIds.includes(p.id); return <button key={p.id} type="button" aria-pressed={on} onClick={() => setV({ ...v, propertyIds: on ? v.propertyIds.filter((x) => x !== p.id) : [...v.propertyIds, p.id] })} className={cx('rounded-lg border px-3 py-1.5 text-sm', on ? 'border-primary bg-primary/10' : 'border-line')}>{p.title} <span className="text-xs text-muted">{p.type}</span></button>; })}</div>
            )}
            {m.fieldErrors.propertyIds && <p className="mt-1 text-sm text-danger">{m.fieldErrors.propertyIds}</p>}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="تاريخ البداية" type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} />
          <Input label="قيمة العقد" type="number" min={0} value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })} hint={plan ? `الافتراضي ${formatJOD(plan.price * Math.max(1, v.propertyIds.length))}` : undefined} optional />
        </div>
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} optional />
        {m.error && <p className="text-sm text-danger">{m.error}</p>}
      </div>
    </Modal>
  );
}

type ContractDetailT = ContractRow & {
  planSnapshot: Plan; propertyIds: string[]; notes: string; createdById: string; cancelReason: string | null; suspendReason: string | null; cancelledById: string | null; cancelledAt: string | null; renewalOfId: string | null;
  cancellation: { effectiveDate: string; value: number; invoiced: number; paid: number; outstanding: number; refundDue: number; visitsDone: number; visitsCancelled: number; settlementNote: string } | null;
  visits: { id: string; propertyId: string; seq: number; dueDate: string; status: string; note: string; doneAt: string | null; serviceRequestId: string | null }[];
  properties: { id: string; code: string; title: string; area: string; address: string }[];
  finance: { invoices: { id: string; number: string | null; status: string; total: number }[]; invoiced: number; paid: number; outstanding: number };
  renewal: { id: string; number: string; status: string } | null; previous: { id: string; number: string } | null;
  visitsRemaining: number; users: Record<string, string>;
};

export function CareContractDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { admin } = useAdmin();
  const q = useAdminQuery(() => api.get<ContractDetailT>(`/admin/care/contracts/${id}`), [id]);
  const m = useMutation();
  const [modal, setModal] = useState<'cancel' | 'suspend' | null>(null);
  const [visit, setVisit] = useState<ContractDetailT['visits'][number] | null>(null);
  useDocumentTitle(q.data?.number ?? 'عقد');
  if (q.error) return <AdminPage title="عقد"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const c = q.data;
  if (!c) return <AdminPage title="عقد"><DetailSkeleton /></AdminPage>;
  const p = c.planSnapshot;
  const propName = (pid: string) => c.properties.find((x) => x.id === pid)?.title ?? '—';
  const act = (key: string, fn: () => Promise<unknown>, msg: string) => m.run(key, fn, msg).then((r) => r && q.reload());
  return (
    <AdminPage title={`${c.customer.name} — ${p.name}`} back={{ to: '/admin/care', label: 'FARJAR CARE' }} meta={<><Tag tone="dark"><span className="ltr">{c.number}</span></Tag><Tag tone={STATUS_TONE[c.status]}>{c.statusLabel}</Tag></>}
      actions={
        <>
          {c.status === 'DRAFT' && <Button size="sm" loading={m.pending === 'act'} onClick={() => act('act', () => api.post(`/admin/care/contracts/${c.id}/activate`), 'فُعّل العقد ووُلّد جدول الزيارات')}>تفعيل</Button>}
          {c.status === 'ACTIVE' && <Button size="sm" variant="outline" onClick={() => setModal('suspend')}>تعليق</Button>}
          {c.status === 'SUSPENDED' && <Button size="sm" variant="outline" onClick={() => act('res', () => api.post(`/admin/care/contracts/${c.id}/resume`), 'استُؤنف العقد')}>استئناف</Button>}
          {['ACTIVE', 'EXPIRED'].includes(c.status) && !c.renewal && <Button size="sm" variant="outline" loading={m.pending === 'ren'} onClick={async () => { const r = await m.run('ren', () => api.post<{ id: string }>(`/admin/care/contracts/${c.id}/renew`), 'أُنشئ عقد التجديد'); if (r) navigate(`/admin/care/contracts/${r.id}`); }}>تجديد</Button>}
          {hasPerm(admin, 'finance.create') && c.status !== 'CANCELLED' && c.finance.invoiced + c.finance.invoices.filter((i) => i.status === 'DRAFT').reduce((a, i) => a + i.total, 0) < c.value && <Button size="sm" variant="outline" loading={m.pending === 'inv'} onClick={async () => { const r = await m.run('inv', () => api.post<{ id: string }>(`/admin/care/contracts/${c.id}/invoice`, {}), 'أُنشئت مسودة الفاتورة'); if (r) navigate(`/admin/accounting/invoices/${r.id}`); }}>فاتورة اشتراك</Button>}
          {!['CANCELLED', 'RENEWED', 'EXPIRED'].includes(c.status) && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setModal('cancel')}>إلغاء</Button>}
        </>
      }
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="قيمة العقد" value={formatJOD(c.value)} tone="brand" />
        <StatTile label="المفوتر / المحصل" value={`${formatJOD(c.finance.invoiced)} / ${formatJOD(c.finance.paid)}`} sub={c.finance.outstanding > 0 ? `مستحق ${formatJOD(c.finance.outstanding)}` : undefined} />
        <StatTile label="الزيارات المنفذة" value={`${c.visitsDone} / ${c.visitsTotal}`} sub={`متبقية ${c.visitsRemaining}`} />
        <StatTile label="المدة" value={`${formatDate(c.startDate)}`} sub={`حتى ${formatDate(c.endDate)}`} tone="sand" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {c.cancellation && (
            <Panel title="الأثر المالي والتعاقدي للإلغاء">
              <dl className="grid gap-1 text-sm sm:grid-cols-2">
                <div>السبب: <b>{c.cancelReason}</b></div><div>بتاريخ: {formatDate(c.cancellation.effectiveDate)} · {c.cancelledById && c.users[c.cancelledById]}</div>
                <div>المفوتر: {formatJOD(c.cancellation.invoiced)} · المحصل: {formatJOD(c.cancellation.paid)}</div><div>المستحق: {formatJOD(c.cancellation.outstanding)} · مسترد مستحق: {formatJOD(c.cancellation.refundDue)}</div>
                <div>زيارات منفذة: {c.cancellation.visitsDone} · ملغاة: {c.cancellation.visitsCancelled}</div><div>التسوية: {c.cancellation.settlementNote}</div>
              </dl>
            </Panel>
          )}
          <Panel title="جدول الزيارات الدورية" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {!c.visits.length && <li className="p-4 text-muted">يُولّد الجدول عند التفعيل.</li>}
              {c.visits.map((v) => {
                const late = (v.status === 'SCHEDULED' || v.status === 'BOOKED') && new Date(v.dueDate) < new Date();
                return (
                  <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <span>زيارة {v.seq} — {propName(v.propertyId)}<span className={cx('block text-xs', late ? 'font-bold text-danger' : 'text-muted')}>{formatDate(v.dueDate)}{late && ' · متأخرة'}{v.note && ` · ${v.note}`}{v.serviceRequestId && <> · <Link className="hover:underline" to={`/admin/service-requests/${v.serviceRequestId}`}>الطلب</Link></>}</span></span>
                    <span className="flex items-center gap-2"><Tag tone={VISIT[v.status][1]}>{VISIT[v.status][0]}</Tag>{c.status === 'ACTIVE' && !['DONE', 'CANCELLED'].includes(v.status) && <Button size="sm" variant="ghost" onClick={() => setVisit(v)}>تحديث</Button>}</span>
                  </li>
                );
              })}
            </ul>
          </Panel>
          <Panel title="الفواتير والمدفوعات" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {!c.finance.invoices.length && <li className="p-4 text-muted">لا توجد فواتير.</li>}
              {c.finance.invoices.map((i) => <li key={i.id} className="flex justify-between px-4 py-2"><Link className="ltr hover:underline" to={`/admin/accounting/invoices/${i.id}`}>{i.number ?? 'مسودة'}</Link><span className="tabular-nums">{formatJOD(i.total)} · {i.status}</span></li>)}
            </ul>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="شروط الباقة (كما وقت التعاقد)">
            <dl className="space-y-2 text-sm">
              <div><dt className="text-muted">الزيارات</dt><dd>{p.visitsPerYear} سنويًا · أولوية {PRIORITY[p.priority]}</dd></div>
              <div><dt className="text-muted">المشمول</dt><dd>{p.included.join('، ') || '—'}</dd></div>
              <div><dt className="text-muted">غير المشمول</dt><dd className="text-danger">{p.excluded.join('، ') || '—'}</dd></div>
              {p.limits && <div><dt className="text-muted">حدود الاستفادة</dt><dd>{p.limits}</dd></div>}
              {p.renewalTerms && <div><dt className="text-muted">التجديد</dt><dd>{p.renewalTerms}</dd></div>}
              {p.cancellationTerms && <div><dt className="text-muted">الإلغاء</dt><dd>{p.cancellationTerms}</dd></div>}
            </dl>
          </Panel>
          <Panel title="العقارات المشمولة">
            <ul className="space-y-1 text-sm">{c.properties.map((x) => <li key={x.id}><Link className="hover:underline" to={`/admin/properties/${x.id}`}>{x.title}</Link> <span className="text-xs text-muted">{x.area}</span></li>)}</ul>
          </Panel>
          <Panel title="الارتباطات">
            <ul className="space-y-1 text-sm">
              <li>العميل: <Link className="hover:underline" to={`/admin/customers/${c.customer.id}`}>{c.customer.name}</Link></li>
              {c.previous && <li>تجديد للعقد <Link className="ltr hover:underline" to={`/admin/care/contracts/${c.previous.id}`}>{c.previous.number}</Link></li>}
              {c.renewal && <li>جُدد بالعقد <Link className="ltr hover:underline" to={`/admin/care/contracts/${c.renewal.id}`}>{c.renewal.number}</Link></li>}
              {c.suspendReason && <li className="text-sand-700">سبب التعليق: {c.suspendReason}</li>}
              {c.notes && <li className="text-muted">{c.notes}</li>}
            </ul>
          </Panel>
        </div>
      </div>
      {modal === 'cancel' && <CancelModal id={c.id} paid={c.finance.paid} onClose={() => setModal(null)} onDone={q.reload} />}
      {modal === 'suspend' && <SuspendModal id={c.id} onClose={() => setModal(null)} onDone={q.reload} />}
      {visit && <VisitModal v={visit} onClose={() => setVisit(null)} onDone={q.reload} />}
    </AdminPage>
  );
}

function CancelModal({ id, paid, onClose, onDone }: { id: string; paid: number; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ reason: '', settlementNote: '', refundDue: '' });
  return (
    <Modal open onClose={onClose} title="إلغاء العقد" footer={<><Button variant="outline" onClick={onClose}>تراجع</Button><Button loading={m.busy} className="bg-danger" onClick={async () => { if (await m.run('c', () => api.post(`/admin/care/contracts/${id}/cancel`, { ...v, refundDue: Number(v.refundDue) || 0 }), 'أُلغي العقد وحُفظ أثره')) { onDone(); onClose(); } }}>تأكيد الإلغاء</Button></>}>
      <p className="mb-3 text-sm text-muted">يُحفظ مع الإلغاء: المفوتر والمحصل والمستحق، والزيارات المنفذة والملغاة، والتسوية المتفق عليها. الفواتير لا تُحذف.</p>
      <Textarea label="سبب الإلغاء" rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} error={m.fieldErrors.reason} />
      <Textarea label="التسوية المالية المتفق عليها" rows={2} value={v.settlementNote} onChange={(e) => setV({ ...v, settlementNote: e.target.value })} error={m.fieldErrors.settlementNote} wrapperClassName="mt-2" />
      <Input label={`مبلغ مسترد مستحق للعميل (المحصل ${formatJOD(paid)})`} type="number" min={0} value={v.refundDue} onChange={(e) => setV({ ...v, refundDue: e.target.value })} error={m.fieldErrors.refundDue} wrapperClassName="mt-2" hint="يُصرف بسند استرداد من المالية" />
    </Modal>
  );
}

function SuspendModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [reason, setReason] = useState('');
  return (
    <Modal open size="sm" onClose={onClose} title="تعليق العقد" footer={<><Button variant="outline" onClick={onClose}>تراجع</Button><Button loading={m.busy} onClick={async () => { if (await m.run('s', () => api.post(`/admin/care/contracts/${id}/suspend`, { reason }), 'عُلق العقد')) { onDone(); onClose(); } }}>تعليق</Button></>}>
      <Textarea label="السبب" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={m.fieldErrors.reason} />
    </Modal>
  );
}

function VisitModal({ v, onClose, onDone }: { v: ContractDetailT['visits'][number]; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [s, setS] = useState({ status: v.status, dueDate: v.dueDate.slice(0, 10), serviceRequestId: v.serviceRequestId ?? '', note: '' });
  return (
    <Modal open size="sm" onClose={onClose} title={`زيارة ${v.seq}`} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => {
      const body: Record<string, unknown> = { status: s.status, note: s.note || undefined, serviceRequestId: s.serviceRequestId || null };
      if (s.dueDate !== v.dueDate.slice(0, 10)) body.dueDate = `${s.dueDate}T09:00:00+03:00`;
      if (await m.run('v', () => api.patch(`/admin/care/visits/${v.id}`, body), 'حُدّثت الزيارة')) { onDone(); onClose(); }
    }}>حفظ</Button></>}>
      <div className="grid gap-3">
        <Select label="الحالة" value={s.status} onChange={(e) => setS({ ...s, status: e.target.value })}>{Object.entries(VISIT).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Input label="الموعد" type="date" value={s.dueDate} onChange={(e) => setS({ ...s, dueDate: e.target.value })} />
        <Input label="رقم طلب الزيارة (اختياري)" dir="ltr" value={s.serviceRequestId} onChange={(e) => setS({ ...s, serviceRequestId: e.target.value })} error={m.fieldErrors.serviceRequestId} hint="معرّف الطلب من صفحة الحجز" />
        <Input label="ملاحظة" value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} error={m.fieldErrors.note} />
      </div>
    </Modal>
  );
}

// ───────────── الباقات ─────────────

export function CarePlans() {
  useDocumentTitle('باقات FARJAR CARE');
  const q = useAdminQuery(() => api.get<Plan[]>('/admin/care/plans'), []);
  const [edit, setEdit] = useState<Plan | 'new' | null>(null);
  return (
    <AdminPage title="باقات FARJAR CARE" description="تعديل الباقة لا يغير العقود القائمة — الشروط تُحفظ في كل عقد كما وقت التعاقد" actions={<Button size="sm" onClick={() => setEdit('new')}><Icon name="plus" className="h-4 w-4" /> باقة</Button>}>
      <CareNav />
      {!q.data ? <SkeletonRows rows={3} /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {!q.data.length && <p className="rounded-xl bg-subtle p-6 text-center text-muted md:col-span-3">أنشئ أول باقة صيانة دورية.</p>}
          {q.data.map((p) => (
            <div key={p.id} className={cx('rounded-xl border border-line bg-surface p-4', !p.active && 'opacity-60')}>
              <div className="flex items-start justify-between gap-2"><b>{p.name}</b><Button size="sm" variant="ghost" onClick={() => setEdit(p)}>تعديل</Button></div>
              <p className="text-2xl font-bold tabular-nums">{formatJOD(p.price)} <span className="text-sm font-normal text-muted">/ {p.durationMonths} شهر</span></p>
              <p className="text-sm text-muted">{p.visitsPerYear} زيارات سنويًا · أولوية {PRIORITY[p.priority]} · {p._count?.contracts ?? 0} عقد{!p.showOnHome && ' · مخفية من الموقع'}</p>
              <p className="mt-2 text-sm">✓ {p.included.join(' · ') || '—'}</p>
              <p className="text-sm text-danger">✗ {p.excluded.join(' · ') || '—'}</p>
            </div>
          ))}
        </div>
      )}
      {edit && <PlanModal p={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} onDone={q.reload} />}
    </AdminPage>
  );
}

function PlanModal({ p, onClose, onDone }: { p?: Plan; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  const [v, setV] = useState({ name: p?.name ?? '', description: p?.description ?? '', visitsPerYear: String(p?.visitsPerYear ?? 2), included: p?.included.join('\n') ?? '', excluded: p?.excluded.join('\n') ?? '', limits: p?.limits ?? '', price: String(p?.price ?? ''), durationMonths: String(p?.durationMonths ?? 12), renewalTerms: p?.renewalTerms ?? '', cancellationTerms: p?.cancellationTerms ?? '', priority: p?.priority ?? 'STANDARD', eligibleTypes: p?.eligibleTypes.join('، ') ?? '', showOnHome: p?.showOnHome ?? true, active: p?.active ?? true, sortOrder: String(p?.sortOrder ?? 0) });
  const save = async () => {
    const body = { ...v, visitsPerYear: Number(v.visitsPerYear), price: Number(v.price), durationMonths: Number(v.durationMonths), sortOrder: Number(v.sortOrder) || 0, included: lines(v.included), excluded: lines(v.excluded), eligibleTypes: v.eligibleTypes.split(/[،,]/).map((x) => x.trim()).filter(Boolean) };
    if (await m.run('p', () => (p ? api.patch(`/admin/care/plans/${p.id}`, body) : api.post('/admin/care/plans', body)), 'حُفظت الباقة')) { onDone(); onClose(); }
  };
  return (
    <Modal open size="lg" onClose={onClose} title={p ? 'تعديل الباقة' : 'باقة جديدة'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={save}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input label="اسم الباقة" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
        <Input label="القيمة (د.أ)" type="number" min={0} value={v.price} onChange={(e) => setV({ ...v, price: e.target.value })} error={m.fieldErrors.price} />
        <Input label="المدة (أشهر)" type="number" min={1} value={v.durationMonths} onChange={(e) => setV({ ...v, durationMonths: e.target.value })} />
        <Input label="عدد الزيارات سنويًا" type="number" min={1} value={v.visitsPerYear} onChange={(e) => setV({ ...v, visitsPerYear: e.target.value })} error={m.fieldErrors.visitsPerYear} />
        <Select label="مستوى الأولوية" value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>{Object.entries(PRIORITY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Input label="العقارات المؤهلة" value={v.eligibleTypes} onChange={(e) => setV({ ...v, eligibleTypes: e.target.value })} placeholder="شقة، فيلا" optional />
        <Textarea label="الوصف" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} wrapperClassName="sm:col-span-3" />
        <Textarea label="الخدمات المشمولة (سطر لكل بند)" rows={4} value={v.included} onChange={(e) => setV({ ...v, included: e.target.value })} />
        <Textarea label="غير المشمولة (سطر لكل بند)" rows={4} value={v.excluded} onChange={(e) => setV({ ...v, excluded: e.target.value })} error={m.fieldErrors.excluded} />
        <Textarea label="حدود الاستفادة" rows={4} value={v.limits} onChange={(e) => setV({ ...v, limits: e.target.value })} />
        <Textarea label="شروط التجديد" rows={2} value={v.renewalTerms} onChange={(e) => setV({ ...v, renewalTerms: e.target.value })} />
        <Textarea label="شروط الإلغاء" rows={2} value={v.cancellationTerms} onChange={(e) => setV({ ...v, cancellationTerms: e.target.value })} />
        <div className="space-y-1 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={v.showOnHome} onChange={(e) => setV({ ...v, showOnHome: e.target.checked })} /> تظهر في الموقع</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> نشطة</label>
          <Input label="الترتيب" type="number" min={0} value={v.sortOrder} onChange={(e) => setV({ ...v, sortOrder: e.target.value })} />
        </div>
      </div>
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}
