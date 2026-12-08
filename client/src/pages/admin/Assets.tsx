import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAdminQuery, useFilters, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Button, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

const EQ_STATUS: Record<string, string> = { AVAILABLE: 'متاح', IN_USE: 'في عهدة', MAINTENANCE: 'صيانة', RETIRED: 'خارج الخدمة', LOST: 'مفقود' };
type Eq = {
  id: string;
  code: string;
  name: string;
  type: string;
  serial: string;
  status: string;
  location: string;
  purchasePrice: number;
  calibrationDue: string | null;
  calibrationSoon: boolean;
  inspections: number;
  holder: { userId: string; name: string; since: string; confirmed: boolean } | null;
};
type UserLite = { id: string; name: string };

/** المعدات والأدوات: ملف لكل جهاز، العهدة الحالية، المعايرة، الاستخدام في الفحوصات */
export default function Equipment() {
  useDocumentTitle('المعدات والعهد');
  const f = useFilters(['q'] as const);
  const q = useAdminQuery(() => api.get<Eq[]>('/admin/equipment', { q: f.values.q || undefined }), [f.values.q], { keep: true });
  const [add, setAdd] = useState(false);
  return (
    <AdminPage title="المعدات والعهد" description="لا يُسلَّم جهاز لموظف آخر قبل تسجيل استلامه — وكل حركة موثقة" actions={<Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> جهاز</Button>}>
      <input className="input mb-4 max-w-sm" placeholder="اسم، رمز، رقم تسلسلي" value={f.values.q} onChange={(e) => f.set({ q: e.target.value })} />
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {q.data.length === 0 && <li className="p-6 text-center text-muted">لا توجد معدات.</li>}
          {q.data.map((e) => (
            <li key={e.id}>
              <Link to={`/admin/equipment/${e.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                <span>
                  <b>{e.name}</b> <span className="ltr text-xs text-muted">{e.code}</span>
                  <span className="block text-sm text-muted">{e.type}{e.holder && ` · عهدة: ${e.holder.name}${e.holder.confirmed ? '' : ' (لم يؤكد)'}`} · {e.inspections} فحص</span>
                </span>
                <span className="flex items-center gap-2">
                  {e.calibrationSoon && <Tag tone="danger">معايرة قريبة</Tag>}
                  <Tag tone={e.status === 'AVAILABLE' ? 'success' : e.status === 'IN_USE' ? 'brand' : 'neutral'}>{EQ_STATUS[e.status]}</Tag>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {add && <EqModal onClose={() => setAdd(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

function EqModal({ eq, onClose, onDone }: { eq?: Eq & { manufacturer?: string; notes?: string }; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ name: eq?.name ?? '', type: eq?.type ?? '', manufacturer: eq?.manufacturer ?? '', serial: eq?.serial ?? '', purchasePrice: String(eq?.purchasePrice ?? ''), location: eq?.location ?? '', calibrationDue: eq?.calibrationDue?.slice(0, 10) ?? '', notes: eq?.notes ?? '' });
  const save = async () => {
    const body = { ...v, purchasePrice: Number(v.purchasePrice) || 0, calibrationDue: v.calibrationDue || null };
    if (await m.run('s', () => (eq ? api.patch(`/admin/equipment/${eq.id}`, body) : api.post('/admin/equipment', body)), 'تم الحفظ')) { onDone(); onClose(); }
  };
  return (
    <Modal open onClose={onClose} title={eq ? 'تعديل الجهاز' : 'جهاز جديد'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={save}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="اسم الجهاز" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
        <Input label="النوع" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })} placeholder="كاميرا حرارية" />
        <Input label="الشركة المصنعة" value={v.manufacturer} onChange={(e) => setV({ ...v, manufacturer: e.target.value })} optional />
        <Input label="الرقم التسلسلي" dir="ltr" value={v.serial} onChange={(e) => setV({ ...v, serial: e.target.value })} optional />
        <Input label="سعر الشراء (د.أ)" type="number" min={0} value={v.purchasePrice} onChange={(e) => setV({ ...v, purchasePrice: e.target.value })} optional />
        <Input label="الموقع" value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} optional />
        <Input label="موعد المعايرة / الفحص الدوري" type="date" value={v.calibrationDue} onChange={(e) => setV({ ...v, calibrationDue: e.target.value })} optional />
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} wrapperClassName="sm:col-span-2" optional />
      </div>
    </Modal>
  );
}

type EqDetail = Eq & {
  manufacturer: string;
  notes: string;
  maintenanceCost: number;
  custodies: { id: string; userId: string; issuedAt: string; issuedCondition: string; accessories: string; confirmedAt: string | null; returnedAt: string | null; returnCondition: string | null }[];
  logs: { id: string; kind: string; description: string; cost: number; date: string }[];
  users: Record<string, string>;
  reports: { id: string; number: string; createdAt: string }[];
  staff: UserLite[];
};

export function EquipmentDetail() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<EqDetail>(`/admin/equipment/${id}`), [id]);
  const m = useMutation();
  const [edit, setEdit] = useState(false);
  const [issue, setIssue] = useState({ userId: '', condition: '', accessories: '' });
  const [ret, setRet] = useState({ condition: '', status: 'AVAILABLE' });
  const [log, setLog] = useState({ kind: 'MAINTENANCE', description: '', cost: '', nextCalibration: '' });
  useDocumentTitle(q.data ? `${q.data.code} — ${q.data.name}` : 'جهاز');
  if (q.error) return <AdminPage title="جهاز"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const e = q.data;
  if (!e) return <AdminPage title="جهاز"><DetailSkeleton /></AdminPage>;
  const open = e.custodies.find((c) => !c.returnedAt);
  const KIND: Record<string, string> = { MAINTENANCE: 'صيانة', FAULT: 'عطل', CALIBRATION: 'معايرة' };
  return (
    <AdminPage title={e.name} back={{ to: '/admin/equipment', label: 'المعدات' }} meta={<><Tag tone="dark"><span className="ltr">{e.code}</span></Tag><Tag>{EQ_STATUS[e.status]}</Tag></>} actions={<Button size="sm" variant="outline" onClick={() => setEdit(true)}>تعديل</Button>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="سجل العهدة" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {e.custodies.length === 0 && <li className="p-4 text-muted">لم يُسلَّم بعد.</li>}
              {e.custodies.map((c) => (
                <li key={c.id} className="px-4 py-3">
                  <b>{e.users[c.userId] ?? '—'}</b> — من {formatDate(c.issuedAt, true)} {c.returnedAt ? `إلى ${formatDate(c.returnedAt, true)}` : '(حالية)'}
                  <span className="block text-xs text-muted">عند التسليم: {c.issuedCondition}{c.accessories && ` · ملحقات: ${c.accessories}`}{c.returnCondition && ` · عند الإرجاع: ${c.returnCondition}`} · {c.confirmedAt ? 'أكّد الموظف الاستلام' : 'لم يؤكد الموظف بعد'}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title={`الصيانة والأعطال والمعايرة — ${formatJOD(e.maintenanceCost)}`} bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {e.logs.map((l) => <li key={l.id} className="flex justify-between px-4 py-2"><span><Tag>{KIND[l.kind]}</Tag> {l.description}</span><span className="text-muted">{formatDate(l.date)} · {formatJOD(l.cost)}</span></li>)}
            </ul>
            <div className="grid gap-2 border-t border-line p-4 sm:grid-cols-4">
              <select className="input" value={log.kind} onChange={(x) => setLog({ ...log, kind: x.target.value })} aria-label="النوع">{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <input className="input sm:col-span-2" placeholder="الوصف" value={log.description} onChange={(x) => setLog({ ...log, description: x.target.value })} />
              <input className="input" type="number" min={0} placeholder="التكلفة" value={log.cost} onChange={(x) => setLog({ ...log, cost: x.target.value })} />
              {log.kind === 'CALIBRATION' && <Input label="المعايرة القادمة" type="date" value={log.nextCalibration} onChange={(x) => setLog({ ...log, nextCalibration: x.target.value })} />}
              <Button size="sm" variant="outline" loading={m.pending === 'log'} onClick={async () => { if (await m.run('log', () => api.post(`/admin/equipment/${e.id}/logs`, { ...log, cost: Number(log.cost) || 0, nextCalibration: log.nextCalibration || undefined }), 'سُجّل')) { setLog({ kind: 'MAINTENANCE', description: '', cost: '', nextCalibration: '' }); q.reload(); } }}>تسجيل</Button>
            </div>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title={open ? 'استلام الجهاز من الموظف' : 'تسليم عهدة'}>
            {open ? (
              <div className="space-y-2">
                <p className="text-sm">في عهدة <b>{e.users[open.userId]}</b></p>
                <Input label="حالة الجهاز عند الاستلام" value={ret.condition} onChange={(x) => setRet({ ...ret, condition: x.target.value })} error={m.fieldErrors.condition} />
                <Select label="الحالة بعد الاستلام" value={ret.status} onChange={(x) => setRet({ ...ret, status: x.target.value })}>
                  <option value="AVAILABLE">متاح</option><option value="MAINTENANCE">يحتاج صيانة</option><option value="LOST">مفقود</option>
                </Select>
                <Button block loading={m.pending === 'ret'} onClick={async () => { if (await m.run('ret', () => api.post(`/admin/equipment/${e.id}/return`, ret), 'سُجل الاستلام')) q.reload(); }}>تسجيل الاستلام</Button>
              </div>
            ) : (
              <div className="space-y-2">
                <Select label="الموظف" value={issue.userId} onChange={(x) => setIssue({ ...issue, userId: x.target.value })}>
                  <option value="">اختر</option>
                  {e.staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
                <Input label="حالة الجهاز عند التسليم" value={issue.condition} onChange={(x) => setIssue({ ...issue, condition: x.target.value })} error={m.fieldErrors.condition} />
                <Input label="الملحقات" value={issue.accessories} onChange={(x) => setIssue({ ...issue, accessories: x.target.value })} optional />
                <Button block loading={m.pending === 'iss'} onClick={async () => { if (await m.run('iss', () => api.post(`/admin/equipment/${e.id}/issue`, issue), 'سُلمت العهدة')) q.reload(); }}>تسليم</Button>
              </div>
            )}
          </Panel>
          <Panel title={`الاستخدام في الفحوصات (${e.reports.length})`}>
            <ul className="space-y-1 text-sm">{e.reports.slice(0, 10).map((r) => <li key={r.id}><Link className="ltr hover:underline" to={`/admin/inspection/${r.id}`}>{r.number}</Link> <span className="text-muted">{formatDate(r.createdAt)}</span></li>)}</ul>
          </Panel>
        </div>
      </div>
      {edit && <EqModal eq={e} onClose={() => setEdit(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

type Material = { id: string; name: string; unit: string; sku: string | null; onHand: number; minStock: number; avgCost: number; low: boolean; value: number; supplier: { name: string } | null; supplierId: string | null };
type Movement = { id: string; type: string; qty: number; unitCost: number; reference: string; note: string; createdAt: string; material: { name: string; unit: string }; project: { code: string } | null; supplier: { name: string } | null };
type Supplier = { id: string; name: string; phone: string; email: string; category: string; active: boolean };
const MV: Record<string, string> = { PURCHASE: 'شراء', ADD: 'إضافة', ISSUE: 'صرف لمشروع', RETURN: 'إرجاع', ADJUST: 'تسوية جرد', WASTE: 'إتلاف' };

/** المواد والمخزون والموردون: الكمية تتغير بحركات موثقة فقط */
export function Inventory() {
  useDocumentTitle('المواد والمخزون');
  const mats = useAdminQuery(() => api.get<Material[]>('/admin/inventory/materials'), [], { keep: true });
  const moves = useAdminQuery(() => api.get<Movement[]>('/admin/inventory/movements'), [], { keep: true });
  const sups = useAdminQuery(() => api.get<Supplier[]>('/admin/inventory/suppliers'), [], { keep: true });
  const projects = useAdminQuery(() => api.get<{ id: string; code: string; title: string; status: string }[]>('/admin/projects').catch(() => []), []);
  const m = useMutation();
  const [mv, setMv] = useState({ materialId: '', type: 'PURCHASE', qty: '', unitCost: '', projectId: '', supplierId: '', reference: '', note: '' });
  const [mat, setMat] = useState(false);
  const [sup, setSup] = useState(false);
  const reload = () => { mats.reload(); moves.reload(); };
  const total = (mats.data ?? []).reduce((a, x) => a + x.value, 0);
  return (
    <AdminPage title="المواد والمخزون" description={`قيمة المخزون الحالية: ${formatJOD(total)}`} actions={<><Button size="sm" variant="outline" onClick={() => setSup(true)}>+ مورد</Button><Button size="sm" onClick={() => setMat(true)}>+ مادة</Button></>}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="المواد" bodyClassName="p-0">
            {!mats.data ? <SkeletonRows rows={4} /> : (
              <ul className="divide-y divide-line text-sm">
                {mats.data.length === 0 && <li className="p-4 text-muted">لا توجد مواد.</li>}
                {mats.data.map((x) => (
                  <li key={x.id} className="flex flex-wrap justify-between gap-2 px-4 py-2">
                    <span><b>{x.name}</b> <span className="text-muted">{x.supplier?.name}</span></span>
                    <span className={cx('tabular-nums', x.low && 'font-bold text-danger')}>{x.onHand} {x.unit} · متوسط {formatJOD(x.avgCost)}{x.low && ' · تحت الحد الأدنى'}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="حركات المخزون" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {(moves.data ?? []).map((x) => (
                <li key={x.id} className="flex flex-wrap justify-between gap-2 px-4 py-2">
                  <span><Tag>{MV[x.type]}</Tag> {x.material.name}{x.project && ` · ${x.project.code}`}{x.note && ` · ${x.note}`}</span>
                  <span className={cx('tabular-nums', x.qty < 0 ? 'text-danger' : 'text-success')}>{x.qty > 0 ? '+' : ''}{x.qty} {x.material.unit} · {formatDate(x.createdAt, true)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
        <Panel title="تسجيل حركة">
          <div className="space-y-2">
            <Select label="المادة" value={mv.materialId} onChange={(e) => setMv({ ...mv, materialId: e.target.value })}>
              <option value="">اختر</option>
              {mats.data?.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.onHand} {x.unit})</option>)}
            </Select>
            <Select label="نوع الحركة" value={mv.type} onChange={(e) => setMv({ ...mv, type: e.target.value })}>
              {Object.entries(MV).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
            <Input label={mv.type === 'ADJUST' ? 'الكمية (سالبة للنقص)' : 'الكمية'} type="number" value={mv.qty} onChange={(e) => setMv({ ...mv, qty: e.target.value })} error={m.fieldErrors.qty} />
            {(mv.type === 'PURCHASE' || mv.type === 'ADD') && <Input label="سعر الوحدة" type="number" min={0} value={mv.unitCost} onChange={(e) => setMv({ ...mv, unitCost: e.target.value })} />}
            {mv.type === 'PURCHASE' && (
              <Select label="المورد" value={mv.supplierId} onChange={(e) => setMv({ ...mv, supplierId: e.target.value })}>
                <option value="">—</option>
                {sups.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </Select>
            )}
            {(mv.type === 'ISSUE' || mv.type === 'RETURN') && (
              <Select label="المشروع" value={mv.projectId} onChange={(e) => setMv({ ...mv, projectId: e.target.value })} error={m.fieldErrors.projectId}>
                <option value="">اختر</option>
                {projects.data?.filter((p) => p.status !== 'CLOSED' && p.status !== 'CANCELLED').map((p) => <option key={p.id} value={p.id}>{p.code} — {p.title}</option>)}
              </Select>
            )}
            <Input label="رقم المرجع (فاتورة/إذن)" value={mv.reference} onChange={(e) => setMv({ ...mv, reference: e.target.value })} optional />
            <Input label={mv.type === 'ADJUST' || mv.type === 'WASTE' ? 'السبب (إلزامي)' : 'ملاحظة'} value={mv.note} onChange={(e) => setMv({ ...mv, note: e.target.value })} error={m.fieldErrors.note} />
            {m.error && <p className="text-sm text-danger">{m.error}</p>}
            <Button block loading={m.busy} onClick={async () => {
              const body = { ...mv, qty: Number(mv.qty), unitCost: mv.unitCost ? Number(mv.unitCost) : undefined, projectId: mv.projectId || null, supplierId: mv.supplierId || null };
              if (await m.run('mv', () => api.post('/admin/inventory/movements', body), 'سُجلت الحركة')) { setMv({ ...mv, qty: '', unitCost: '', reference: '', note: '' }); reload(); }
            }}>تسجيل</Button>
          </div>
        </Panel>
      </div>
      {mat && <MaterialModal suppliers={sups.data ?? []} onClose={() => setMat(false)} onDone={reload} />}
      {sup && <SupplierModal onClose={() => setSup(false)} onDone={sups.reload} />}
    </AdminPage>
  );
}

function MaterialModal({ suppliers, onClose, onDone }: { suppliers: Supplier[]; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ name: '', unit: '', sku: '', minStock: '', supplierId: '' });
  return (
    <Modal open onClose={onClose} title="مادة جديدة" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('m', () => api.post('/admin/inventory/materials', { ...v, sku: v.sku || null, minStock: Number(v.minStock) || 0, supplierId: v.supplierId || null }), 'أُضيفت')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
        <Input label="وحدة القياس" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} placeholder="رول، كيس، لتر، م²" error={m.fieldErrors.unit} />
        <Input label="الرمز" dir="ltr" value={v.sku} onChange={(e) => setV({ ...v, sku: e.target.value })} optional />
        <Input label="الحد الأدنى للمخزون" type="number" min={0} value={v.minStock} onChange={(e) => setV({ ...v, minStock: e.target.value })} />
        <Select label="المورد" value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })}><option value="">—</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </div>
      <p className="mt-2 text-xs text-muted">الكمية تبدأ من صفر — سجّل حركة شراء أو إضافة.</p>
    </Modal>
  );
}

function SupplierModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ name: '', phone: '', email: '', category: '' });
  return (
    <Modal open onClose={onClose} title="مورد جديد" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('s', () => api.post('/admin/inventory/suppliers', v), 'أُضيف')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} />
        <Input label="الهاتف" dir="ltr" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} optional />
        <Input label="البريد" dir="ltr" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} optional />
        <Input label="التصنيف" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} optional />
      </div>
    </Modal>
  );
}

/** عهدتي: الأجهزة المسلمة لي — وأؤكد استلامها */
export function MyCustody() {
  useDocumentTitle('عهدتي');
  const q = useAdminQuery(() => api.get<{ id: string; issuedAt: string; issuedCondition: string; accessories: string; confirmedAt: string | null; equipment: { code: string; name: string; type: string } }[]>('/admin/my-custody'), []);
  const m = useMutation();
  return (
    <AdminPage title="عهدتي" description="الأجهزة والأدوات المسلمة لك">
      {!q.data ? <SkeletonRows rows={2} /> : q.data.length === 0 ? <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا توجد عهدة.</p> : (
        <ul className="space-y-2">
          {q.data.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface p-4">
              <span><b>{c.equipment.name}</b> <span className="ltr text-xs text-muted">{c.equipment.code}</span><span className="block text-sm text-muted">منذ {formatDate(c.issuedAt)} · الحالة: {c.issuedCondition}{c.accessories && ` · ${c.accessories}`}</span></span>
              {c.confirmedAt ? <Tag tone="success">أكدتَ الاستلام</Tag> : <Button size="sm" loading={m.busy} onClick={async () => { if (await m.run('c', () => api.post(`/admin/my-custody/${c.id}/confirm`), 'تم التأكيد')) q.reload(); }}>تأكيد الاستلام</Button>}
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}
