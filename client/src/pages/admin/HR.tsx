import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, DetailSkeleton, Panel, StatTile } from '../../components/admin/ui';
import { Button, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api, fileHref } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

const CONTRACT: Record<string, string> = { FULL_TIME: 'دوام كامل', PART_TIME: 'دوام جزئي', DAILY: 'مياومة', CONTRACTOR: 'متعاقد', TRAINEE: 'متدرب' };
const EMP_STATUS: Record<string, [string, 'success' | 'sand' | 'danger' | 'neutral']> = { ACTIVE: ['على رأس عمله', 'success'], ON_LEAVE: ['في إجازة', 'sand'], SUSPENDED: ['موقوف', 'danger'], TERMINATED: ['منتهية خدمته', 'neutral'] };
const ATT: Record<string, [string, string]> = { PRESENT: ['حاضر', 'bg-success/15 text-success'], LATE: ['متأخر', 'bg-sand-100 text-sand-700'], ABSENT: ['غائب', 'bg-danger/10 text-danger'], LEAVE: ['إجازة', 'bg-brand-100 text-brand-900'], HOLIDAY: ['عطلة', 'bg-subtle text-muted'] };
const LEAVE: Record<string, string> = { ANNUAL: 'سنوية', SICK: 'مرضية', UNPAID: 'بدون راتب', OTHER: 'أخرى' };
const DECISION: Record<string, [string, 'sand' | 'success' | 'danger' | 'neutral']> = { PENDING: ['بانتظار الموافقة', 'sand'], APPROVED: ['موافق عليها', 'success'], REJECTED: ['مرفوضة', 'danger'], REVERSED: ['ملغاة', 'neutral'] };
const PAYROLL: Record<string, [string, 'sand' | 'brand' | 'success']> = { DRAFT: ['مسودة', 'sand'], APPROVED: ['معتمد', 'brand'], PAID: ['مصروف', 'success'] };

type Level = { id: string; rank: number; name: string; skills: string; responsibilities: string; permissions: string; minScore: number; training: string; promotionPoints: number; conditions: string; _count?: { employees: number } };
type EmpRow = { id: string; code: string; name: string; jobTitle: string; department: string; status: string; contractType: string; phone: string; userId: string | null; level: { rank: number; name: string } | null; manager: { id: string; name: string } | null; baseSalary?: number };
type Leave = { id: string; type: string; fromDay: string; toDay: string; days: number; reason: string; status: string; decisionNote: string | null; createdAt: string; employee?: { id: string; name: string; code: string; userId: string | null } };

function useHr() {
  const { admin } = useAdmin();
  return { manage: hasPerm(admin, 'hr.manage'), salaries: hasPerm(admin, 'salaries.view'), approve: hasPerm(admin, 'finance.approve'), me: admin?.id };
}

function HrNav() {
  const h = useHr();
  const tabs = [['/admin/hr', 'الموظفون'], ['/admin/hr/attendance', 'الحضور الشهري'], ['/admin/hr/leaves', 'الإجازات'], ...(h.salaries ? [['/admin/hr/payroll', 'الرواتب والمستحقات']] : []), ['/admin/hr/settings', 'المستويات والتقييم']];
  const path = window.location.pathname.replace(/\/$/, '');
  return (
    <nav className="mb-5 flex flex-wrap gap-1.5 border-b border-line pb-3" aria-label="أقسام الموارد البشرية">
      {tabs.map(([to, l]) => <Link key={to} to={to} className={cx('rounded-lg px-3 py-1.5 text-sm', path === to ? 'bg-ink text-white' : 'text-muted hover:bg-subtle')}>{l}</Link>)}
    </nav>
  );
}

// ───────────── الموظفون ─────────────

export default function Employees() {
  useDocumentTitle('الموظفون');
  const [f, setF] = useState({ q: '', status: '' });
  const q = useAdminQuery(() => api.get<EmpRow[]>('/admin/hr/employees', { q: f.q || undefined, status: f.status || undefined }), [f.q, f.status], { keep: true });
  const h = useHr();
  const [add, setAdd] = useState(false);
  const depts = [...new Set((q.data ?? []).map((e) => e.department).filter(Boolean))];
  return (
    <AdminPage title="الموارد البشرية" description="البيانات الشخصية والرواتب محمية بالصلاحيات" actions={h.manage && <Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> موظف</Button>}>
      <HrNav />
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="الاسم، الرقم، الوظيفة" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select className="input max-w-[200px]" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="الحالة"><option value="">كل الحالات</option>{Object.entries(EMP_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : (
        <div className="space-y-4">
          {(depts.length ? depts : ['']).map((d) => (
            <Panel key={d || 'all'} title={d || 'الموظفون'} bodyClassName="p-0">
              <ul className="divide-y divide-line">
                {(q.data ?? []).filter((e) => !depts.length || e.department === d).map((e) => (
                  <li key={e.id}>
                    <Link to={`/admin/hr/employees/${e.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                      <span><b>{e.name}</b> <span className="ltr text-xs text-muted">{e.code}</span><span className="block text-sm text-muted">{e.jobTitle || '—'} · {CONTRACT[e.contractType]}{e.level && ` · المستوى ${e.level.rank}: ${e.level.name}`}{e.manager && ` · المدير: ${e.manager.name}`}</span></span>
                      <span className="flex items-center gap-2">{e.baseSalary != null && <span className="text-sm tabular-nums text-muted">{formatJOD(e.baseSalary)}</span>}<Tag tone={EMP_STATUS[e.status][1]}>{EMP_STATUS[e.status][0]}</Tag></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          ))}
          {q.data.length === 0 && <p className="rounded-xl bg-subtle p-6 text-center text-muted">لا يوجد موظفون بعد.</p>}
        </div>
      )}
      {add && <EmployeeModal onClose={() => setAdd(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

type EmpDetail = EmpRow & {
  email: string; hireDate: string | null; managerId: string | null; levelId: string | null; skills: string[]; certificates: string; notes: string; annualLeaveDays: number;
  nationalId?: string; address?: string; emergencyContact?: string; allowances?: number; dailyWage?: number;
  documents: { id: string; name: string; url: string; createdAt: string }[];
  attendance: { id: string; day: string; status: string; lateMinutes: number; checkIn: string | null; checkOut: string | null; note: string }[];
  leaves: Leave[];
  evaluations: { id: string; period: string; total: number; scores: Record<string, number>; criteria: { key: string; label: string; weight: number }[]; notes: string; evaluatorId: string; createdAt: string }[];
  trainings: { id: string; title: string; provider: string; date: string; hours: number; passed: boolean }[];
  promotions: { id: string; toLevelId: string; fromLevelId: string | null; evaluationScore: number; reason: string; approvedById: string; createdAt: string }[];
  custody: { id: string; issuedAt: string; equipment: { id: string; code: string; name: string } }[];
  tasks: { id: string; title: string; status: string; dueDate: string | null; project: { id: string; code: string } }[];
  levels: { id: string; name: string; rank: number }[];
  level: Level | null;
  annualUsed: number; annualLeft: number;
  users: Record<string, string>;
  canSeeSalary: boolean; canManage: boolean;
};

function EmployeeModal({ e, onClose, onDone }: { e?: EmpDetail; onClose: () => void; onDone: () => void }) {
  const h = useHr();
  const m = useMutation();
  const levels = useAdminQuery(() => api.get<Level[]>('/admin/hr/levels'), []);
  const emps = useAdminQuery(() => api.get<EmpRow[]>('/admin/hr/employees'), []);
  const users = useAdminQuery(() => api.get<{ id: string; name: string; email: string | null }[]>('/admin/hr/link-options'), []);
  const [v, setV] = useState({
    name: e?.name ?? '', phone: e?.phone ?? '', email: e?.email ?? '', jobTitle: e?.jobTitle ?? '', department: e?.department ?? '', managerId: e?.managerId ?? '', userId: e?.userId ?? '',
    hireDate: e?.hireDate?.slice(0, 10) ?? '', contractType: e?.contractType ?? 'FULL_TIME', status: e?.status ?? 'ACTIVE', levelId: e?.levelId ?? '', skills: e?.skills.join('، ') ?? '', certificates: e?.certificates ?? '',
    nationalId: e?.nationalId ?? '', address: e?.address ?? '', emergencyContact: e?.emergencyContact ?? '', baseSalary: String(e?.baseSalary ?? ''), allowances: String(e?.allowances ?? ''), dailyWage: String(e?.dailyWage ?? ''), annualLeaveDays: String(e?.annualLeaveDays ?? 14), notes: e?.notes ?? '',
  });
  const save = async () => {
    const body: Record<string, unknown> = {
      ...v, managerId: v.managerId || null, userId: v.userId || null, levelId: v.levelId || null, hireDate: v.hireDate || null,
      skills: v.skills.split(/[،,]/).map((s) => s.trim()).filter(Boolean), annualLeaveDays: Number(v.annualLeaveDays) || 0,
      baseSalary: Number(v.baseSalary) || 0, allowances: Number(v.allowances) || 0, dailyWage: Number(v.dailyWage) || 0,
    };
    if (!h.salaries) { delete body.baseSalary; delete body.allowances; delete body.dailyWage; }
    if (await m.run('s', () => (e ? api.patch(`/admin/hr/employees/${e.id}`, body) : api.post('/admin/hr/employees', body)), 'تم الحفظ')) { onDone(); onClose(); }
  };
  return (
    <Modal open size="lg" onClose={onClose} title={e ? 'تعديل ملف الموظف' : 'موظف جديد'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={save}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input label="الاسم" value={v.name} onChange={(x) => setV({ ...v, name: x.target.value })} error={m.fieldErrors.name} />
        <Input label="الهاتف" dir="ltr" value={v.phone} onChange={(x) => setV({ ...v, phone: x.target.value })} optional />
        <Input label="البريد" dir="ltr" value={v.email} onChange={(x) => setV({ ...v, email: x.target.value })} optional />
        <Input label="الوظيفة" value={v.jobTitle} onChange={(x) => setV({ ...v, jobTitle: x.target.value })} />
        <Input label="القسم" value={v.department} onChange={(x) => setV({ ...v, department: x.target.value })} placeholder="الفحص الفني، التنفيذ…" />
        <Select label="المدير المباشر" value={v.managerId} onChange={(x) => setV({ ...v, managerId: x.target.value })} error={m.fieldErrors.managerId}><option value="">—</option>{emps.data?.filter((x) => x.id !== e?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
        <Input label="تاريخ التعيين" type="date" value={v.hireDate} onChange={(x) => setV({ ...v, hireDate: x.target.value })} optional />
        <Select label="نوع التعاقد" value={v.contractType} onChange={(x) => setV({ ...v, contractType: x.target.value })}>{Object.entries(CONTRACT).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Select label="الحالة" value={v.status} onChange={(x) => setV({ ...v, status: x.target.value })}>{Object.entries(EMP_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Select label="المستوى المهني" value={v.levelId} onChange={(x) => setV({ ...v, levelId: x.target.value })} disabled={Boolean(e?.levelId)}><option value="">—</option>{levels.data?.map((l) => <option key={l.id} value={l.id}>{l.rank}. {l.name}</option>)}</Select>
        <Select label="حساب الدخول للنظام" value={v.userId} onChange={(x) => setV({ ...v, userId: x.target.value })} error={m.fieldErrors.userId}>
          <option value="">— غير مرتبط —</option>
          {e?.userId && <option value={e.userId}>الحساب الحالي</option>}
          {users.data?.map((u) => <option key={u.id} value={u.id}>{u.name} {u.email && `(${u.email})`}</option>)}
        </Select>
        <Input label="رصيد الإجازة السنوية" type="number" min={0} value={v.annualLeaveDays} onChange={(x) => setV({ ...v, annualLeaveDays: x.target.value })} />
        <Input label="المهارات (افصل بفاصلة)" value={v.skills} onChange={(x) => setV({ ...v, skills: x.target.value })} wrapperClassName="sm:col-span-3" optional />
        <Textarea label="الشهادات والدورات" rows={2} value={v.certificates} onChange={(x) => setV({ ...v, certificates: x.target.value })} wrapperClassName="sm:col-span-3" optional />
        <p className="text-xs font-semibold text-muted sm:col-span-3">بيانات شخصية (محمية)</p>
        <Input label="الرقم الوطني" dir="ltr" value={v.nationalId} onChange={(x) => setV({ ...v, nationalId: x.target.value })} optional />
        <Input label="العنوان" value={v.address} onChange={(x) => setV({ ...v, address: x.target.value })} optional />
        <Input label="جهة اتصال للطوارئ" value={v.emergencyContact} onChange={(x) => setV({ ...v, emergencyContact: x.target.value })} optional />
        {h.salaries && (
          <>
            <p className="text-xs font-semibold text-muted sm:col-span-3">الراتب والمستحقات (صلاحية الرواتب)</p>
            <Input label="الراتب الأساسي" type="number" min={0} value={v.baseSalary} onChange={(x) => setV({ ...v, baseSalary: x.target.value })} />
            <Input label="العلاوات" type="number" min={0} value={v.allowances} onChange={(x) => setV({ ...v, allowances: x.target.value })} />
            <Input label="الأجر اليومي (للمياومة)" type="number" min={0} value={v.dailyWage} onChange={(x) => setV({ ...v, dailyWage: x.target.value })} />
          </>
        )}
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={(x) => setV({ ...v, notes: x.target.value })} wrapperClassName="sm:col-span-3" optional />
      </div>
      {e?.levelId && <p className="mt-2 text-xs text-muted">تغيير المستوى يتم عبر الترقية الموثقة.</p>}
    </Modal>
  );
}

export function EmployeeDetail() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<EmpDetail>(`/admin/hr/employees/${id}`), [id]);
  const m = useMutation();
  const [modal, setModal] = useState<'edit' | 'eval' | 'train' | 'promote' | 'att' | 'leave' | null>(null);
  useDocumentTitle(q.data?.name ?? 'ملف موظف');
  if (q.error) return <AdminPage title="ملف موظف"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const e = q.data;
  if (!e) return <AdminPage title="ملف موظف"><DetailSkeleton /></AdminPage>;
  const close = () => setModal(null);
  const lastEval = e.evaluations[0];
  const nextLevel = e.levels.find((l) => l.rank === (e.level?.rank ?? 0) + 1);
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append('files', f));
    fd.append('name', files[0].name);
    if (await m.run('up', () => api.post(`/admin/hr/employees/${e.id}/documents`, fd), 'رُفع المستند')) q.reload();
  };
  return (
    <AdminPage
      title={e.name}
      back={{ to: '/admin/hr', label: 'الموظفون' }}
      meta={<><Tag tone="dark"><span className="ltr">{e.code}</span></Tag><Tag tone={EMP_STATUS[e.status][1]}>{EMP_STATUS[e.status][0]}</Tag>{e.level && <Tag tone="brand">المستوى {e.level.rank}: {e.level.name}</Tag>}</>}
      actions={e.canManage && (
        <>
          <Button size="sm" variant="outline" onClick={() => setModal('edit')}>تعديل</Button>
          <Button size="sm" variant="outline" onClick={() => setModal('att')}>تسجيل حضور</Button>
          <Button size="sm" variant="outline" onClick={() => setModal('eval')}>تقييم</Button>
          <Button size="sm" variant="outline" onClick={() => setModal('train')}>تدريب</Button>
          {nextLevel && <Button size="sm" onClick={() => setModal('promote')}>ترقية</Button>}
        </>
      )}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="آخر تقييم" value={lastEval ? `${lastEval.total}/100` : '—'} sub={lastEval?.period} tone="brand" />
        <StatTile label="الإجازة السنوية المتبقية" value={`${e.annualLeft} يوم`} sub={`استُخدم ${e.annualUsed} من ${e.annualLeaveDays}`} />
        <StatTile label="العهدة الحالية" value={e.custody.length} />
        {e.canSeeSalary && e.baseSalary != null ? <StatTile label="الراتب" value={formatJOD((e.baseSalary ?? 0) + (e.allowances ?? 0))} sub={e.contractType === 'DAILY' ? `يومي ${formatJOD(e.dailyWage ?? 0)}` : `أساسي ${formatJOD(e.baseSalary)}`} tone="sand" /> : <StatTile label="الحضور (آخر 31 يومًا)" value={e.attendance.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length} />}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="البيانات الوظيفية">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">الوظيفة / القسم</dt><dd>{e.jobTitle || '—'} · {e.department || '—'}</dd></div>
              <div><dt className="text-muted">المدير المباشر</dt><dd>{e.manager ? <Link className="hover:underline" to={`/admin/hr/employees/${e.manager.id}`}>{e.manager.name}</Link> : '—'}</dd></div>
              <div><dt className="text-muted">التعيين / التعاقد</dt><dd>{e.hireDate ? formatDate(e.hireDate) : '—'} · {CONTRACT[e.contractType]}</dd></div>
              <div><dt className="text-muted">التواصل</dt><dd className="ltr text-end">{e.phone} {e.email}</dd></div>
              <div className="sm:col-span-2"><dt className="text-muted">المهارات</dt><dd className="flex flex-wrap gap-1">{e.skills.length ? e.skills.map((s) => <Tag key={s}>{s}</Tag>) : '—'}</dd></div>
              {e.certificates && <div className="sm:col-span-2"><dt className="text-muted">الشهادات</dt><dd className="whitespace-pre-line">{e.certificates}</dd></div>}
              {e.nationalId != null && <div><dt className="text-muted">الرقم الوطني</dt><dd className="ltr text-end">{e.nationalId || '—'}</dd></div>}
              {e.emergencyContact != null && <div><dt className="text-muted">الطوارئ</dt><dd>{e.emergencyContact || '—'}</dd></div>}
            </dl>
          </Panel>
          <Panel title="سجل التقييمات" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {!e.evaluations.length && <li className="p-4 text-muted">لا توجد تقييمات.</li>}
              {e.evaluations.map((ev) => (
                <li key={ev.id} className="px-4 py-3">
                  <div className="flex justify-between"><b>{ev.period}</b><span className="text-lg font-bold tabular-nums">{ev.total}</span></div>
                  <div className="mt-1 flex flex-wrap gap-1">{ev.criteria.map((c) => <span key={c.key} className="rounded bg-subtle px-1.5 py-0.5 text-xs">{c.label}: {ev.scores[c.key]}/10</span>)}</div>
                  <p className="mt-1 text-xs text-muted">{e.users[ev.evaluatorId]} · {formatDate(ev.createdAt)}{ev.notes && ` · ${ev.notes}`}</p>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="الحضور (آخر 31 يومًا)">
            <div className="flex flex-wrap gap-1">
              {e.attendance.map((a) => <span key={a.day} title={`${a.day}${a.lateMinutes ? ` · تأخير ${a.lateMinutes} د` : ''}${a.note ? ` · ${a.note}` : ''}`} className={cx('rounded px-1.5 py-0.5 text-xs', ATT[a.status][1])}>{a.day.slice(5)} {ATT[a.status][0]}</span>)}
              {!e.attendance.length && <span className="text-sm text-muted">لا يوجد سجل.</span>}
            </div>
          </Panel>
          <Panel title="المهام" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {!e.tasks.length && <li className="p-4 text-muted">لا توجد مهام.</li>}
              {e.tasks.map((t) => <li key={t.id} className="flex justify-between px-4 py-2"><Link className="hover:underline" to={`/admin/projects/${t.project.id}`}>{t.title} <span className="ltr text-muted">{t.project.code}</span></Link><span className="text-muted">{t.status}</span></li>)}
            </ul>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="الإجازات" actions={e.canManage && <Button size="sm" variant="ghost" onClick={() => setModal('leave')}>+ إجازة</Button>}>
            <ul className="space-y-1 text-sm">{e.leaves.map((l) => <li key={l.id} className="flex justify-between"><span>{LEAVE[l.type]} · {l.fromDay} → {l.toDay} ({l.days})</span><Tag tone={DECISION[l.status][1]}>{DECISION[l.status][0]}</Tag></li>)}</ul>
          </Panel>
          <Panel title="التدريب">
            <ul className="space-y-1 text-sm">{e.trainings.map((t) => <li key={t.id}>{t.title} <span className="text-muted">— {formatDate(t.date)} · {t.hours} ساعة{!t.passed && ' · لم يجتز'}</span></li>)}{!e.trainings.length && <li className="text-muted">—</li>}</ul>
          </Panel>
          <Panel title="الترقيات">
            <ul className="space-y-1 text-sm">{e.promotions.map((p) => <li key={p.id}>إلى {e.levels.find((l) => l.id === p.toLevelId)?.name} <span className="text-muted">— {formatDate(p.createdAt)} · تقييم {p.evaluationScore} · {e.users[p.approvedById]}</span></li>)}{!e.promotions.length && <li className="text-muted">—</li>}</ul>
          </Panel>
          <Panel title="العهد والمعدات">
            <ul className="space-y-1 text-sm">{e.custody.map((c) => <li key={c.id}><Link className="hover:underline" to={`/admin/equipment/${c.equipment.id}`}>{c.equipment.name}</Link> <span className="ltr text-xs text-muted">{c.equipment.code}</span></li>)}{!e.custody.length && <li className="text-muted">لا توجد عهدة.</li>}</ul>
          </Panel>
          {(e.canManage || e.documents.length > 0) && (
            <Panel title="المستندات الوظيفية">
              <ul className="space-y-1 text-sm">{e.documents.map((d) => <li key={d.id}><a className="hover:underline" href={fileHref(d.url, d.name)} target="_blank" rel="noreferrer">{d.name}</a> <span className="text-xs text-muted">{formatDate(d.createdAt)}</span></li>)}</ul>
              {e.canManage && <label className="mt-2 inline-flex cursor-pointer items-center gap-1 text-sm text-primary"><Icon name="plus" className="h-4 w-4" /> رفع مستند<input type="file" className="sr-only" accept="image/*,application/pdf" onChange={(x) => upload(x.target.files)} /></label>}
            </Panel>
          )}
        </div>
      </div>
      {modal === 'edit' && <EmployeeModal e={e} onClose={close} onDone={q.reload} />}
      {modal === 'eval' && <EvaluationModal employeeId={e.id} onClose={close} onDone={q.reload} />}
      {modal === 'train' && <TrainingModal employeeId={e.id} onClose={close} onDone={q.reload} />}
      {modal === 'promote' && <PromoteModal e={e} onClose={close} onDone={q.reload} />}
      {modal === 'att' && <AttendanceModal employeeId={e.id} onClose={close} onDone={q.reload} />}
      {modal === 'leave' && <LeaveModal employeeId={e.id} onClose={close} onDone={q.reload} />}
    </AdminPage>
  );
}

function EvaluationModal({ employeeId, onClose, onDone }: { employeeId: string; onClose: () => void; onDone: () => void }) {
  const crit = useAdminQuery(() => api.get<{ key: string; label: string; weight: number }[]>('/admin/hr/criteria'), []);
  const m = useMutation();
  const [period, setPeriod] = useState(`${new Date().getFullYear()}-Q${Math.floor(new Date().getMonth() / 3) + 1}`);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState('');
  const c = crit.data ?? [];
  const total = Math.round(c.reduce((a, x) => a + ((scores[x.key] ?? 0) / 10) * x.weight, 0));
  return (
    <Modal open size="lg" onClose={onClose} title={`تقييم جديد — ${total}/100`} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('e', () => api.post(`/admin/hr/employees/${employeeId}/evaluations`, { period, scores, notes }), 'حُفظ التقييم')) { onDone(); onClose(); } }}>حفظ (لا يُعدل لاحقًا)</Button></>}>
      <Input label="الفترة" value={period} onChange={(e) => setPeriod(e.target.value)} />
      <div className="mt-3 space-y-2">
        {c.map((x) => (
          <div key={x.key} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">{x.label} <span className="text-xs text-muted">(وزن {x.weight})</span></span>
            <span className="flex gap-0.5" role="radiogroup" aria-label={x.label}>
              {Array.from({ length: 11 }, (_, k) => <button key={k} type="button" role="radio" aria-checked={scores[x.key] === k} onClick={() => setScores({ ...scores, [x.key]: k })} className={cx('h-7 w-7 rounded text-xs', scores[x.key] === k ? 'bg-primary text-white' : 'bg-subtle')}>{k}</button>)}
            </span>
          </div>
        ))}
      </div>
      <Textarea label="ملاحظات" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} optional wrapperClassName="mt-3" />
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}

function TrainingModal({ employeeId, onClose, onDone }: { employeeId: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ title: '', provider: '', date: new Date().toISOString().slice(0, 10), hours: '', passed: true });
  return (
    <Modal open onClose={onClose} title="تسجيل تدريب" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('t', () => api.post(`/admin/hr/employees/${employeeId}/trainings`, { ...v, hours: Number(v.hours) || 0 }), 'سُجل')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="الدورة" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} error={m.fieldErrors.title} />
        <Input label="الجهة" value={v.provider} onChange={(e) => setV({ ...v, provider: e.target.value })} optional />
        <Input label="التاريخ" type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
        <Input label="الساعات" type="number" min={0} value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.passed} onChange={(e) => setV({ ...v, passed: e.target.checked })} /> اجتاز الدورة</label>
      </div>
    </Modal>
  );
}

function PromoteModal({ e, onClose, onDone }: { e: EmpDetail; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const higher = e.levels.filter((l) => l.rank > (e.level?.rank ?? 0));
  const [v, setV] = useState({ toLevelId: higher[0]?.id ?? '', skillsConfirmed: false, safetyConfirmed: false, technicalApproval: false, reason: '' });
  return (
    <Modal open onClose={onClose} title="ترقية موثقة" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} disabled={!v.skillsConfirmed || !v.safetyConfirmed || !v.technicalApproval} onClick={async () => { if (await m.run('p', () => api.post(`/admin/hr/employees/${e.id}/promote`, v), 'تمت الترقية')) { onDone(); onClose(); } }}>اعتماد الترقية</Button></>}>
      <p className="mb-3 text-sm text-muted">الترقية لا تعتمد على النقاط وحدها: يلزم آخر تقييم ≥ الحد الأدنى للمستوى، مع تأكيد المهارة والسلامة والاعتماد الفني.</p>
      <Select label="إلى المستوى" value={v.toLevelId} onChange={(x) => setV({ ...v, toLevelId: x.target.value })}>{higher.map((l) => <option key={l.id} value={l.id}>{l.rank}. {l.name}</option>)}</Select>
      <div className="my-3 space-y-1 text-sm">
        {([['skillsConfirmed', 'استوفى المهارات المطلوبة للمستوى'], ['safetyConfirmed', 'ملتزم بإجراءات السلامة دون مخالفات'], ['technicalApproval', 'اعتماد فني من المشرف المختص']] as const).map(([k, l]) => (
          <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={v[k]} onChange={(x) => setV({ ...v, [k]: x.target.checked })} /> {l}</label>
        ))}
      </div>
      <Textarea label="المبررات" rows={2} value={v.reason} onChange={(x) => setV({ ...v, reason: x.target.value })} error={m.fieldErrors.reason} />
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}

function AttendanceModal({ employeeId, onClose, onDone }: { employeeId: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const today = new Date().toISOString().slice(0, 10);
  const [v, setV] = useState({ day: today, status: 'PRESENT', checkIn: '08:00', checkOut: '16:00', note: '' });
  const at = (t: string) => (t ? new Date(`${v.day}T${t}:00+03:00`).toISOString() : null);
  return (
    <Modal open size="sm" onClose={onClose} title="تسجيل حضور يدوي" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('a', () => api.post('/admin/hr/attendance', { employeeId, day: v.day, status: v.status, checkIn: ['PRESENT', 'LATE'].includes(v.status) ? at(v.checkIn) : null, checkOut: ['PRESENT', 'LATE'].includes(v.status) ? at(v.checkOut) : null, note: v.note }), 'سُجل')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="اليوم" type="date" value={v.day} onChange={(e) => setV({ ...v, day: e.target.value })} />
        <Select label="الحالة" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}>{Object.entries(ATT).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</Select>
        {['PRESENT', 'LATE'].includes(v.status) && <><Input label="الحضور" type="time" value={v.checkIn} onChange={(e) => setV({ ...v, checkIn: e.target.value })} /><Input label="الانصراف" type="time" value={v.checkOut} onChange={(e) => setV({ ...v, checkOut: e.target.value })} /></>}
        <Input label="ملاحظة / سبب التعديل" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} error={m.fieldErrors.note} wrapperClassName="sm:col-span-2" />
      </div>
      <p className="mt-2 text-xs text-muted">التأخير يُحسب ويُسجل فقط — لا خصم تلقائي من الراتب.</p>
    </Modal>
  );
}

function LeaveModal({ employeeId, onClose, onDone }: { employeeId?: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ type: 'ANNUAL', fromDay: '', toDay: '', reason: '' });
  return (
    <Modal open size="sm" onClose={onClose} title="طلب إجازة" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('l', () => api.post('/admin/hr/leaves', { ...v, employeeId }), 'أُرسل الطلب للموافقة')) { onDone(); onClose(); } }}>إرسال</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="النوع" value={v.type} onChange={(e) => setV({ ...v, type: e.target.value })}>{Object.entries(LEAVE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <span />
        <Input label="من" type="date" value={v.fromDay} onChange={(e) => setV({ ...v, fromDay: e.target.value })} error={m.fieldErrors.fromDay} />
        <Input label="إلى" type="date" value={v.toDay} onChange={(e) => setV({ ...v, toDay: e.target.value })} error={m.fieldErrors.toDay} />
        <Textarea label="السبب" rows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} wrapperClassName="sm:col-span-2" optional />
      </div>
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}

// ───────────── الحضور الشهري ─────────────

type AttReport = { month: string; rows: { id: string; code: string; name: string; department: string; present: number; late: number; absent: number; leave: number; lateMinutes: number; approvedLeaves: { type: string; fromDay: string; toDay: string; days: number }[] }[] };

export function AttendanceReport() {
  useDocumentTitle('الحضور الشهري');
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const q = useAdminQuery(() => api.get<AttReport>('/admin/hr/attendance', { month }), [month], { keep: true });
  return (
    <AdminPage title="تقرير الحضور الشهري" description="التأخير والغياب يُسجلان للمراجعة البشرية — لا خصم تلقائي">
      <HrNav />
      <input className="input mb-4 w-44" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="الشهر" />
      {!q.data ? <SkeletonRows rows={5} /> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-subtle text-muted"><tr><th className="p-2 text-start">الموظف</th><th className="p-2">حضور</th><th className="p-2">تأخير</th><th className="p-2">دقائق التأخير</th><th className="p-2">غياب</th><th className="p-2">إجازات معتمدة</th></tr></thead>
            <tbody className="divide-y divide-line">
              {q.data.rows.map((r) => (
                <tr key={r.id}>
                  <td className="p-2"><Link className="hover:underline" to={`/admin/hr/employees/${r.id}`}>{r.name}</Link> <span className="text-xs text-muted">{r.department}</span></td>
                  <td className="p-2 text-center tabular-nums">{r.present}</td>
                  <td className={cx('p-2 text-center tabular-nums', r.late > 3 && 'text-sand-700 font-bold')}>{r.late}</td>
                  <td className="p-2 text-center tabular-nums">{r.lateMinutes}</td>
                  <td className={cx('p-2 text-center tabular-nums', r.absent > 0 && 'text-danger font-bold')}>{r.absent}</td>
                  <td className="p-2 text-center text-xs">{r.approvedLeaves.map((l) => `${LEAVE[l.type]} ${l.days}`).join('، ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminPage>
  );
}

// ───────────── الإجازات ─────────────

export function Leaves() {
  useDocumentTitle('الإجازات');
  const [status, setStatus] = useState('PENDING');
  const q = useAdminQuery(() => api.get<Leave[]>('/admin/hr/leaves', { status: status || undefined }), [status], { keep: true });
  const h = useHr();
  const m = useMutation();
  const decide = async (l: Leave, approve: boolean) => {
    const note = approve ? '' : window.prompt('سبب الرفض') ?? '';
    if (!approve && note.trim().length < 3) return;
    if (await m.run(`d-${l.id}`, () => api.post(`/admin/hr/leaves/${l.id}/decide`, { approve, note }), approve ? 'تمت الموافقة' : 'رُفض الطلب')) q.reload();
  };
  return (
    <AdminPage title="طلبات الإجازة">
      <HrNav />
      <select className="input mb-4 max-w-[220px]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة"><option value="">الكل</option>{Object.entries(DECISION).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
      {!q.data ? <SkeletonRows rows={4} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد طلبات.</li>}
          {q.data.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span><Link className="font-semibold hover:underline" to={`/admin/hr/employees/${l.employee?.id}`}>{l.employee?.name}</Link> — إجازة {LEAVE[l.type]} {l.days} يوم ({l.fromDay} → {l.toDay})<span className="block text-muted">{l.reason}{l.decisionNote && ` · ${l.decisionNote}`}</span></span>
              <span className="flex items-center gap-1.5">
                <Tag tone={DECISION[l.status][1]}>{DECISION[l.status][0]}</Tag>
                {l.status === 'PENDING' && h.manage && l.employee?.userId !== h.me && (
                  <>
                    <Button size="sm" variant="ghost" loading={m.pending === `d-${l.id}`} onClick={() => decide(l, true)}>موافقة</Button>
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => decide(l, false)}>رفض</Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </AdminPage>
  );
}

// ───────────── الرواتب ─────────────

export function Payroll() {
  useDocumentTitle('الرواتب');
  const q = useAdminQuery(() => api.get<{ id: string; period: string; status: string; total: number; _count: { lines: number } }[]>('/admin/hr/payroll'), []);
  const m = useMutation();
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  return (
    <AdminPage title="الرواتب والمستحقات" description="مسير شهري: الخصم يدوي وبسبب، ويعتمده غير منشئه، والصرف يُنشئ سند رواتب مرة واحدة" actions={<span className="flex items-center gap-1"><input className="input h-9 w-36" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="الشهر" /><Button size="sm" loading={m.busy} onClick={async () => { if (await m.run('c', () => api.post('/admin/hr/payroll', { period }), 'أُنشئ المسير')) q.reload(); }}>إنشاء مسير</Button></span>}>
      <HrNav />
      {!q.data ? <SkeletonRows rows={3} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد مسيرات.</li>}
          {q.data.map((r) => <li key={r.id}><Link to={`/admin/hr/payroll/${r.id}`} className="flex justify-between px-4 py-3 hover:bg-subtle/60"><span><b className="ltr">{r.period}</b> <span className="text-sm text-muted">{r._count.lines} موظف</span></span><span className="flex items-center gap-2"><b className="tabular-nums">{formatJOD(r.total)}</b><Tag tone={PAYROLL[r.status][1]}>{PAYROLL[r.status][0]}</Tag></span></Link></li>)}
        </ul>
      )}
    </AdminPage>
  );
}

type PayrollLine = { id: string; base: number; allowances: number; overtime: number; deductions: number; deductionNote: string; net: number; daysWorked: number; employee: { id: string; code: string; name: string; contractType: string } };

export function PayrollDetail() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<{ id: string; period: string; status: string; total: number; createdById: string; lines: PayrollLine[] }>(`/admin/hr/payroll/${id}`), [id]);
  const accounts = useAdminQuery(() => api.get<{ id: string; name: string; balance: number; active: boolean }[]>('/admin/accounting/accounts').catch(() => []), []);
  const h = useHr();
  const m = useMutation();
  const [edit, setEdit] = useState<PayrollLine | null>(null);
  const [acc, setAcc] = useState('');
  useDocumentTitle(q.data ? `رواتب ${q.data.period}` : 'مسير رواتب');
  if (q.error) return <AdminPage title="مسير رواتب"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const r = q.data;
  if (!r) return <AdminPage title="مسير رواتب"><DetailSkeleton /></AdminPage>;
  return (
    <AdminPage title={`مسير رواتب ${r.period}`} back={{ to: '/admin/hr/payroll', label: 'الرواتب' }} meta={<Tag tone={PAYROLL[r.status][1]}>{PAYROLL[r.status][0]}</Tag>}
      actions={
        <>
          {r.status === 'DRAFT' && h.approve && r.createdById !== h.me && <Button size="sm" loading={m.pending === 'ap'} onClick={async () => { if (window.confirm('اعتماد المسير يقفل البنود. متابعة؟') && (await m.run('ap', () => api.post(`/admin/hr/payroll/${r.id}/approve`), 'اعتُمد المسير'))) q.reload(); }}>اعتماد</Button>}
          {r.status === 'DRAFT' && r.createdById === h.me && <span className="text-xs text-muted">يعتمده مستخدم آخر</span>}
          {r.status === 'APPROVED' && h.approve && (
            <span className="flex items-center gap-1">
              <select className="input h-9" value={acc} onChange={(e) => setAcc(e.target.value)} aria-label="الحساب"><option value="">اختر الحساب</option>{accounts.data?.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name} — {formatJOD(a.balance)}</option>)}</select>
              <Button size="sm" disabled={!acc} loading={m.pending === 'pay'} onClick={async () => { if (await m.run('pay', () => api.post(`/admin/hr/payroll/${r.id}/pay`, { accountId: acc }), 'صُرفت الرواتب')) q.reload(); }}>صرف</Button>
            </span>
          )}
        </>
      }
    >
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-subtle text-muted"><tr><th className="p-2 text-start">الموظف</th><th className="p-2">أيام</th><th className="p-2">الأساسي</th><th className="p-2">العلاوات</th><th className="p-2">إضافي</th><th className="p-2">خصم</th><th className="p-2">الصافي</th><th className="p-2" /></tr></thead>
          <tbody className="divide-y divide-line">
            {r.lines.map((l) => (
              <tr key={l.id}>
                <td className="p-2"><Link className="hover:underline" to={`/admin/hr/employees/${l.employee.id}`}>{l.employee.name}</Link> <span className="text-xs text-muted">{CONTRACT[l.employee.contractType]}</span></td>
                <td className="p-2 text-center tabular-nums">{l.daysWorked}</td>
                <td className="p-2 text-center tabular-nums">{formatJOD(l.base)}</td>
                <td className="p-2 text-center tabular-nums">{formatJOD(l.allowances)}</td>
                <td className="p-2 text-center tabular-nums">{formatJOD(l.overtime)}</td>
                <td className="p-2 text-center tabular-nums" title={l.deductionNote}>{l.deductions ? <span className="text-danger">{formatJOD(l.deductions)}</span> : '—'}</td>
                <td className="p-2 text-center font-bold tabular-nums">{formatJOD(l.net)}</td>
                <td className="p-2">{r.status === 'DRAFT' && <Button size="sm" variant="ghost" onClick={() => setEdit(l)}>تعديل</Button>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t-2 border-line font-bold"><td className="p-2" colSpan={6}>الإجمالي</td><td className="p-2 text-center tabular-nums">{formatJOD(r.total)}</td><td /></tr></tfoot>
        </table>
      </div>
      {edit && <LineModal runId={r.id} line={edit} onClose={() => setEdit(null)} onDone={q.reload} />}
    </AdminPage>
  );
}

function LineModal({ runId, line, onClose, onDone }: { runId: string; line: PayrollLine; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ overtime: String(line.overtime), deductions: String(line.deductions), deductionNote: line.deductionNote });
  return (
    <Modal open size="sm" onClose={onClose} title={line.employee.name} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('l', () => api.put(`/admin/hr/payroll/${runId}/lines/${line.id}`, { overtime: Number(v.overtime) || 0, deductions: Number(v.deductions) || 0, deductionNote: v.deductionNote }), 'حُفظ')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3">
        <Input label="العمل الإضافي (د.أ)" type="number" min={0} value={v.overtime} onChange={(e) => setV({ ...v, overtime: e.target.value })} />
        <Input label="الخصم (د.أ)" type="number" min={0} value={v.deductions} onChange={(e) => setV({ ...v, deductions: e.target.value })} />
        <Input label="سبب الخصم" value={v.deductionNote} onChange={(e) => setV({ ...v, deductionNote: e.target.value })} error={m.fieldErrors.deductionNote} hint="إلزامي عند وجود خصم — لا خصم تلقائي" />
      </div>
    </Modal>
  );
}

// ───────────── المستويات ومعايير التقييم ─────────────

export function HrSettings() {
  useDocumentTitle('المستويات والتقييم');
  const levels = useAdminQuery(() => api.get<Level[]>('/admin/hr/levels'), []);
  const crit = useAdminQuery(() => api.get<{ key: string; label: string; weight: number }[]>('/admin/hr/criteria'), []);
  const pol = useAdminQuery(() => api.get<{ workStart: string; graceMinutes: number }>('/admin/hr/policy'), []);
  const h = useHr();
  const m = useMutation();
  const [edit, setEdit] = useState<Level | null>(null);
  const [weights, setWeights] = useState<Record<string, string> | null>(null);
  const [policy, setPolicy] = useState<{ workStart: string; graceMinutes: string } | null>(null);
  const w = weights ?? Object.fromEntries((crit.data ?? []).map((c) => [c.key, String(c.weight)]));
  const sum = Object.values(w).reduce((a, x) => a + (Number(x) || 0), 0);
  const p = policy ?? { workStart: pol.data?.workStart ?? '08:00', graceMinutes: String(pol.data?.graceMinutes ?? 10) };
  return (
    <AdminPage title="المستويات المهنية ومعايير التقييم">
      <HrNav />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-3 lg:col-span-2">
          {levels.data?.map((l) => (
            <div key={l.id} className="rounded-xl border border-line bg-surface p-4">
              <div className="flex items-start justify-between gap-2"><b>{l.rank}. {l.name}</b><span className="flex items-center gap-2 text-xs text-muted">{l._count?.employees ?? 0} موظف · حد أدنى للتقييم {l.minScore}{h.manage && <Button size="sm" variant="ghost" onClick={() => setEdit(l)}>تعديل</Button>}</span></div>
              <dl className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-muted">المهارات</dt><dd>{l.skills}</dd></div>
                <div><dt className="text-xs text-muted">المسؤوليات</dt><dd>{l.responsibilities}</dd></div>
                <div><dt className="text-xs text-muted">الصلاحيات</dt><dd>{l.permissions}</dd></div>
                <div><dt className="text-xs text-muted">التدريب المطلوب</dt><dd>{l.training}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-muted">شروط الانتقال · نقاط الترقية {l.promotionPoints}</dt><dd>{l.conditions}</dd></div>
              </dl>
            </div>
          ))}
        </div>
        <div className="space-y-4">
          <Panel title={`أوزان التقييم (${sum}/100)`}>
            <div className="space-y-2">
              {crit.data?.map((c) => <div key={c.key} className="flex items-center justify-between gap-2 text-sm"><span>{c.label}</span><input className="input h-8 w-20" type="number" min={0} max={100} disabled={!h.manage} value={w[c.key] ?? ''} onChange={(e) => setWeights({ ...w, [c.key]: e.target.value })} aria-label={c.label} /></div>)}
            </div>
            {h.manage && <Button className="mt-3" block size="sm" disabled={sum !== 100} loading={m.pending === 'w'} onClick={async () => { if (await m.run('w', () => api.put('/admin/hr/criteria', crit.data!.map((c) => ({ ...c, weight: Number(w[c.key]) || 0 }))), 'حُفظت الأوزان')) crit.reload(); }}>حفظ الأوزان</Button>}
            <p className="mt-2 text-xs text-muted">التقييمات السابقة تحتفظ بأوزانها.</p>
          </Panel>
          <Panel title="سياسة الدوام">
            <div className="grid grid-cols-2 gap-2">
              <Input label="بداية الدوام" type="time" value={p.workStart} disabled={!h.manage} onChange={(e) => setPolicy({ ...p, workStart: e.target.value })} />
              <Input label="سماحية التأخير (د)" type="number" min={0} value={p.graceMinutes} disabled={!h.manage} onChange={(e) => setPolicy({ ...p, graceMinutes: e.target.value })} />
            </div>
            {h.manage && <Button className="mt-3" block size="sm" loading={m.pending === 'p'} onClick={async () => { if (await m.run('p', () => api.put('/admin/hr/policy', { workStart: p.workStart, graceMinutes: Number(p.graceMinutes) || 0 }), 'حُفظت السياسة')) pol.reload(); }}>حفظ</Button>}
          </Panel>
        </div>
      </div>
      {edit && <LevelModal l={edit} onClose={() => setEdit(null)} onDone={levels.reload} />}
    </AdminPage>
  );
}

function LevelModal({ l, onClose, onDone }: { l: Level; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [v, setV] = useState({ name: l.name, skills: l.skills, responsibilities: l.responsibilities, permissions: l.permissions, minScore: String(l.minScore), training: l.training, promotionPoints: String(l.promotionPoints), conditions: l.conditions });
  const t = (k: keyof typeof v, label: string) => <Textarea key={k} label={label} rows={2} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />;
  return (
    <Modal open size="lg" onClose={onClose} title={`المستوى ${l.rank}`} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('l', () => api.put(`/admin/hr/levels/${l.id}`, { ...v, minScore: Number(v.minScore), promotionPoints: Number(v.promotionPoints) }), 'حُفظ')) { onDone(); onClose(); } }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        <Input label="الحد الأدنى للتقييم" type="number" min={0} max={100} value={v.minScore} onChange={(e) => setV({ ...v, minScore: e.target.value })} />
        <Input label="نقاط الترقية" type="number" min={0} value={v.promotionPoints} onChange={(e) => setV({ ...v, promotionPoints: e.target.value })} />
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">{t('skills', 'المهارات المطلوبة')}{t('responsibilities', 'المسؤوليات')}{t('permissions', 'الصلاحيات')}{t('training', 'التدريب المطلوب')}{t('conditions', 'شروط الانتقال للمستوى التالي')}</div>
    </Modal>
  );
}

// ───────────── بوابة الموظف ─────────────

/** بوابتي: الحضور والانصراف، الإجازات، الرصيد */
export function MyHr() {
  useDocumentTitle('بوابتي');
  const q = useAdminQuery(() => api.get<{ employee: { id: string; name: string; code: string; jobTitle: string }; today: { checkIn: string | null; checkOut: string | null; status: string; lateMinutes: number } | null; leaves: Leave[]; level: Level | null; annualUsed: number; annualLeft: number } | null>('/admin/hr/me'), []);
  const m = useMutation();
  const [leave, setLeave] = useState(false);
  if (q.error) return <AdminPage title="بوابتي"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  if (q.data === undefined) return <AdminPage title="بوابتي"><SkeletonRows rows={3} /></AdminPage>;
  const d = q.data;
  if (!d) return <AdminPage title="بوابتي"><p className="rounded-xl bg-subtle p-6 text-center text-muted">لا يوجد ملف موظف مرتبط بحسابك — تواصل مع الموارد البشرية.</p></AdminPage>;
  const t = d.today;
  const act = (a: 'check-in' | 'check-out') => m.run(a, () => api.post(`/admin/hr/me/${a}`), a === 'check-in' ? 'سُجل حضورك' : 'سُجل انصرافك').then((r) => r && q.reload());
  return (
    <AdminPage title={`أهلًا ${d.employee.name}`} description={`${d.employee.jobTitle} · ${d.employee.code}${d.level ? ` · المستوى ${d.level.rank}: ${d.level.name}` : ''}`}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Panel title="اليوم">
          {t?.checkIn ? <p className="text-sm">حضرت {formatDate(t.checkIn, true)}{t.lateMinutes > 0 && <span className="text-sand-700"> · تأخير {t.lateMinutes} دقيقة</span>}{t.checkOut && ` · انصرفت ${formatDate(t.checkOut, true)}`}</p> : <p className="text-sm text-muted">لم تسجل حضورك بعد.</p>}
          <div className="mt-3 flex gap-2">
            <Button disabled={Boolean(t?.checkIn)} loading={m.pending === 'check-in'} onClick={() => act('check-in')}>تسجيل الحضور</Button>
            <Button variant="outline" disabled={!t?.checkIn || Boolean(t?.checkOut)} loading={m.pending === 'check-out'} onClick={() => act('check-out')}>تسجيل الانصراف</Button>
          </div>
        </Panel>
        <Panel title="الإجازات" actions={<Button size="sm" onClick={() => setLeave(true)}>طلب إجازة</Button>}>
          <p className="mb-2 text-sm">الرصيد السنوي المتبقي: <b>{d.annualLeft} يوم</b> <span className="text-muted">(استُخدم {d.annualUsed})</span></p>
          <ul className="space-y-1 text-sm">
            {d.leaves.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-2">
                <span>{LEAVE[l.type]} · {l.fromDay} → {l.toDay}</span>
                <span className="flex items-center gap-1"><Tag tone={DECISION[l.status][1]}>{DECISION[l.status][0]}</Tag>{l.status === 'PENDING' && <button type="button" className="text-xs text-danger" onClick={async () => { if (await m.run('c', () => api.post(`/admin/hr/leaves/${l.id}/cancel`), 'أُلغي الطلب')) q.reload(); }}>إلغاء</button>}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      {leave && <LeaveModal onClose={() => setLeave(false)} onDone={q.reload} />}
    </AdminPage>
  );
}
