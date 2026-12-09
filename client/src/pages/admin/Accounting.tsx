import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { CustomerPicker, type PickedCustomer } from '../../components/admin/CustomerPicker';
import { AdminPage, DetailSkeleton, Panel, StatTile } from '../../components/admin/ui';
import { LogoMark } from '../../components/layout/Logo';
import { Button, ButtonA, ButtonLink, ErrorState, Icon, Input, Modal, PageLoader, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { ApiError, api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

// ───────────── أنواع وتسميات ─────────────

export const REVENUE_KINDS: Record<string, string> = { INSPECTION: 'فحص', REPAIR: 'إصلاح', EXECUTION: 'تنفيذ', MAINTENANCE: 'صيانة', SUBSCRIPTION: 'اشتراكات', OTHER: 'خدمات أخرى' };
export const EXPENSE_CATS: Record<string, string> = {
  SALARIES: 'رواتب', WAGES: 'أجور العمال', MATERIALS: 'مواد ومستلزمات', EQUIPMENT: 'معدات وأدوات', EQUIPMENT_MAINTENANCE: 'صيانة المعدات',
  FUEL_TRANSPORT: 'وقود ومواصلات', MARKETING: 'تسويق وإعلانات', TELECOM: 'اتصالات وإنترنت', RENT_LICENSES: 'إيجارات وتراخيص',
  ADMIN: 'مصروفات إدارية', PROJECT: 'مصروفات المشاريع', OTHER: 'مصروفات أخرى', REFUND: 'استرداد لعميل',
};
const INV_STATUS: Record<string, [string, 'neutral' | 'brand' | 'sand' | 'danger' | 'success' | 'dark']> = {
  DRAFT: ['مسودة', 'neutral'], ISSUED: ['صادرة — غير مدفوعة', 'sand'], PARTIAL: ['مدفوعة جزئيًا', 'brand'], PAID: ['مدفوعة', 'success'], CANCELLED: ['ملغاة', 'danger'],
};
const ENTRY_STATUS: Record<string, [string, 'neutral' | 'brand' | 'sand' | 'danger' | 'success' | 'dark']> = {
  PENDING: ['بانتظار الاعتماد', 'sand'], APPROVED: ['معتمد', 'success'], REJECTED: ['مرفوض', 'danger'], REVERSED: ['معكوس', 'danger'],
};
const METHODS: Record<string, string> = { CASH: 'نقدًا', BANK_TRANSFER: 'تحويل بنكي', CLIQ: 'CliQ', CARD: 'بطاقة', OTHER: 'أخرى' };

type Account = { id: string; name: string; kind: 'CASH' | 'BANK'; bankName: string; iban: string; openingBalance: number; balance: number; active: boolean };
type Item = { description: string; qty: number; unitPrice: number };
type InvoiceRow = {
  id: string; number: string | null; status: string; kind: string; kindLabel: string; issueDate: string | null; dueDate: string | null; createdAt: string;
  customer: { id: string; name: string; phone: string }; total: number; paid: number; credited: number; balance: number; projectId: string | null;
};
type Receipt = { id: string; number: string; amount: number; method: string; reference: string; receivedAt: string; advance: boolean; status: string; note: string; reverseReason: string | null; customer?: { id: string; name: string }; invoice?: { id: string; number: string | null } | null; account: { name: string }; recordedById: string };
type Voucher = { id: string; number: string; category: string; categoryLabel: string; amount: number; date: string; description: string; reference: string; status: string; recurring: boolean; rejectReason: string | null; reverseReason: string | null; account: { name: string }; project: { id: string; code: string } | null; supplier: { name: string } | null; createdById: string; payrollRunId: string | null };

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const codeOf = (e: unknown) => (e instanceof ApiError ? (e.details as { code?: string } | undefined)?.code : undefined);

/** يعيد المحاولة بعد تأكيد المستخدم عند تحذير قابل للتجاوز (تجاوز قيمة المشروع، رصيد غير كافٍ، مرجع مكرر) */
async function withConfirm<T>(fn: (force: boolean) => Promise<T>, codes: string[]): Promise<T> {
  try {
    return await fn(false);
  } catch (e) {
    if (codes.includes(codeOf(e) ?? '') && window.confirm(`${(e as Error).message}\n\nهل تريد المتابعة رغم ذلك؟ سيُسجل ذلك في سجل التدقيق.`)) return fn(true);
    throw e;
  }
}

function useFin() {
  const { admin } = useAdmin();
  return { canCreate: hasPerm(admin, 'finance.create'), canApprove: hasPerm(admin, 'finance.approve'), canExport: hasPerm(admin, 'data.export'), me: admin?.id };
}
const useAccounts = () => useAdminQuery(() => api.get<Account[]>('/admin/accounting/accounts'), [], { keep: true });

function FinNav() {
  const tabs = [['/admin/accounting', 'الملخص المالي'], ['/admin/accounting/invoices', 'الفواتير'], ['/admin/accounting/receipts', 'سندات القبض'], ['/admin/accounting/vouchers', 'المصروفات وسندات الصرف'], ['/admin/accounting/accounts', 'الصناديق والبنوك']];
  const path = window.location.pathname.replace(/\/$/, '');
  return (
    <nav className="mb-5 flex flex-wrap gap-1.5 border-b border-line pb-3" aria-label="أقسام المالية">
      {tabs.map(([to, l]) => (
        <Link key={to} to={to} className={cx('rounded-lg px-3 py-1.5 text-sm', path === to ? 'bg-ink text-white' : 'text-muted hover:bg-subtle')}>{l}</Link>
      ))}
    </nav>
  );
}

// ───────────── الملخص والتقارير ─────────────

type Summary = {
  revenue: number; expenses: number; profit: number; collected: number; paidOut: number; netCash: number; receivablesTotal: number; advances: number; payroll: number;
  revenueByKind: { key: string; label: string; amount: number }[];
  expensesByCategory: { key: string; label: string; amount: number; budget: number | null }[];
  months: { month: string; revenue: number; expenses: number; profit: number; collected: number; paidOut: number }[];
  receivables: { id: string; number: string | null; customer: { id: string; name: string }; balance: number; days: number }[];
  aging: { current: number; d30: number; d60: number; d90: number };
  note: string;
};

function Bar({ value, max, tone = 'bg-primary' }: { value: number; max: number; tone?: string }) {
  return <div className="h-2 overflow-hidden rounded-full bg-subtle"><div className={cx('h-full', tone)} style={{ width: `${max > 0 ? Math.min(100, (Math.abs(value) / max) * 100) : 0}%` }} /></div>;
}

/** الملخص المالي: الربح المحاسبي، التدفق النقدي، الذمم، والتصنيفات والموازنة */
export default function AccountingOverview() {
  useDocumentTitle('المالية');
  const [range, setRange] = useState({ from: '', to: '' });
  const q = useAdminQuery(() => api.get<Summary>('/admin/accounting/reports/summary', { from: range.from || undefined, to: range.to || undefined }), [range.from, range.to], { keep: true });
  const f = useFin();
  const [budget, setBudget] = useState(false);
  const s = q.data;
  const maxRev = Math.max(1, ...(s?.revenueByKind.map((x) => x.amount) ?? [1]));
  const maxExp = Math.max(1, ...(s?.expensesByCategory.map((x) => Math.max(x.amount, x.budget ?? 0)) ?? [1]));
  const maxMonth = Math.max(1, ...(s?.months.flatMap((m) => [m.revenue, m.expenses]) ?? [1]));
  return (
    <AdminPage
      title="المالية"
      description="الربح المحاسبي منفصل عن التدفق النقدي والمبالغ المستحقة — وعروض الأسعار لا تُحتسب إيرادًا"
      actions={f.canExport && (
        <>
          <ButtonA size="sm" variant="outline" href={api.url('/admin/accounting/export/invoices')} download>الفواتير CSV</ButtonA>
          <ButtonA size="sm" variant="outline" href={api.url('/admin/accounting/export/receipts')} download>المقبوضات CSV</ButtonA>
          <ButtonA size="sm" variant="outline" href={api.url('/admin/accounting/export/vouchers')} download>المصروفات CSV</ButtonA>
        </>
      )}
    >
      <FinNav />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Input label="من" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <Input label="إلى" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <span className="pb-3 text-xs text-muted">الافتراضي: آخر 12 شهرًا</span>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !s ? <SkeletonRows rows={6} /> : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="الإيرادات (فواتير صادرة)" value={formatJOD(s.revenue)} tone="brand" />
            <StatTile label="المصروفات المعتمدة" value={formatJOD(s.expenses)} tone="sand" />
            <StatTile label="الربح / الخسارة" value={<span className={s.profit < 0 ? 'text-danger' : ''}>{formatJOD(s.profit)}</span>} sub="ربح محاسبي" />
            <StatTile label="صافي التدفق النقدي" value={formatJOD(s.netCash)} sub={`محصل ${formatJOD(s.collected)} · مدفوع ${formatJOD(s.paidOut)}`} />
            <StatTile label="الذمم المستحقة" value={formatJOD(s.receivablesTotal)} tone="warn" />
            <StatTile label="دفعات مقدمة غير مخصصة" value={formatJOD(s.advances)} />
            <StatTile label="الرواتب والأجور" value={formatJOD(s.payroll)} />
          </div>

          <Panel title="الأشهر: الإيرادات والمصروفات والتدفق">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-muted"><tr><th className="py-2 text-start">الشهر</th><th className="text-start">الإيرادات</th><th className="text-start">المصروفات</th><th className="text-start">الربح</th><th className="text-start">المحصل</th><th className="text-start">المدفوع</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {s.months.map((m) => (
                    <tr key={m.month}>
                      <td className="ltr py-2 text-start">{m.month}</td>
                      <td><div className="w-28"><Bar value={m.revenue} max={maxMonth} /></div>{formatJOD(m.revenue)}</td>
                      <td><div className="w-28"><Bar value={m.expenses} max={maxMonth} tone="bg-sand-500" /></div>{formatJOD(m.expenses)}</td>
                      <td className={cx('tabular-nums', m.profit < 0 && 'text-danger')}>{formatJOD(m.profit)}</td>
                      <td className="tabular-nums">{formatJOD(m.collected)}</td>
                      <td className="tabular-nums">{formatJOD(m.paidOut)}</td>
                    </tr>
                  ))}
                  {!s.months.length && <tr><td colSpan={6} className="py-4 text-center text-muted">لا توجد حركات في الفترة.</td></tr>}
                </tbody>
              </table>
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="الإيرادات حسب النوع">
              <ul className="space-y-2 text-sm">
                {s.revenueByKind.map((r) => <li key={r.key}><div className="flex justify-between"><span>{r.label}</span><b className="tabular-nums">{formatJOD(r.amount)}</b></div><Bar value={r.amount} max={maxRev} /></li>)}
              </ul>
            </Panel>
            <Panel title="المصروفات حسب التصنيف مقابل الموازنة" actions={f.canApprove && <Button size="sm" variant="outline" onClick={() => setBudget(true)}>الموازنة</Button>}>
              <ul className="space-y-2 text-sm">
                {s.expensesByCategory.filter((x) => x.amount > 0 || x.budget).map((x) => (
                  <li key={x.key}>
                    <div className="flex justify-between"><span>{x.label}</span><span className="tabular-nums"><b className={cx(x.budget != null && x.amount > x.budget && 'text-danger')}>{formatJOD(x.amount)}</b>{x.budget != null && <span className="text-muted"> / {formatJOD(x.budget)}</span>}</span></div>
                    <Bar value={x.amount} max={maxExp} tone={x.budget != null && x.amount > x.budget ? 'bg-danger' : 'bg-sand-500'} />
                  </li>
                ))}
                {!s.expensesByCategory.some((x) => x.amount > 0) && <li className="text-muted">لا توجد مصروفات معتمدة.</li>}
              </ul>
            </Panel>
          </div>

          <Panel title="الذمم المستحقة وأعمار الديون">
            <div className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {([['غير متأخرة', s.aging.current], ['1–30 يومًا', s.aging.d30], ['31–60 يومًا', s.aging.d60], ['أكثر من 60', s.aging.d90]] as const).map(([l, v]) => (
                <div key={l} className="rounded-lg bg-subtle p-2"><p className="text-xs text-muted">{l}</p><b className="tabular-nums">{formatJOD(v)}</b></div>
              ))}
            </div>
            <ul className="divide-y divide-line text-sm">
              {s.receivables.map((r) => (
                <li key={r.id} className="flex justify-between py-2">
                  <Link to={`/admin/accounting/invoices/${r.id}`} className="hover:underline"><span className="ltr">{r.number}</span> — {r.customer.name}</Link>
                  <span className={cx('tabular-nums', r.days > 30 && 'text-danger')}>{formatJOD(r.balance)}{r.days > 0 && ` · متأخرة ${r.days} يوم`}</span>
                </li>
              ))}
            </ul>
          </Panel>
          <p className="text-xs text-muted">{s.note}</p>
        </div>
      )}
      {budget && <BudgetModal onClose={() => setBudget(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

function BudgetModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const q = useAdminQuery(() => api.get<Record<string, number>>('/admin/accounting/budget'), []);
  const m = useMutation();
  const [v, setV] = useState<Record<string, string> | null>(null);
  const vals = v ?? Object.fromEntries(Object.keys(EXPENSE_CATS).filter((k) => k !== 'REFUND').map((k) => [k, q.data?.[k] != null ? String(q.data[k]) : '']));
  return (
    <Modal open onClose={onClose} title="الموازنة الشهرية لكل تصنيف" footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => {
      const body = Object.fromEntries(Object.entries(vals).filter(([, x]) => x !== '').map(([k, x]) => [k, Number(x)]));
      if (await m.run('b', () => api.put('/admin/accounting/budget', body), 'حُفظت الموازنة')) { onDone(); onClose(); }
    }}>حفظ</Button></>}>
      {!q.data ? <SkeletonRows rows={4} /> : (
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(vals).map(([k, x]) => <Input key={k} label={EXPENSE_CATS[k]} type="number" min={0} value={x} onChange={(e) => setV({ ...vals, [k]: e.target.value })} optional />)}
        </div>
      )}
    </Modal>
  );
}

// ───────────── الفواتير ─────────────

export function Invoices() {
  useDocumentTitle('الفواتير');
  const [params] = useSearchParams();
  const [filter, setFilter] = useState({ status: params.get('status') ?? '', q: '' });
  const q = useAdminQuery(() => api.get<InvoiceRow[]>('/admin/accounting/invoices', { status: filter.status || undefined, q: filter.q || undefined, projectId: params.get('projectId') || undefined }), [filter.status, filter.q], { keep: true });
  const f = useFin();
  const [create, setCreate] = useState(Boolean(params.get('projectId') || params.get('quoteId')));
  return (
    <AdminPage title="الفواتير" description="الفاتورة منفصلة عن عرض السعر — تأخذ رقمها عند الإصدار ولا تُعدل بعده" actions={f.canCreate && <Button size="sm" onClick={() => setCreate(true)}><Icon name="plus" className="h-4 w-4" /> فاتورة</Button>}>
      <FinNav />
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="رقم الفاتورة أو اسم العميل" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
        <select className="input max-w-[200px]" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} aria-label="الحالة">
          <option value="">كل الحالات</option>
          {Object.entries(INV_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد فواتير.</li>}
          {q.data.map((i) => (
            <li key={i.id}>
              <Link to={`/admin/accounting/invoices/${i.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                <span>
                  <b className="ltr">{i.number ?? 'مسودة'}</b> — {i.customer.name}
                  <span className="block text-sm text-muted">{i.kindLabel} · {formatDate(i.issueDate ?? i.createdAt)}</span>
                </span>
                <span className="flex items-center gap-2 tabular-nums">
                  <span className="text-sm">{formatJOD(i.total)}{i.status !== 'DRAFT' && i.status !== 'CANCELLED' && i.balance > 0 && <span className="text-danger"> · متبقي {formatJOD(i.balance)}</span>}</span>
                  <Tag tone={INV_STATUS[i.status][1]}>{INV_STATUS[i.status][0]}</Tag>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {create && <InvoiceModal projectId={params.get('projectId')} quoteId={params.get('quoteId')} onClose={() => setCreate(false)} />}
    </AdminPage>
  );
}

type Prefill = { customerId: string | null; propertyId: string | null; projectId: string | null; serviceRequestId: string | null; quoteId: string | null; kind: string; items: Item[]; discount: number; taxPercent: number; alreadyInvoiced: number; contractValue: number | null };
type InvoiceDetailT = InvoiceRow & {
  items: Item[]; subtotal: number; discount: number; taxPercent: number; tax: number; notes: string; cancelReason: string | null; createdById: string; issuedById: string | null;
  propertyId: string | null; quoteId: string | null; serviceRequestId: string | null;
  receipts: Receipt[]; credits: { id: string; number: string; amount: number; reason: string; status: string; createdById: string; createdAt: string }[];
  vouchers: { id: string; number: string; amount: number; category: string; status: string }[];
  property: { id: string; code: string; title: string; address: string } | null; project: { id: string; code: string; title: string } | null;
  users: Record<string, string>;
};

function InvoiceModal({ inv, projectId, quoteId, onClose, onDone }: { inv?: InvoiceDetailT; projectId?: string | null; quoteId?: string | null; onClose: () => void; onDone?: () => void }) {
  const navigate = useNavigate();
  const m = useMutation();
  const pre = useAdminQuery(() => (projectId || quoteId ? api.get<Prefill>('/admin/accounting/invoices/prefill', { projectId: projectId ?? undefined, quoteId: quoteId ?? undefined }) : Promise.resolve(null)), [projectId, quoteId]);
  const [customer, setCustomer] = useState<PickedCustomer | null>(inv ? { id: inv.customer.id, name: inv.customer.name, phone: inv.customer.phone, companyName: null } : null);
  const [v, setV] = useState<{ kind: string; items: { description: string; qty: string; unitPrice: string }[]; discount: string; taxPercent: string; dueDate: string; notes: string } | null>(
    inv ? { kind: inv.kind, items: inv.items.map((i) => ({ description: i.description, qty: String(i.qty), unitPrice: String(i.unitPrice) })), discount: String(inv.discount), taxPercent: String(inv.taxPercent), dueDate: inv.dueDate?.slice(0, 10) ?? '', notes: inv.notes } : null,
  );
  const p = pre.data;
  const form = v ?? {
    kind: p?.kind ?? 'INSPECTION',
    items: p?.items.length ? p.items.map((i) => ({ description: i.description, qty: String(i.qty), unitPrice: String(i.unitPrice) })) : [{ description: '', qty: '1', unitPrice: '' }],
    discount: String(p?.discount ?? 0), taxPercent: String(p?.taxPercent ?? 0), dueDate: '', notes: '',
  };
  const set = (patch: Partial<typeof form>) => setV({ ...form, ...patch });
  const subtotal = form.items.reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.unitPrice) || 0), 0);
  const tax = ((subtotal - (Number(form.discount) || 0)) * (Number(form.taxPercent) || 0)) / 100;
  const total = subtotal - (Number(form.discount) || 0) + tax;
  const customerId = customer?.id ?? p?.customerId ?? null;
  const save = async () => {
    const body = {
      customerId, kind: form.kind, items: form.items.filter((i) => i.description.trim()).map((i) => ({ description: i.description, qty: Number(i.qty), unitPrice: Number(i.unitPrice) })),
      discount: Number(form.discount) || 0, taxPercent: Number(form.taxPercent) || 0, dueDate: form.dueDate || null, notes: form.notes,
      projectId: inv?.projectId ?? p?.projectId ?? null, propertyId: inv?.propertyId ?? p?.propertyId ?? null, serviceRequestId: inv?.serviceRequestId ?? p?.serviceRequestId ?? null, quoteId: inv?.quoteId ?? p?.quoteId ?? null,
    };
    const r = await m.run('s', () => (inv ? api.put<{ id: string }>(`/admin/accounting/invoices/${inv.id}`, body) : api.post<{ id: string }>('/admin/accounting/invoices', body)), 'حُفظت المسودة');
    if (r) { onDone?.(); onClose(); if (!inv) navigate(`/admin/accounting/invoices/${r.id}`); }
  };
  if ((projectId || quoteId) && !pre.data && !pre.error) return <Modal open onClose={onClose} title="فاتورة جديدة"><SkeletonRows rows={3} /></Modal>;
  return (
    <Modal open size="lg" onClose={onClose} title={inv ? 'تعديل المسودة' : 'فاتورة جديدة (مسودة)'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={save}>حفظ المسودة</Button></>}>
      <div className="space-y-3">
        {p?.contractValue != null && <p className="rounded-lg bg-subtle p-2 text-sm">قيمة العقد {formatJOD(p.contractValue)} · فُوتر سابقًا {formatJOD(p.alreadyInvoiced)} · المتبقي للفوترة {formatJOD(p.contractValue - p.alreadyInvoiced)}</p>}
        {p?.customerId && !inv ? <p className="text-sm">العميل مرتبط بالمشروع/العرض.</p> : <CustomerPicker label="العميل" value={customer} onChange={setCustomer} error={m.fieldErrors.customerId} />}
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="نوع الإيراد" value={form.kind} onChange={(e) => set({ kind: e.target.value })}>{Object.entries(REVENUE_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
          <Input label="تاريخ الاستحقاق" type="date" value={form.dueDate} onChange={(e) => set({ dueDate: e.target.value })} optional />
        </div>
        <div className="space-y-2">
          <p className="label">البنود</p>
          {form.items.map((it, i) => (
            <div key={i} className="grid grid-cols-[1fr_70px_100px_auto] gap-2">
              <input className="input" placeholder="الوصف" value={it.description} onChange={(e) => set({ items: form.items.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
              <input className="input" type="number" min={0} placeholder="الكمية" aria-label="الكمية" value={it.qty} onChange={(e) => set({ items: form.items.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)) })} />
              <input className="input" type="number" min={0} placeholder="السعر" aria-label="سعر الوحدة" value={it.unitPrice} onChange={(e) => set({ items: form.items.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)) })} />
              <button type="button" className="px-2 text-muted hover:text-danger" aria-label="حذف البند" onClick={() => set({ items: form.items.filter((_, j) => j !== i) })}><Icon name="trash" className="h-4 w-4" /></button>
            </div>
          ))}
          <Button size="sm" variant="ghost" onClick={() => set({ items: [...form.items, { description: '', qty: '1', unitPrice: '' }] })}>+ بند</Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Input label="الخصم (د.أ)" type="number" min={0} value={form.discount} onChange={(e) => set({ discount: e.target.value })} error={m.fieldErrors.discount} />
          <Input label="الضريبة %" type="number" min={0} max={100} value={form.taxPercent} onChange={(e) => set({ taxPercent: e.target.value })} />
          <div className="rounded-lg bg-subtle p-3 text-sm"><p>الضريبة: {formatJOD(tax)}</p><p className="font-bold">الإجمالي: {formatJOD(total)}</p></div>
        </div>
        <Textarea label="ملاحظات" rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} optional />
        {m.error && <p className="text-sm text-danger">{m.error}</p>}
      </div>
    </Modal>
  );
}

export function InvoiceDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const q = useAdminQuery(() => api.get<InvoiceDetailT>(`/admin/accounting/invoices/${id}`), [id]);
  const f = useFin();
  const m = useMutation();
  const [edit, setEdit] = useState(false);
  const [pay, setPay] = useState(false);
  const [credit, setCredit] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [reverse, setReverse] = useState<Receipt | null>(null);
  useDocumentTitle(q.data?.number ?? 'فاتورة');
  if (q.error) return <AdminPage title="فاتورة"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  const i = q.data;
  if (!i) return <AdminPage title="فاتورة"><DetailSkeleton /></AdminPage>;
  const payable = i.status === 'ISSUED' || i.status === 'PARTIAL';
  return (
    <AdminPage
      title={i.number ? `فاتورة ${i.number}` : 'مسودة فاتورة'}
      back={{ to: '/admin/accounting/invoices', label: 'الفواتير' }}
      meta={<><Tag tone={INV_STATUS[i.status][1]}>{INV_STATUS[i.status][0]}</Tag><Tag>{i.kindLabel}</Tag></>}
      actions={
        <>
          {i.status === 'DRAFT' && f.canCreate && (
            <>
              <Button size="sm" variant="outline" onClick={() => setEdit(true)}>تعديل</Button>
              <Button size="sm" variant="ghost" className="text-danger" loading={m.pending === 'del'} onClick={async () => { if (window.confirm('حذف المسودة؟') && (await m.run('del', () => api.del(`/admin/accounting/invoices/${i.id}`), 'حُذفت المسودة'))) navigate('/admin/accounting/invoices'); }}>حذف المسودة</Button>
              <Button size="sm" loading={m.pending === 'iss'} onClick={async () => { if (window.confirm('بعد الإصدار تأخذ الفاتورة رقمًا ولا تُعدل قيمتها. متابعة؟') && (await m.run('iss', () => withConfirm((allowOver) => api.post(`/admin/accounting/invoices/${i.id}/issue`, { allowOver }), ['OVER_CONTRACT']), 'صدرت الفاتورة'))) q.reload(); }}>إصدار</Button>
            </>
          )}
          {payable && f.canCreate && <Button size="sm" onClick={() => setPay(true)}>تسجيل دفعة</Button>}
          {payable && f.canCreate && <Button size="sm" variant="outline" onClick={() => setCredit(true)}>تسوية / خصم</Button>}
          {i.status !== 'DRAFT' && i.status !== 'CANCELLED' && f.canApprove && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setCancel(true)}>إلغاء</Button>}
          {i.number && <ButtonLink size="sm" variant="ghost" to={`/admin/accounting/invoices/${i.id}/print`}><Icon name="printer" className="h-4 w-4" /> طباعة</ButtonLink>}
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="البنود" bodyClassName="p-0">
            <table className="w-full text-sm">
              <thead className="bg-subtle text-muted"><tr><th className="p-2 text-start">الوصف</th><th className="p-2 text-start">الكمية</th><th className="p-2 text-start">السعر</th><th className="p-2 text-start">المجموع</th></tr></thead>
              <tbody className="divide-y divide-line">{i.items.map((it, k) => <tr key={k}><td className="p-2">{it.description}</td><td className="p-2 tabular-nums">{it.qty}</td><td className="p-2 tabular-nums">{formatJOD(it.unitPrice)}</td><td className="p-2 tabular-nums">{formatJOD(it.qty * it.unitPrice)}</td></tr>)}</tbody>
            </table>
            <dl className="space-y-1 border-t border-line p-4 text-sm">
              <div className="flex justify-between"><dt>المجموع</dt><dd className="tabular-nums">{formatJOD(i.subtotal)}</dd></div>
              {i.discount > 0 && <div className="flex justify-between"><dt>الخصم</dt><dd className="tabular-nums">− {formatJOD(i.discount)}</dd></div>}
              {i.tax > 0 && <div className="flex justify-between"><dt>الضريبة {i.taxPercent}%</dt><dd className="tabular-nums">{formatJOD(i.tax)}</dd></div>}
              <div className="flex justify-between text-base font-bold"><dt>الإجمالي</dt><dd className="tabular-nums">{formatJOD(i.total)}</dd></div>
            </dl>
          </Panel>
          <Panel title="المقبوضات" bodyClassName="p-0">
            <ul className="divide-y divide-line text-sm">
              {!i.receipts.length && <li className="p-4 text-muted">لا توجد مقبوضات.</li>}
              {i.receipts.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <span className={cx(r.status === 'REVERSED' && 'line-through opacity-60')}>
                    <Link className="ltr hover:underline" to={`/admin/accounting/receipts/${r.id}/print`}>{r.number}</Link> · {formatDate(r.receivedAt)} · {METHODS[r.method]}{r.reference && <span className="ltr"> · {r.reference}</span>} · {r.account.name}
                    <span className="block text-xs text-muted">سجّله {i.users[r.recordedById] ?? '—'}{r.reverseReason && ` · عُكس: ${r.reverseReason}`}</span>
                  </span>
                  <span className="flex items-center gap-2"><b className="tabular-nums">{formatJOD(r.amount)}</b>{r.status === 'APPROVED' && f.canApprove && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setReverse(r)}>عكس</Button>}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {(i.credits.length > 0 || i.vouchers.length > 0) && (
            <Panel title="التسويات والاستردادات" bodyClassName="p-0">
              <ul className="divide-y divide-line text-sm">
                {i.credits.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <span><span className="ltr">{c.number}</span> — {c.reason} <Tag tone={ENTRY_STATUS[c.status][1]}>{ENTRY_STATUS[c.status][0]}</Tag></span>
                    <span className="flex items-center gap-1"><b className="tabular-nums">− {formatJOD(c.amount)}</b>
                      {c.status === 'PENDING' && f.canApprove && c.createdById !== f.me && (
                        <>
                          <Button size="sm" variant="ghost" onClick={async () => { if (await m.run('ca', () => api.post(`/admin/accounting/credit-notes/${c.id}/approve`), 'اعتُمدت التسوية')) q.reload(); }}>اعتماد</Button>
                          <Button size="sm" variant="ghost" className="text-danger" onClick={async () => { if (await m.run('cr', () => api.post(`/admin/accounting/credit-notes/${c.id}/reject`), 'رُفضت')) q.reload(); }}>رفض</Button>
                        </>
                      )}
                    </span>
                  </li>
                ))}
                {i.vouchers.map((v) => <li key={v.id} className="flex justify-between px-4 py-2"><span><span className="ltr">{v.number}</span> — {EXPENSE_CATS[v.category]} <Tag tone={ENTRY_STATUS[v.status][1]}>{ENTRY_STATUS[v.status][0]}</Tag></span><b className="tabular-nums">{formatJOD(v.amount)}</b></li>)}
              </ul>
            </Panel>
          )}
        </div>
        <div className="space-y-4">
          <Panel title="الرصيد">
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt>الإجمالي</dt><dd className="tabular-nums">{formatJOD(i.total)}</dd></div>
              <div className="flex justify-between"><dt>المحصل</dt><dd className="tabular-nums text-success">{formatJOD(i.paid)}</dd></div>
              {i.credited > 0 && <div className="flex justify-between"><dt>تسويات</dt><dd className="tabular-nums">{formatJOD(i.credited)}</dd></div>}
              <div className="flex justify-between text-base font-bold"><dt>المتبقي</dt><dd className={cx('tabular-nums', i.balance > 0 && i.status !== 'DRAFT' && 'text-danger')}>{formatJOD(i.status === 'CANCELLED' ? 0 : i.balance)}</dd></div>
            </dl>
          </Panel>
          <Panel title="الارتباطات">
            <ul className="space-y-1 text-sm">
              <li>العميل: <Link className="hover:underline" to={`/admin/customers/${i.customer.id}`}>{i.customer.name}</Link></li>
              {i.property && <li>العقار: <Link className="hover:underline" to={`/admin/properties/${i.property.id}`}>{i.property.title} <span className="ltr text-muted">{i.property.code}</span></Link></li>}
              {i.project && <li>المشروع: <Link className="hover:underline" to={`/admin/projects/${i.project.id}`}><span className="ltr">{i.project.code}</span> {i.project.title}</Link></li>}
              {i.serviceRequestId && <li><Link className="hover:underline" to={`/admin/service-requests/${i.serviceRequestId}`}>الطلب المرتبط</Link></li>}
              <li className="text-muted">أنشأها {i.users[i.createdById] ?? '—'}{i.issuedById && ` · أصدرها ${i.users[i.issuedById] ?? '—'}`}</li>
              {i.cancelReason && <li className="text-danger">سبب الإلغاء: {i.cancelReason}</li>}
            </ul>
          </Panel>
        </div>
      </div>
      {edit && <InvoiceModal inv={i} onClose={() => setEdit(false)} onDone={q.reload} />}
      {pay && <ReceiptModal customer={{ id: i.customer.id, name: i.customer.name }} invoice={{ id: i.id, number: i.number, balance: i.balance }} onClose={() => setPay(false)} onDone={q.reload} />}
      {credit && <ReasonModal title="تسوية / إشعار دائن" amount max={i.balance} hint="تخفض المتبقي على الفاتورة وتحتاج اعتمادًا من مستخدم آخر" onClose={() => setCredit(false)} onSubmit={(body) => api.post(`/admin/accounting/invoices/${i.id}/credit-notes`, body)} onDone={q.reload} />}
      {cancel && <ReasonModal title="إلغاء الفاتورة" hint="الإلغاء لا يحذف الفاتورة — تبقى برقمها مع السبب في السجل" onClose={() => setCancel(false)} onSubmit={(body) => api.post(`/admin/accounting/invoices/${i.id}/cancel`, body)} onDone={q.reload} />}
      {reverse && <ReasonModal title={`عكس السند ${reverse.number}`} hint="العكس لا يحذف السند — يبقى ظاهرًا مع السبب" onClose={() => setReverse(null)} onSubmit={(body) => api.post(`/admin/accounting/receipts/${reverse.id}/reverse`, body)} onDone={q.reload} />}
    </AdminPage>
  );
}

function ReasonModal({ title, hint, amount, max, onClose, onSubmit, onDone }: { title: string; hint?: string; amount?: boolean; max?: number; onClose: () => void; onSubmit: (b: { reason: string; amount?: number }) => Promise<unknown>; onDone: () => void }) {
  const m = useMutation();
  const [reason, setReason] = useState('');
  const [value, setValue] = useState('');
  return (
    <Modal open size="sm" onClose={onClose} title={title} footer={<><Button variant="outline" onClick={onClose}>تراجع</Button><Button loading={m.busy} onClick={async () => { if (await m.run('r', () => onSubmit({ reason, ...(amount ? { amount: Number(value) } : {}) }), 'تم')) { onDone(); onClose(); } }}>تأكيد</Button></>}>
      {hint && <p className="mb-2 text-sm text-muted">{hint}</p>}
      {amount && <Input label={`المبلغ${max != null ? ` (حتى ${formatJOD(max)})` : ''}`} type="number" min={0} value={value} onChange={(e) => setValue(e.target.value)} error={m.fieldErrors.amount} />}
      <Textarea label="السبب" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} error={m.fieldErrors.reason} />
    </Modal>
  );
}

// ───────────── سندات القبض ─────────────

function ReceiptModal({ customer: fixed, invoice, onClose, onDone }: { customer?: { id: string; name: string }; invoice?: { id: string; number: string | null; balance: number }; onClose: () => void; onDone: () => void }) {
  const accounts = useAccounts();
  const m = useMutation();
  const [key] = useState(uid);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [v, setV] = useState({ accountId: '', amount: invoice ? String(invoice.balance) : '', method: 'CASH', reference: '', receivedAt: new Date().toISOString().slice(0, 10), note: '' });
  const customerId = fixed?.id ?? customer?.id;
  return (
    <Modal open onClose={onClose} title={invoice ? `دفعة على ${invoice.number}` : 'سند قبض / دفعة مقدمة'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => {
      const body = { ...v, customerId, invoiceId: invoice?.id ?? null, amount: Number(v.amount), idempotencyKey: key, receivedAt: v.receivedAt };
      if (await m.run('p', () => withConfirm((confirmDuplicate) => api.post('/admin/accounting/receipts', { ...body, confirmDuplicate }), ['DUPLICATE_REFERENCE']), 'سُجل سند القبض')) { onDone(); onClose(); }
    }}>تسجيل</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {fixed ? <p className="sm:col-span-2">العميل: <b>{fixed.name}</b></p> : <div className="sm:col-span-2"><CustomerPicker label="العميل" value={customer} onChange={setCustomer} error={m.fieldErrors.customerId} /></div>}
        {!invoice && <p className="text-xs text-muted sm:col-span-2">بدون فاتورة تُسجل دفعةً مقدمة، وتُخصص لاحقًا لفاتورة.</p>}
        <Input label="المبلغ" type="number" min={0} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} error={m.fieldErrors.amount} hint={invoice ? `المتبقي ${formatJOD(invoice.balance)}` : undefined} />
        <Select label="إلى حساب" value={v.accountId} onChange={(e) => setV({ ...v, accountId: e.target.value })} error={m.fieldErrors.accountId}>
          <option value="">اختر</option>
          {accounts.data?.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
        <Select label="وسيلة الدفع" value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })}>{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Input label="رقم المرجع" dir="ltr" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} optional hint="رقم الحوالة/العملية" />
        <Input label="تاريخ التحصيل" type="date" value={v.receivedAt} onChange={(e) => setV({ ...v, receivedAt: e.target.value })} />
        <Input label="ملاحظة" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} optional />
      </div>
      {!accounts.data?.length && accounts.data && <p className="mt-2 text-sm text-danger">أضف صندوقًا أو حسابًا بنكيًا أولًا.</p>}
    </Modal>
  );
}

export function Receipts() {
  useDocumentTitle('سندات القبض');
  const q = useAdminQuery(() => api.get<Receipt[]>('/admin/accounting/receipts'), [], { keep: true });
  const invoices = useAdminQuery(() => api.get<InvoiceRow[]>('/admin/accounting/invoices'), [], { keep: true });
  const f = useFin();
  const m = useMutation();
  const [add, setAdd] = useState(false);
  const [alloc, setAlloc] = useState<Receipt | null>(null);
  const [reverse, setReverse] = useState<Receipt | null>(null);
  return (
    <AdminPage title="سندات القبض" description="كل تحصيل بوسيلته ومرجعه وتاريخه ومن سجّله — لا حذف، والتصحيح بالعكس" actions={f.canCreate && <Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> سند قبض</Button>}>
      <FinNav />
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد سندات.</li>}
          {q.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className={cx(r.status === 'REVERSED' && 'opacity-60')}>
                <Link to={`/admin/accounting/receipts/${r.id}/print`} className="ltr font-semibold hover:underline">{r.number}</Link> — {r.customer?.name}
                <span className="block text-muted">{formatDate(r.receivedAt)} · {METHODS[r.method]} · {r.account.name} · {r.invoice ? <Link className="ltr hover:underline" to={`/admin/accounting/invoices/${r.invoice.id}`}>{r.invoice.number}</Link> : 'دفعة مقدمة'}</span>
              </span>
              <span className="flex items-center gap-2">
                <b className="tabular-nums">{formatJOD(r.amount)}</b>
                {r.status === 'REVERSED' && <Tag tone="danger">معكوس</Tag>}
                {r.status === 'APPROVED' && r.advance && !r.invoice && f.canCreate && <Button size="sm" variant="ghost" onClick={() => setAlloc(r)}>تخصيص لفاتورة</Button>}
                {r.status === 'APPROVED' && f.canApprove && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setReverse(r)}>عكس</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {add && <ReceiptModal onClose={() => setAdd(false)} onDone={q.reload} />}
      {reverse && <ReasonModal title={`عكس السند ${reverse.number}`} onClose={() => setReverse(null)} onSubmit={(b) => api.post(`/admin/accounting/receipts/${reverse.id}/reverse`, b)} onDone={q.reload} />}
      {alloc && (
        <Modal open size="sm" onClose={() => setAlloc(null)} title={`تخصيص ${alloc.number}`}>
          <ul className="space-y-1">
            {invoices.data?.filter((i) => i.customer.id === alloc.customer?.id && (i.status === 'ISSUED' || i.status === 'PARTIAL')).map((i) => (
              <li key={i.id}><Button block variant="outline" loading={m.busy} onClick={async () => { if (await m.run('a', () => api.post(`/admin/accounting/receipts/${alloc.id}/allocate`, { invoiceId: i.id }), 'خُصصت الدفعة')) { setAlloc(null); q.reload(); invoices.reload(); } }}>{i.number} — متبقي {formatJOD(i.balance)}</Button></li>
            ))}
          </ul>
          {!invoices.data?.some((i) => i.customer.id === alloc.customer?.id && (i.status === 'ISSUED' || i.status === 'PARTIAL')) && <p className="text-sm text-muted">لا توجد فواتير مفتوحة لهذا العميل.</p>}
        </Modal>
      )}
    </AdminPage>
  );
}

// ───────────── سندات الصرف ─────────────

function VoucherModal({ v: edit, onClose, onDone }: { v?: Voucher; onClose: () => void; onDone: () => void }) {
  const accounts = useAccounts();
  const projects = useAdminQuery(() => api.get<{ id: string; code: string; title: string }[]>('/admin/projects').catch(() => []), []);
  const suppliers = useAdminQuery(() => api.get<{ id: string; name: string }[]>('/admin/inventory/suppliers').catch(() => []), []);
  const m = useMutation();
  const [key] = useState(uid);
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const invoices = useAdminQuery(() => (customer ? api.get<InvoiceRow[]>('/admin/accounting/invoices', { customerId: customer.id }) : Promise.resolve([] as InvoiceRow[])), [customer?.id]);
  const [v, setV] = useState({ category: edit?.category ?? 'OTHER', amount: edit ? String(edit.amount) : '', accountId: '', date: (edit?.date ?? new Date().toISOString()).slice(0, 10), description: edit?.description ?? '', reference: edit?.reference ?? '', projectId: edit?.project?.id ?? '', supplierId: '', invoiceId: '', recurring: edit?.recurring ?? false });
  return (
    <Modal open onClose={onClose} title={edit ? `تعديل ${edit.number}` : 'سند صرف / مصروف'} footer={<><Button variant="outline" onClick={onClose}>إلغاء</Button><Button loading={m.busy} onClick={async () => {
      const body = { ...v, amount: Number(v.amount), projectId: v.projectId || null, supplierId: v.supplierId || null, customerId: customer?.id ?? null, invoiceId: v.invoiceId || null, idempotencyKey: edit ? undefined : key };
      if (await m.run('v', () => (edit ? api.put(`/admin/accounting/vouchers/${edit.id}`, body) : api.post('/admin/accounting/vouchers', body)), 'سُجل السند — بانتظار الاعتماد')) { onDone(); onClose(); }
    }}>حفظ</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="التصنيف" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{Object.entries(EXPENSE_CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Input label="المبلغ" type="number" min={0} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} error={m.fieldErrors.amount} />
        <Select label="من حساب" value={v.accountId} onChange={(e) => setV({ ...v, accountId: e.target.value })} error={m.fieldErrors.accountId}>
          <option value="">اختر</option>
          {accounts.data?.filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name} — {formatJOD(a.balance)}</option>)}
        </Select>
        <Input label="التاريخ" type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
        <Textarea label="البيان / سبب الصرف" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} error={m.fieldErrors.description} wrapperClassName="sm:col-span-2" />
        <Input label="رقم المستند" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} optional />
        <Select label="المشروع" value={v.projectId} onChange={(e) => setV({ ...v, projectId: e.target.value })} error={m.fieldErrors.projectId}>
          <option value="">— غير مرتبط —</option>
          {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.title}</option>)}
        </Select>
        <Select label="المورد" value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })}>
          <option value="">—</option>
          {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        {v.category === 'REFUND' && (
          <>
            <div className="sm:col-span-2"><CustomerPicker label="العميل المسترد له" value={customer} onChange={setCustomer} error={m.fieldErrors.customerId} /></div>
            <Select label="الفاتورة" value={v.invoiceId} onChange={(e) => setV({ ...v, invoiceId: e.target.value })} error={m.fieldErrors.invoiceId}>
              <option value="">اختر</option>
              {invoices.data?.filter((i) => i.paid > 0).map((i) => <option key={i.id} value={i.id}>{i.number} — محصل {formatJOD(i.paid)}</option>)}
            </Select>
          </>
        )}
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={v.recurring} onChange={(e) => setV({ ...v, recurring: e.target.checked })} /> مصروف متكرر شهريًا (إيجار، اشتراك إنترنت…)</label>
      </div>
      {m.error && <p className="mt-2 text-sm text-danger">{m.error}</p>}
    </Modal>
  );
}

export function Vouchers() {
  useDocumentTitle('المصروفات وسندات الصرف');
  const [params] = useSearchParams();
  const [filter, setFilter] = useState({ status: params.get('status') ?? '', category: params.get('category') ?? '' });
  const q = useAdminQuery(() => api.get<Voucher[]>('/admin/accounting/vouchers', { status: filter.status || undefined, category: filter.category || undefined }), [filter.status, filter.category], { keep: true });
  const f = useFin();
  const m = useMutation();
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState<Voucher | null>(null);
  const [reject, setReject] = useState<Voucher | null>(null);
  const [reverse, setReverse] = useState<Voucher | null>(null);
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  return (
    <AdminPage
      title="المصروفات وسندات الصرف"
      description="يُنشأ السند ثم يعتمده مستخدم آخر يملك صلاحية الاعتماد — وكل سند مرتبط بمستند أو سبب"
      actions={f.canCreate && (
        <>
          <span className="flex items-center gap-1"><input className="input h-9 w-36" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="شهر المتكررة" /><Button size="sm" variant="outline" loading={m.pending === 'rec'} onClick={async () => { const r = await m.run('rec', () => api.post<{ created: number }>('/admin/accounting/vouchers/recurring/run', { period })); if (r) { window.alert(`أُنشئ ${r.created} سند متكرر بانتظار الاعتماد`); q.reload(); } }}>توليد المتكررة</Button></span>
          <Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> سند صرف</Button>
        </>
      )}
    >
      <FinNav />
      <div className="mb-4 flex flex-wrap gap-2">
        <select className="input max-w-[200px]" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} aria-label="الحالة"><option value="">كل الحالات</option>{Object.entries(ENTRY_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <select className="input max-w-[220px]" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value })} aria-label="التصنيف"><option value="">كل التصنيفات</option>{Object.entries(EXPENSE_CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      {q.error ? <ErrorState message={q.error.message} onRetry={q.retry} /> : !q.data ? <SkeletonRows rows={5} /> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
          {!q.data.length && <li className="p-6 text-center text-muted">لا توجد سندات.</li>}
          {q.data.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className={cx(v.status === 'REVERSED' && 'opacity-60')}>
                <b className="ltr">{v.number}</b> — {v.description}
                <span className="block text-muted">{v.categoryLabel} · {formatDate(v.date)} · {v.account.name}{v.project && ` · ${v.project.code}`}{v.supplier && ` · ${v.supplier.name}`}{v.recurring && ' · متكرر'}{v.rejectReason && ` · رُفض: ${v.rejectReason}`}{v.reverseReason && ` · عُكس: ${v.reverseReason}`}</span>
              </span>
              <span className="flex flex-wrap items-center gap-1.5">
                <b className="tabular-nums">{formatJOD(v.amount)}</b>
                <Tag tone={ENTRY_STATUS[v.status][1]}>{ENTRY_STATUS[v.status][0]}</Tag>
                {v.status === 'PENDING' && f.canCreate && <Button size="sm" variant="ghost" onClick={() => setEdit(v)}>تعديل</Button>}
                {v.status === 'PENDING' && f.canApprove && v.createdById !== f.me && (
                  <>
                    <Button size="sm" variant="ghost" loading={m.pending === `a-${v.id}`} onClick={async () => { if (await m.run(`a-${v.id}`, () => withConfirm((allowOverdraft) => api.post(`/admin/accounting/vouchers/${v.id}/approve`, { allowOverdraft }), ['INSUFFICIENT_FUNDS']), 'اعتُمد السند')) q.reload(); }}>اعتماد</Button>
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => setReject(v)}>رفض</Button>
                  </>
                )}
                {v.status === 'PENDING' && v.createdById === f.me && <span className="text-xs text-muted">يعتمده مستخدم آخر</span>}
                {v.status === 'APPROVED' && f.canApprove && !v.payrollRunId && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setReverse(v)}>عكس</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {add && <VoucherModal onClose={() => setAdd(false)} onDone={q.reload} />}
      {edit && <VoucherModal v={edit} onClose={() => setEdit(null)} onDone={q.reload} />}
      {reject && <ReasonModal title={`رفض ${reject.number}`} onClose={() => setReject(null)} onSubmit={(b) => api.post(`/admin/accounting/vouchers/${reject.id}/reject`, b)} onDone={q.reload} />}
      {reverse && <ReasonModal title={`عكس ${reverse.number}`} hint="العكس لا يحذف السند — يعيد المبلغ للحساب ويبقى السند ظاهرًا" onClose={() => setReverse(null)} onSubmit={(b) => api.post(`/admin/accounting/vouchers/${reverse.id}/reverse`, b)} onDone={q.reload} />}
    </AdminPage>
  );
}

// ───────────── الصناديق والحسابات ─────────────

export function Accounts() {
  useDocumentTitle('الصناديق والبنوك');
  const q = useAccounts();
  const f = useFin();
  const m = useMutation();
  const [add, setAdd] = useState(false);
  const [v, setV] = useState({ name: '', kind: 'CASH', bankName: '', iban: '', openingBalance: '' });
  return (
    <AdminPage title="الصناديق والحسابات البنكية" actions={f.canApprove && <Button size="sm" onClick={() => setAdd(true)}><Icon name="plus" className="h-4 w-4" /> حساب</Button>}>
      <FinNav />
      {!q.data ? <SkeletonRows rows={3} /> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!q.data.length && <p className="rounded-xl bg-subtle p-6 text-center text-muted sm:col-span-3">أضف الصندوق الرئيسي وحساباتك البنكية لتبدأ بتسجيل المقبوضات والمصروفات.</p>}
          {q.data.map((a) => (
            <div key={a.id} className={cx('rounded-xl border border-line bg-surface p-4', !a.active && 'opacity-60')}>
              <div className="flex items-start justify-between"><b>{a.name}</b><Tag>{a.kind === 'CASH' ? 'صندوق' : 'بنك'}</Tag></div>
              {a.kind === 'BANK' && <p className="ltr text-xs text-muted">{a.bankName} {a.iban}</p>}
              <p className="mt-3 text-2xl font-bold tabular-nums">{formatJOD(a.balance)}</p>
              <p className="text-xs text-muted">رصيد افتتاحي {formatJOD(a.openingBalance)}</p>
              {f.canApprove && <button type="button" className="mt-2 text-xs text-muted hover:underline" onClick={async () => { if (await m.run('t', () => api.patch(`/admin/accounting/accounts/${a.id}`, { active: !a.active }))) q.reload(); }}>{a.active ? 'إيقاف الحساب' : 'تفعيل الحساب'}</button>}
            </div>
          ))}
        </div>
      )}
      {add && (
        <Modal open onClose={() => setAdd(false)} title="حساب جديد" footer={<><Button variant="outline" onClick={() => setAdd(false)}>إلغاء</Button><Button loading={m.busy} onClick={async () => { if (await m.run('a', () => api.post('/admin/accounting/accounts', { ...v, openingBalance: Number(v.openingBalance) || 0 }), 'أُضيف الحساب')) { setAdd(false); q.reload(); } }}>حفظ</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={m.fieldErrors.name} placeholder="الصندوق الرئيسي" />
            <Select label="النوع" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}><option value="CASH">صندوق نقدي</option><option value="BANK">حساب بنكي</option></Select>
            {v.kind === 'BANK' && <><Input label="البنك" value={v.bankName} onChange={(e) => setV({ ...v, bankName: e.target.value })} /><Input label="IBAN" dir="ltr" value={v.iban} onChange={(e) => setV({ ...v, iban: e.target.value })} optional /></>}
            <Input label="الرصيد الافتتاحي" type="number" min={0} value={v.openingBalance} onChange={(e) => setV({ ...v, openingBalance: e.target.value })} hint="لا يُعدل لاحقًا — التصحيح بسند" />
          </div>
        </Modal>
      )}
    </AdminPage>
  );
}

// ───────────── الطباعة ─────────────

function PrintShell({ title, number, children }: { title: string; number: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-subtle p-4 print:bg-white print:p-0">
      <div className="mx-auto mb-4 flex max-w-[210mm] justify-end print:hidden"><Button onClick={() => window.print()}>طباعة / حفظ PDF</Button></div>
      <article className="print-doc mx-auto max-w-[210mm] bg-white p-10 text-[11pt] text-[#2b2b2d] shadow print:shadow-none" dir="rtl">
        <header className="flex items-center justify-between border-b-4 border-[#F4A62A] pb-4">
          <div className="flex items-center gap-3"><LogoMark className="h-12 w-auto" /><div><p className="text-lg font-bold">مجموعة فرجار</p><p className="text-xs text-[#6b6b70]">FARJAR Group · farjarcorp.online</p></div></div>
          <div className="text-end"><p className="text-xl font-bold">{title}</p><p className="ltr font-mono text-sm">{number}</p></div>
        </header>
        {children}
      </article>
    </div>
  );
}

export function InvoicePrint() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<InvoiceDetailT>(`/admin/accounting/invoices/${id}`), [id]);
  useDocumentTitle(q.data?.number ?? 'فاتورة');
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.retry} />;
  const i = q.data;
  if (!i) return <PageLoader />;
  return (
    <PrintShell title={i.status === 'CANCELLED' ? 'فاتورة (ملغاة)' : 'فاتورة'} number={i.number ?? 'مسودة'}>
      <div className="my-6 grid grid-cols-2 gap-4 text-sm">
        <div><p className="text-xs text-[#6b6b70]">العميل</p><p className="font-bold">{i.customer.name}</p><p className="ltr text-end">{i.customer.phone}</p>{i.property && <p>{i.property.title} — {i.property.address}</p>}</div>
        <div className="text-end"><p>تاريخ الإصدار: {formatDate(i.issueDate ?? i.createdAt)}</p>{i.dueDate && <p>الاستحقاق: {formatDate(i.dueDate)}</p>}<p>النوع: {i.kindLabel}</p>{i.project && <p className="ltr">{i.project.code}</p>}</div>
      </div>
      <table className="w-full border-collapse text-sm">
        <thead><tr className="bg-[#333335] text-white"><th className="p-2 text-start">الوصف</th><th className="p-2">الكمية</th><th className="p-2">السعر</th><th className="p-2">المجموع</th></tr></thead>
        <tbody>{i.items.map((it, k) => <tr key={k} className="border-b border-[#e5e5e5]"><td className="p-2">{it.description}</td><td className="p-2 text-center">{it.qty}</td><td className="p-2 text-center">{formatJOD(it.unitPrice)}</td><td className="p-2 text-center">{formatJOD(it.qty * it.unitPrice)}</td></tr>)}</tbody>
      </table>
      <div className="ms-auto mt-4 w-64 space-y-1 text-sm">
        <div className="flex justify-between"><span>المجموع</span><span>{formatJOD(i.subtotal)}</span></div>
        {i.discount > 0 && <div className="flex justify-between"><span>الخصم</span><span>− {formatJOD(i.discount)}</span></div>}
        {i.tax > 0 && <div className="flex justify-between"><span>الضريبة {i.taxPercent}%</span><span>{formatJOD(i.tax)}</span></div>}
        <div className="flex justify-between border-t-2 border-[#333335] pt-1 text-base font-bold"><span>الإجمالي</span><span>{formatJOD(i.total)}</span></div>
        <div className="flex justify-between"><span>المدفوع</span><span>{formatJOD(i.paid)}</span></div>
        {i.credited > 0 && <div className="flex justify-between"><span>تسويات</span><span>{formatJOD(i.credited)}</span></div>}
        <div className="flex justify-between font-bold text-[#c27c0e]"><span>المتبقي</span><span>{formatJOD(i.status === 'CANCELLED' ? 0 : i.balance)}</span></div>
      </div>
      {i.notes && <p className="mt-6 text-sm">ملاحظات: {i.notes}</p>}
      {i.cancelReason && <p className="mt-4 rounded border border-red-300 p-2 text-sm text-red-700">ملغاة: {i.cancelReason}</p>}
      <footer className="mt-12 border-t border-[#e5e5e5] pt-3 text-center text-xs text-[#6b6b70]">عرض السعر ليس فاتورة · هذه الفاتورة صادرة من نظام فرجار وتخضع لمراجعة المحاسب المختص</footer>
    </PrintShell>
  );
}

export function ReceiptPrint() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<Receipt & { customer: { name: string; phone: string }; recordedBy: string; invoice: { number: string | null; total: number } | null }>(`/admin/accounting/receipts/${id}`), [id]);
  useDocumentTitle(q.data?.number ?? 'سند قبض');
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.retry} />;
  const r = q.data;
  if (!r) return <PageLoader />;
  return (
    <PrintShell title={r.status === 'REVERSED' ? 'سند قبض (معكوس)' : 'سند قبض'} number={r.number}>
      <dl className="my-8 space-y-3 text-[12pt]">
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">استلمنا من</dt><dd className="font-bold">{r.customer.name}</dd></div>
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">مبلغ وقدره</dt><dd className="text-xl font-bold">{formatJOD(r.amount)}</dd></div>
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">وذلك عن</dt><dd>{r.invoice ? `الفاتورة ${r.invoice.number}` : 'دفعة مقدمة'}{r.note && ` — ${r.note}`}</dd></div>
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">طريقة الدفع</dt><dd>{METHODS[r.method]}{r.reference && <span className="ltr"> · {r.reference}</span>}</dd></div>
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">التاريخ</dt><dd>{formatDate(r.receivedAt)}</dd></div>
        <div className="flex gap-2"><dt className="w-40 text-[#6b6b70]">المستلم</dt><dd>{r.recordedBy}</dd></div>
      </dl>
      {r.reverseReason && <p className="rounded border border-red-300 p-2 text-sm text-red-700">معكوس: {r.reverseReason}</p>}
      <div className="mt-16 flex justify-between text-sm"><span>توقيع المستلم: ____________</span><span>الختم</span></div>
    </PrintShell>
  );
}
