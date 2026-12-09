import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAdminQuery, useFilters, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Button, Checkbox, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

type Status = 'PLANNED' | 'AWAITING_PAYMENT' | 'READY' | 'IN_PROGRESS' | 'QUALITY_CHECK' | 'AWAITING_HANDOVER' | 'CLOSED' | 'ON_HOLD' | 'CANCELLED';
type Row = {
  id: string;
  code: string;
  title: string;
  status: Status;
  statusLabel: string;
  progress: number;
  dueDate: string | null;
  contractValue?: number;
  overdueTasks: number;
  doneTasks: number;
  _count: { tasks: number };
};
const tone = (s: Status) => (s === 'CLOSED' ? 'success' : s === 'CANCELLED' ? 'danger' : s === 'ON_HOLD' ? 'neutral' : s === 'AWAITING_HANDOVER' || s === 'QUALITY_CHECK' ? 'sand' : 'brand');

/** المشاريع وأوامر العمل */
export default function Projects() {
  useDocumentTitle('المشاريع وأوامر العمل');
  const f = useFilters(['status', 'q'] as const);
  const q = useAdminQuery(() => api.get<Row[]>('/admin/projects', { status: f.values.status || undefined, q: f.values.q || undefined }), [f.values.status, f.values.q], { keep: true });
  return (
    <AdminPage title="المشاريع وأوامر العمل" description="تُنشأ من عروض الأسعار المقبولة — التنفيذ، الفريق، المواد، الجودة، الاستلام والضمان">
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="رقم أو عنوان المشروع" value={f.values.q} onChange={(e) => f.set({ q: e.target.value })} />
        <select className="input max-w-[14rem]" value={f.values.status} onChange={(e) => f.set({ status: e.target.value })} aria-label="الحالة">
          <option value="">كل الحالات</option>
          {['PLANNED', 'AWAITING_PAYMENT', 'READY', 'IN_PROGRESS', 'QUALITY_CHECK', 'AWAITING_HANDOVER', 'ON_HOLD', 'CLOSED', 'CANCELLED'].map((s) => <option key={s} value={s}>{STATUS_AR[s as Status]}</option>)}
        </select>
      </div>
      {q.error ? (
        <ErrorState message={q.error.message} onRetry={q.retry} />
      ) : !q.data ? (
        <SkeletonRows rows={5} />
      ) : q.data.length === 0 ? (
        <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا توجد مشاريع — أنشئ أمر عمل من عرض سعر مقبول في صفحة الطلب.</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {q.data.map((p) => (
            <li key={p.id}>
              <Link to={`/admin/projects/${p.id}`} className="block rounded-2xl border border-line bg-surface p-4 hover:shadow-lift">
                <div className="flex items-start justify-between gap-2">
                  <span>
                    <b>{p.title}</b>
                    <span className="ltr block text-xs text-muted">{p.code}</span>
                  </span>
                  <Tag tone={tone(p.status)}>{p.statusLabel}</Tag>
                </div>
                <div className="mt-3 h-1.5 rounded-full bg-subtle"><div className="h-full rounded-full bg-primary" style={{ width: `${p.progress}%` }} /></div>
                <p className="mt-2 flex flex-wrap gap-3 text-sm text-muted">
                  <span>الإنجاز {p.progress}%</span>
                  <span>المهام {p.doneTasks}/{p._count.tasks}</span>
                  {p.overdueTasks > 0 && <span className="text-danger">متأخرة {p.overdueTasks}</span>}
                  {p.dueDate && <span>التسليم {formatDate(p.dueDate)}</span>}
                  {p.contractValue != null && <span>{formatJOD(p.contractValue)}</span>}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}

const STATUS_AR: Record<Status, string> = {
  PLANNED: 'أمر عمل جديد', AWAITING_PAYMENT: 'بانتظار الدفعة', READY: 'جاهز للتنفيذ', IN_PROGRESS: 'قيد التنفيذ', QUALITY_CHECK: 'فحص الجودة',
  AWAITING_HANDOVER: 'بانتظار استلام العميل', CLOSED: 'مغلق', ON_HOLD: 'متوقف مؤقتًا', CANCELLED: 'ملغى',
};

type Task = { id: string; title: string; description: string; assigneeId: string | null; dueDate: string | null; priority: number; status: 'TODO' | 'IN_PROGRESS' | 'BLOCKED' | 'DONE'; result: string; supervisorNote: string };
type Detail = {
  id: string;
  code: string;
  title: string;
  status: Status;
  statusLabel: string;
  progress: number;
  contractValue?: number;
  estimatedCost?: number;
  managerId: string | null;
  teamIds: string[];
  startDate: string | null;
  dueDate: string | null;
  description: string;
  supervisorNotes: string;
  createException: string | null;
  closeException: string | null;
  customer: { id: string; name: string; phone: string } | null;
  property: { id: string; code: string; title: string; area: string } | null;
  quote: { id: string; number: number; title: string; total?: number; items: { description: string; qty: number; unitPrice: number }[] } | null;
  users: { id: string; name: string; jobRole: string | null }[];
  tasks: Task[];
  photos: { id: string; stage: string; url: string; caption: string }[];
  checks: { id: string; passed: boolean; items: { label: string; ok: boolean; note: string }[]; note: string; createdAt: string }[];
  handover: { accepted: boolean; method: string; signedName: string; createdAt: string } | null;
  warranties: { id: string; workType: string; startDate: string; endDate: string; terms: string; status: string }[];
  reworks: { id: string; description: string; cost?: number; createdAt: string }[];
  movements: { id: string; type: string; qty: number; unitCost?: number; createdAt: string; material: { name: string; unit: string } }[];
  costs: { contractValue: number; materials: number; rework: number; expenses: number; labor: number; actualCost: number; margin: number; marginPercent: number | null; invoiced: number; collected: number; outstanding: number } | null;
  qcTemplate: { key: string; label: string }[];
};

const TASK_AR = { TODO: 'لم تبدأ', IN_PROGRESS: 'قيد التنفيذ', BLOCKED: 'متوقفة', DONE: 'منجزة' } as const;
const STAGE_AR: Record<string, string> = { BEFORE: 'قبل', DURING: 'أثناء', AFTER: 'بعد' };

export function ProjectDetail() {
  const { id = '' } = useParams();
  const { admin } = useAdmin();
  const manage = hasPerm(admin, 'projects.manage');
  const q = useAdminQuery(() => api.get<Detail>(`/admin/projects/${id}`), [id]);
  const m = useMutation();
  const [taskModal, setTaskModal] = useState(false);
  const [qc, setQc] = useState(false);
  const [warranty, setWarranty] = useState(false);
  const [closing, setClosing] = useState(false);
  const [edit, setEdit] = useState(false);
  useDocumentTitle(q.data ? `${q.data.code} — ${q.data.title}` : 'المشروع');
  if (q.error) return <AdminPage title="المشروع"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const p = q.data;
  if (!p) return <AdminPage title="المشروع"><DetailSkeleton /></AdminPage>;
  const name = (uid: string | null) => p.users.find((u) => u.id === uid)?.name ?? '—';
  const open = p.status !== 'CLOSED' && p.status !== 'CANCELLED';
  const upload = async (stage: string, files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append('photos', f));
    fd.append('stage', stage);
    if (await m.run('ph', () => api.post(`/admin/projects/${p.id}/photos`, fd), 'تم رفع الصور')) q.reload();
  };

  return (
    <AdminPage
      title={p.title}
      back={{ to: '/admin/projects', label: 'المشاريع' }}
      meta={
        <>
          <Tag tone="dark"><span className="ltr">{p.code}</span></Tag>
          <Tag tone={tone(p.status)}>{p.statusLabel}</Tag>
          {p.customer && <Link className="text-sm text-muted hover:underline" to={`/admin/customers/${p.customer.id}`}>{p.customer.name}</Link>}
          {p.property && <Link className="text-sm text-muted hover:underline" to={`/admin/properties/${p.property.id}`}>{p.property.code}</Link>}
        </>
      }
      actions={
        manage && open && (
          <>
            <Button size="sm" variant="outline" onClick={() => setEdit(true)}>تعديل / الحالة</Button>
            <Button size="sm" variant="outline" onClick={() => setQc(true)}>فحص الجودة</Button>
            <Button size="sm" onClick={() => setClosing(true)}>إغلاق المشروع</Button>
          </>
        )
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="التقدم">
            <div className="h-2 rounded-full bg-subtle"><div className="h-full rounded-full bg-primary" style={{ width: `${p.progress}%` }} /></div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
              <div><dt className="text-muted">مدير المشروع</dt><dd>{name(p.managerId)}</dd></div>
              <div><dt className="text-muted">الفريق</dt><dd>{p.teamIds.map(name).join('، ') || '—'}</dd></div>
              <div><dt className="text-muted">التسليم المتوقع</dt><dd>{p.dueDate ? formatDate(p.dueDate) : '—'}</dd></div>
            </dl>
            {p.createException && <p className="mt-2 rounded bg-warn/10 p-2 text-xs">استثناء الإنشاء: {p.createException}</p>}
          </Panel>

          <Panel title={`المهام (${p.tasks.length})`} actions={manage && open && <Button size="sm" variant="outline" onClick={() => setTaskModal(true)}><Icon name="plus" className="h-4 w-4" /> مهمة</Button>} bodyClassName="p-0">
            {p.tasks.length === 0 ? (
              <p className="p-4 text-sm text-muted">لا توجد مهام.</p>
            ) : (
              <ul className="divide-y divide-line">
                {p.tasks.map((t) => {
                  const mine = t.assigneeId === admin?.id;
                  const late = t.status !== 'DONE' && t.dueDate && new Date(t.dueDate) < new Date();
                  return (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                      <span className="min-w-0">
                        <b className={cx(t.status === 'DONE' && 'text-muted line-through')}>{t.title}</b>
                        <span className="block text-xs text-muted">
                          {name(t.assigneeId)}{t.dueDate && ` · ${formatDate(t.dueDate)}`} · أولوية {t.priority}{late && <span className="text-danger"> · متأخرة</span>}
                          {t.result && ` · النتيجة: ${t.result}`}
                        </span>
                      </span>
                      {(manage || mine) && open ? (
                        <select
                          className="input w-36"
                          value={t.status}
                          aria-label="حالة المهمة"
                          onChange={async (e) => {
                            if (await m.run(`t-${t.id}`, () => api.patch(`/admin/projects/${p.id}/tasks/${t.id}`, { status: e.target.value }))) q.reload();
                          }}
                        >
                          {Object.entries(TASK_AR).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                        </select>
                      ) : (
                        <Tag>{TASK_AR[t.status]}</Tag>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel title="صور التنفيذ">
            {(['BEFORE', 'DURING', 'AFTER'] as const).map((st) => (
              <div key={st} className="mb-3">
                <p className="mb-1 text-sm font-semibold">{STAGE_AR[st]}</p>
                <div className="flex flex-wrap gap-2">
                  {p.photos.filter((x) => x.stage === st).map((x) => <a key={x.id} href={x.url} target="_blank" rel="noreferrer"><img src={x.url} alt="" className="h-20 w-24 rounded-lg object-cover" /></a>)}
                  {open && (
                    <label className="grid h-20 w-24 cursor-pointer place-items-center rounded-lg border border-dashed border-line text-xs text-muted hover:bg-subtle">
                      + صورة
                      <input type="file" accept="image/*" capture="environment" multiple className="sr-only" onChange={(e) => upload(st, e.target.files)} />
                    </label>
                  )}
                </div>
              </div>
            ))}
          </Panel>

          {p.movements.length > 0 && (
            <Panel title="المواد المصروفة" bodyClassName="p-0">
              <ul className="divide-y divide-line text-sm">
                {p.movements.map((mv) => (
                  <li key={mv.id} className="flex justify-between px-4 py-2">
                    <span>{mv.material.name} — {mv.type === 'RETURN' ? 'إرجاع' : 'صرف'}</span>
                    <span className="tabular-nums">{Math.abs(mv.qty)} {mv.material.unit}{mv.unitCost != null && ` × ${formatJOD(mv.unitCost)}`}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <div className="space-y-4">
          {p.costs && (
            <Panel title="التكلفة والربحية">
              <dl className="space-y-1 text-sm">
                {[
                  ['قيمة العقد', p.costs.contractValue],
                  ['المواد', p.costs.materials],
                  ['المصروفات المباشرة', p.costs.expenses],
                  ['الأجور', p.costs.labor],
                  ['إعادة العمل', p.costs.rework],
                  ['التكلفة الفعلية', p.costs.actualCost],
                ].map(([k, v]) => (
                  <div key={k as string} className="flex justify-between"><dt className="text-muted">{k}</dt><dd className="tabular-nums">{formatJOD(v as number)}</dd></div>
                ))}
                <div className={cx('flex justify-between border-t border-line pt-1 font-bold', p.costs.margin < 0 && 'text-danger')}>
                  <dt>هامش الربح</dt>
                  <dd className="tabular-nums">{formatJOD(p.costs.margin)}{p.costs.marginPercent != null && ` (${p.costs.marginPercent}%)`}</dd>
                </div>
                <div className="flex justify-between"><dt className="text-muted">المفوتر / المحصل</dt><dd className="tabular-nums">{formatJOD(p.costs.invoiced)} / {formatJOD(p.costs.collected)}</dd></div>
                <div className="flex justify-between"><dt className="text-muted">المستحق</dt><dd className={cx('tabular-nums', p.costs.outstanding > 0 && 'text-danger')}>{formatJOD(p.costs.outstanding)}</dd></div>
              </dl>
              <div className="mt-3 flex flex-wrap gap-2 text-sm">
                <Link className="text-primary hover:underline" to={`/admin/accounting/invoices?projectId=${p.id}`}>الفواتير / إصدار فاتورة</Link>
              </div>
            </Panel>
          )}
          {p.quote && (
            <Panel title={`عرض السعر #${p.quote.number}`}>
              <ul className="space-y-1 text-sm">{p.quote.items.map((i, k) => <li key={k}>{i.description} × {i.qty}</li>)}</ul>
            </Panel>
          )}
          <Panel title="الجودة والاستلام">
            {p.checks.length === 0 ? <p className="text-sm text-muted">لم يُجرَ فحص جودة بعد.</p> : (
              <ul className="space-y-2 text-sm">
                {p.checks.map((c) => (
                  <li key={c.id}>
                    <Tag tone={c.passed ? 'success' : 'danger'}>{c.passed ? 'ناجح' : 'غير مكتمل'}</Tag> <span className="text-muted">{formatDate(c.createdAt, true)}</span>
                    {!c.passed && <span className="block text-xs">{c.items.filter((x) => !x.ok).map((x) => `${x.label}${x.note ? ` (${x.note})` : ''}`).join('، ')}</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-sm">{p.handover ? `استلم العميل (${p.handover.method === 'online' ? 'من حسابه' : 'في الموقع'}): ${p.handover.signedName} · ${formatDate(p.handover.createdAt)}` : 'لم يُسجَّل استلام العميل.'}</p>
            {manage && open && !p.handover && p.status === 'AWAITING_HANDOVER' && <OnsiteHandover id={p.id} onDone={q.reload} />}
            {p.closeException && <p className="mt-2 rounded bg-warn/10 p-2 text-xs">استثناء الإغلاق: {p.closeException}</p>}
          </Panel>
          <Panel title="الضمانات" actions={manage && <Button size="sm" variant="outline" onClick={() => setWarranty(true)}>+ ضمان</Button>}>
            {p.warranties.length === 0 ? <p className="text-sm text-muted">لا توجد ضمانات.</p> : (
              <ul className="space-y-2 text-sm">{p.warranties.map((w) => <li key={w.id}><b>{w.workType}</b><span className="block text-xs text-muted">{formatDate(w.startDate)} ← {formatDate(w.endDate)} · {w.terms}</span></li>)}</ul>
            )}
          </Panel>
          {manage && <ReworkPanel id={p.id} rows={p.reworks} onDone={q.reload} />}
        </div>
      </div>

      {taskModal && <TaskModal projectId={p.id} users={p.users} onClose={() => setTaskModal(false)} onDone={q.reload} />}
      {qc && <QcModal p={p} onClose={() => setQc(false)} onDone={q.reload} />}
      {warranty && <WarrantyModal id={p.id} onClose={() => setWarranty(false)} onDone={q.reload} />}
      {closing && <CloseModal id={p.id} onClose={() => setClosing(false)} onDone={q.reload} />}
      {edit && <EditModal p={p} onClose={() => setEdit(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

function TaskModal({ projectId, users, onClose, onDone }: { projectId: string; users: Detail['users']; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ title: '', description: '', assigneeId: '', dueDate: '', priority: '3' });
  return (
    <Modal open onClose={onClose} title="مهمة جديدة" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('t', () => api.post(`/admin/projects/${projectId}/tasks`, { ...v, assigneeId: v.assigneeId || null, dueDate: v.dueDate || null, priority: Number(v.priority) }), 'أُضيفت المهمة')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3">
        <Input label="عنوان المهمة" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} error={m.fieldErrors.title} />
        <Textarea label="الوصف" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} optional />
        <Select label="الموظف المسؤول" value={v.assigneeId} onChange={(e) => setV({ ...v, assigneeId: e.target.value })}>
          <option value="">— بدون —</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </Select>
        <div className="grid grid-cols-2 gap-3">
          <Input label="تاريخ الاستحقاق" type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
          <Select label="الأولوية" value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>{[1, 2, 3, 4, 5].map((x) => <option key={x}>{x}</option>)}</Select>
        </div>
      </div>
    </Modal>
  );
}

function QcModal({ p, onClose, onDone }: { p: Detail; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [items, setItems] = useState(p.qcTemplate.map((x) => ({ ...x, ok: false, note: '' })));
  const [note, setNote] = useState('');
  return (
    <Modal open onClose={onClose} title="قائمة فحص الجودة قبل التسليم" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('qc', () => api.post(`/admin/projects/${p.id}/quality-check`, { items, note }), 'سُجل فحص الجودة')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <ul className="space-y-2">
        {items.map((x, i) => (
          <li key={x.key} className="space-y-1">
            <Checkbox label={x.label} checked={x.ok} onChange={(c) => setItems(items.map((y, k) => (k === i ? { ...y, ok: c } : y)))} />
            {!x.ok && <input className="input" placeholder="الملاحظة" value={x.note} onChange={(e) => setItems(items.map((y, k) => (k === i ? { ...y, note: e.target.value } : y)))} />}
          </li>
        ))}
      </ul>
      <Textarea label="ملاحظات المشرف" rows={2} value={note} onChange={(e) => setNote(e.target.value)} wrapperClassName="mt-3" optional />
    </Modal>
  );
}

function OnsiteHandover({ id, onDone }: { id: string; onDone: () => void }) {
  const m = useMutation();
  const [name, setName] = useState('');
  return (
    <div className="mt-2 space-y-2">
      <Input label="اسم المستلم في الموقع" value={name} onChange={(e) => setName(e.target.value)} error={m.fieldErrors.signedName} />
      <Button size="sm" variant="outline" loading={m.busy} onClick={async () => { if (await m.run('h', () => api.post(`/admin/projects/${id}/handover`, { signedName: name }), 'سُجل محضر الاستلام')) onDone(); }}>تسجيل محضر الاستلام</Button>
    </div>
  );
}

function WarrantyModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ workType: '', startDate: new Date().toISOString().slice(0, 10), months: '12', terms: '', exclusions: '' });
  return (
    <Modal open onClose={onClose} title="إصدار ضمان" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('w', () => api.post(`/admin/projects/${id}/warranties`, { ...v, months: Number(v.months) }), 'صدر الضمان')) { onDone(); onClose(); } }}>إصدار</Button></>}>
      <div className="grid gap-3">
        {m.error && <p className="text-sm text-danger">{m.error}</p>}
        <Input label="نوع العمل المضمون" value={v.workType} onChange={(e) => setV({ ...v, workType: e.target.value })} />
        <div className="grid grid-cols-2 gap-3">
          <Input label="يبدأ في" type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} />
          <Input label="المدة (شهر)" type="number" min={1} value={v.months} onChange={(e) => setV({ ...v, months: e.target.value })} />
        </div>
        <Textarea label="الشروط" rows={2} value={v.terms} onChange={(e) => setV({ ...v, terms: e.target.value })} error={m.fieldErrors.terms} />
        <Textarea label="الاستثناءات" rows={2} value={v.exclusions} onChange={(e) => setV({ ...v, exclusions: e.target.value })} optional />
      </div>
    </Modal>
  );
}

function CloseModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [exception, setException] = useState('');
  return (
    <Modal open onClose={onClose} size="sm" title="إغلاق المشروع" footer={<><Button variant="outline" onClick={onClose}>تراجع</Button><Button loading={m.busy} onClick={async () => { if (await m.run('c', () => api.post(`/admin/projects/${id}/close`, { exception: exception || undefined }), 'أُغلق المشروع')) { onDone(); onClose(); } }}>إغلاق</Button></>}>
      <p className="mb-2 text-sm text-muted">الإغلاق يتطلب فحص جودة ناجحًا واستلام العميل وإنجاز المهام. عند غياب شرط اكتب الاستثناء الموثق.</p>
      {m.error && <p className="mb-2 text-sm text-danger">{m.error}</p>}
      <Textarea label="الاستثناء (عند الحاجة)" rows={2} value={exception} onChange={(e) => setException(e.target.value)} optional />
    </Modal>
  );
}

function EditModal({ p, onClose, onDone }: { p: Detail; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ status: p.status, progress: String(p.progress), managerId: p.managerId ?? '', teamIds: p.teamIds, dueDate: p.dueDate?.slice(0, 10) ?? '', estimatedCost: String(p.estimatedCost ?? 0), supervisorNotes: p.supervisorNotes, reason: '' });
  return (
    <Modal open size="lg" onClose={onClose} title="تعديل المشروع" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('e', () => api.patch(`/admin/projects/${p.id}`, { ...v, progress: Number(v.progress), managerId: v.managerId || null, dueDate: v.dueDate || null, estimatedCost: Number(v.estimatedCost) || 0 }), 'تم الحفظ')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="الحالة" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as Status })}>
          {(['PLANNED', 'AWAITING_PAYMENT', 'READY', 'IN_PROGRESS', 'QUALITY_CHECK', 'AWAITING_HANDOVER', 'ON_HOLD', 'CANCELLED'] as Status[]).map((s) => <option key={s} value={s}>{STATUS_AR[s]}</option>)}
        </Select>
        <Input label="نسبة الإنجاز %" type="number" min={0} max={100} value={v.progress} onChange={(e) => setV({ ...v, progress: e.target.value })} />
        <Select label="مدير المشروع" value={v.managerId} onChange={(e) => setV({ ...v, managerId: e.target.value })}>
          <option value="">— بدون —</option>
          {p.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </Select>
        <Input label="التسليم المتوقع" type="date" value={v.dueDate} onChange={(e) => setV({ ...v, dueDate: e.target.value })} />
        <Input label="التكلفة التقديرية (د.أ)" type="number" min={0} value={v.estimatedCost} onChange={(e) => setV({ ...v, estimatedCost: e.target.value })} />
        <div className="sm:col-span-2">
          <p className="label">الفريق</p>
          <div className="flex flex-wrap gap-2">
            {p.users.map((u) => (
              <label key={u.id} className={cx('cursor-pointer rounded-lg border px-3 py-1.5 text-sm', v.teamIds.includes(u.id) ? 'border-primary bg-primary/10' : 'border-line')}>
                <input type="checkbox" className="sr-only" checked={v.teamIds.includes(u.id)} onChange={() => setV({ ...v, teamIds: v.teamIds.includes(u.id) ? v.teamIds.filter((x) => x !== u.id) : [...v.teamIds, u.id] })} />
                {u.name}
              </label>
            ))}
          </div>
        </div>
        <Textarea label="ملاحظات المشرف" rows={2} value={v.supervisorNotes} onChange={(e) => setV({ ...v, supervisorNotes: e.target.value })} wrapperClassName="sm:col-span-2" />
        <Input label="سبب التعديل (إلزامي عند الإلغاء)" value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} error={m.fieldErrors.reason} wrapperClassName="sm:col-span-2" />
      </div>
    </Modal>
  );
}

function ReworkPanel({ id, rows, onDone }: { id: string; rows: Detail['reworks']; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ description: '', cost: '' });
  return (
    <Panel title="إعادة العمل">
      {rows.length > 0 && <ul className="mb-2 space-y-1 text-sm">{rows.map((r) => <li key={r.id}>{r.description}{r.cost != null && ` — ${formatJOD(r.cost)}`}</li>)}</ul>}
      <div className="flex gap-2">
        <input className="input flex-1" placeholder="الوصف" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        <input className="input w-24" type="number" min={0} placeholder="التكلفة" value={v.cost} onChange={(e) => setV({ ...v, cost: e.target.value })} />
        <Button size="sm" variant="outline" loading={m.busy} onClick={async () => { if (await m.run('r', () => api.post(`/admin/projects/${id}/reworks`, { description: v.description, cost: Number(v.cost) || 0 }), 'سُجلت')) { setV({ description: '', cost: '' }); onDone(); } }}>+</Button>
      </div>
    </Panel>
  );
}

/** زر إنشاء أمر عمل من عرض سعر (يستخدم في صفحة الطلب) */
export function CreateProjectButton({ quoteId, accepted }: { quoteId: string; accepted: boolean }) {
  const m = useMutation();
  const navigate = useNavigate();
  const [exception, setException] = useState('');
  const [ask, setAsk] = useState(false);
  const create = async () => {
    const r = await m.run('p', () => api.post<{ id: string }>('/admin/projects', { quoteId, createException: exception || undefined }), 'أُنشئ أمر العمل');
    if (r) navigate(`/admin/projects/${r.id}`);
  };
  return (
    <>
      <Button size="sm" variant="ghost" loading={m.busy} onClick={() => (accepted ? create() : setAsk(true))}>أمر عمل</Button>
      {ask && (
        <Modal open onClose={() => setAsk(false)} size="sm" title="أمر عمل دون موافقة العميل" footer={<><Button variant="outline" onClick={() => setAsk(false)}>تراجع</Button><Button loading={m.busy} onClick={create}>إنشاء باستثناء</Button></>}>
          <p className="mb-2 text-sm text-muted">لم يوافق العميل على العرض بعد. الإنشاء يحتاج استثناءً إداريًا موثقًا.</p>
          <Textarea label="الاستثناء وسببه" rows={2} value={exception} onChange={(e) => setException(e.target.value)} error={m.fieldErrors.createException} />
        </Modal>
      )}
    </>
  );
}
