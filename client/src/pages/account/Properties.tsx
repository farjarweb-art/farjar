import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Button, ButtonLink, EmptyState, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/Auth';
import { ApiError, api } from '../../lib/api';
import { formatDate, formatJOD } from '../../lib/format';
import { statusTone, type SrStatus } from '../../lib/siteServices';
import { useAsync, useDocumentTitle } from '../../lib/useAsync';

type Row = {
  id: string;
  code: string;
  title: string;
  type: string;
  area: string;
  address: string;
  lastVisitAt: string | null;
  relationLabel: string;
  canBook: boolean;
  _count: { serviceRequests: number };
};

const TYPES = ['شقة', 'منزل مستقل', 'فيلا', 'عمارة سكنية', 'محل تجاري', 'مكاتب', 'مستودع', 'مصنع'];
const RELATIONS: [string, string][] = [
  ['OWNER', 'مالك'],
  ['TENANT', 'مستأجر'],
  ['REPRESENTATIVE', 'ممثل عن المالك'],
  ['MANAGER', 'مدير عقار'],
  ['BOOKING_ONLY', 'مفوض بالحجز فقط'],
];

/** عقاراتي: لكل عقار ملف مستقل وسجل زيارات وتقارير */
export function PropertiesTab() {
  const q = useAsync(() => api.get<Row[]>('/account/properties'), [], 'account/properties');
  const [adding, setAdding] = useState(false);
  if (q.loading && !q.data) return <SkeletonRows rows={3} />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.reload} />;
  return (
    <div>
      <div className="mb-4 flex justify-end">
        <Button size="sm" onClick={() => setAdding(true)}>
          <Icon name="plus" className="h-4 w-4" /> إضافة عقار
        </Button>
      </div>
      {!q.data?.length ? (
        <EmptyState
          title="لا توجد عقارات بعد"
          description="أضف عقارك مرة واحدة، وتُحفظ فيه كل الزيارات والتقارير وعروض الأسعار لتعود لها في أي وقت."
          action={<Button onClick={() => setAdding(true)}>إضافة عقار</Button>}
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {q.data.map((p) => (
            <li key={p.id}>
              <Link to={`/account/properties/${p.id}`} className="block h-full rounded-2xl border border-line bg-surface p-4 transition-shadow hover:shadow-lift">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold">{p.title}</p>
                  <Tag>{p.relationLabel}</Tag>
                </div>
                <p className="mt-1 text-sm text-muted">{[p.type, p.area].filter(Boolean).join(' · ')}</p>
                <p className="mt-2 text-xs text-muted">
                  <span className="ltr">{p.code}</span> · {p._count.serviceRequests} زيارة
                  {p.lastVisitAt && ` · آخر زيارة ${formatDate(p.lastVisitAt)}`}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {adding && <AddProperty onClose={() => setAdding(false)} onDone={q.reload} />}
    </div>
  );
}

function AddProperty({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const [v, setV] = useState({ title: '', type: 'شقة', area: '', address: '', sizeSqm: '', floors: '', ageYears: '', notes: '', relation: 'OWNER' });
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const num = (s: string) => (s.trim() ? Number(s) : null);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    try {
      await api.post('/account/properties', { ...v, sizeSqm: num(v.sizeSqm), floors: num(v.floors), ageYears: num(v.ageYears) });
      toast('تمت إضافة العقار', 'success');
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        if (!Object.keys(err.fields).length) toast(err.message, 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="إضافة عقار"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button loading={busy} onClick={() => submit()}>حفظ</Button>
        </>
      }
    >
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Input label="اسم مختصر للعقار" value={v.title} onChange={set('title')} placeholder="شقتي في خلدا" optional />
        <Select label="نوع العقار" value={v.type} onChange={set('type')} error={fields.type}>
          {TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Input label="المنطقة" value={v.area} onChange={set('area')} error={fields.area} />
        <Input label="العنوان" value={v.address} onChange={set('address')} error={fields.address} />
        <Input label="المساحة (م²)" type="number" min={0} value={v.sizeSqm} onChange={set('sizeSqm')} optional />
        <Input label="عدد الطوابق" type="number" min={0} value={v.floors} onChange={set('floors')} optional />
        <Input label="عمر العقار (سنة)" type="number" min={0} value={v.ageYears} onChange={set('ageYears')} optional />
        <Select label="صفتك" value={v.relation} onChange={set('relation')}>
          {RELATIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={set('notes')} wrapperClassName="sm:col-span-2" optional />
      </form>
    </Modal>
  );
}

type Detail = {
  id: string;
  code: string;
  title: string;
  type: string;
  usage: string;
  area: string;
  address: string;
  sizeSqm: number | null;
  floors: number | null;
  ageYears: number | null;
  notes: string;
  relation: string;
  relationLabel: string;
  qrToken: string | null;
  canBook: boolean;
  canViewReports: boolean;
  canApproveQuotes: boolean;
  serviceRequests: {
    id: string;
    number: number;
    status: SrStatus;
    statusLabel: string;
    statusReason: string | null;
    scheduledAt: string;
    services: { name: string }[];
    total: number;
    finalTotal: number | null;
    report: { published: boolean } | null;
    quotes: { id: string; number: number; title: string; total: number; status: string }[];
  }[];
};

/** ملف العقار للعميل: البيانات والسجل الكامل للزيارات والتقارير والعروض */
export default function PropertyPage() {
  const { id = '' } = useParams();
  const q = useAsync(() => api.get<Detail>(`/account/properties/${id}`), [id], `account/property/${id}`);
  useDocumentTitle(q.data?.title ?? 'العقار');
  if (q.loading && !q.data) return <div className="container max-w-4xl py-10"><SkeletonRows rows={5} /></div>;
  if (q.error || !q.data) return <div className="container max-w-4xl py-10"><ErrorState message={q.error?.message ?? 'العقار غير موجود'} onRetry={q.reload} /></div>;
  const p = q.data;
  return (
    <div className="container max-w-4xl py-8 md:py-12">
      <Link to="/account?tab=properties" className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <Icon name="chevronRight" className="h-4 w-4 ltr:rotate-180" /> عقاراتي
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.5rem] md:text-[2rem]">{p.title}</h1>
          <p className="mt-1 text-sm text-muted">
            <span className="ltr">{p.code}</span> · {p.relationLabel}
          </p>
        </div>
        {p.canBook && (
          <ButtonLink to={`/book?property=${p.id}`}>
            <Icon name="calendar" className="h-4 w-4" /> احجز زيارة لهذا العقار
          </ButtonLink>
        )}
      </div>

      {p.qrToken && <PropertyQr token={p.qrToken} code={p.code} />}

      <section className="card mt-6 grid gap-x-6 gap-y-2 p-5 text-[15px] sm:grid-cols-2">
        {[
          ['النوع', p.type],
          ['المنطقة', p.area],
          ['العنوان', p.address],
          ['المساحة', p.sizeSqm != null ? `${p.sizeSqm} م²` : ''],
          ['الطوابق', p.floors != null ? String(p.floors) : ''],
          ['عمر العقار', p.ageYears != null ? `${p.ageYears} سنة` : ''],
        ]
          .filter(([, x]) => x)
          .map(([k, x]) => (
            <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-2">
              <dt className="text-muted">{k}</dt>
              <dd>{x}</dd>
            </div>
          ))}
      </section>

      <h2 className="mt-8 text-lg">سجل العقار</h2>
      {p.serviceRequests.length === 0 ? (
        <p className="mt-3 text-sm text-muted">لا توجد زيارات لهذا العقار بعد.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {p.serviceRequests.map((r) => (
            <li key={r.id} className="rounded-2xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <Link to={`/account/services/${r.id}`} className="font-semibold hover:underline">
                  {r.services.map((s) => s.name).join('، ')} <span className="ltr text-muted">#{r.number}</span>
                </Link>
                <Tag tone={statusTone(r.status)}>{r.statusLabel}</Tag>
              </div>
              <p className="mt-1 text-sm text-muted">
                {formatDate(r.scheduledAt, true)} · {formatJOD(r.finalTotal ?? r.total)}
                {r.statusReason && ` · ${r.statusReason}`}
              </p>
              <div className="mt-2 flex flex-wrap gap-2 text-sm">
                {r.report && <Tag tone="success">التقرير الفني متاح</Tag>}
                {r.quotes.map((x) => (
                  <Tag key={x.id} tone="sand">
                    عرض سعر #{x.number}: {formatJOD(x.total)}
                  </Tag>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!p.canViewReports && <p className="mt-4 text-sm text-muted">صلاحيتك على هذا العقار للحجز فقط — التقارير وعروض الأسعار تظهر للمالك أو المخوّل.</p>}
    </div>
  );
}

/** رمز QR على العقار: يفتح ملفه بعد تسجيل الدخول (للموظفين ملف الإدارة، وللعميل المرتبط ملفه) */
export function QrRedirect() {
  const { token = '' } = useParams();
  const { user, loading } = useAuth();
  const isStaff = Boolean(user && user.role !== 'CUSTOMER');
  // الموظف بصلاحية العقارات يفتح ملف الإدارة، والفني يفتح ملف العقار الميداني (لزياراته المسندة فقط)
  const fullAccess = Boolean(user && user.role !== 'CUSTOMER' && (user.role === 'ADMIN' || user.permissions.some((x) => x === 'properties.view' || x === 'properties.manage')));
  const q = useAsync(
    () => (user ? api.get<{ id: string; visitId?: string | null; checkedIn?: boolean; visitStatus?: string | null }>(!isStaff ? `/account/properties/by-qr/${token}` : fullAccess ? `/admin/properties/by-qr/${token}` : `/admin/field/by-qr/${token}`) : Promise.resolve(null)),
    [token, user?.id],
    `qr/${token}/${user?.id ?? ''}`,
  );
  if (loading) return <div className="container py-16"><SkeletonRows rows={2} /></div>;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(`/q/${token}`)}`} replace />;
  if (q.data) {
    // الفني: يفتح زيارته مباشرة (وإن سُجّل وصوله بالمسح يظهر له تأكيد)
    if (isStaff && !fullAccess && q.data.visitId) return <Navigate to={`/admin/field/${q.data.visitId}${q.data.checkedIn || q.data.visitStatus === 'VISIT_IN_PROGRESS' ? '?arrived=1' : ''}`} replace />;
    return <Navigate to={!isStaff ? `/account/properties/${q.data.id}` : fullAccess ? `/admin/properties/${q.data.id}` : `/admin/field/properties/${q.data.id}`} replace />;
  }
  if (q.error) {
    return (
      <div className="container max-w-lg py-16">
        <EmptyState title="لا يمكن فتح هذا العقار" description={isStaff ? "الرمز غير صالح أو تم تجديده، أو لا توجد لك زيارة مسندة في هذا العقار." : "الرمز غير صالح أو تم تجديده، أو العقار غير مرتبط بحسابك."} action={<ButtonLink to="/">الرئيسية</ButtonLink>} />
      </div>
    );
  }
  return <div className="container py-16"><SkeletonRows rows={2} /></div>;
}


/** رمز QR للعقار: يعرضه العميل للفني عند الزيارة ليفتح ملف العقار وزيارته مباشرة */
function PropertyQr({ token, code }: { token: string; code: string }) {
  const [img, setImg] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    QRCode.toDataURL(`${window.location.origin}/q/${token}`, { margin: 1, width: 480, errorCorrectionLevel: 'M', color: { dark: '#333335', light: '#ffffff' } }).then(setImg).catch(() => setImg(''));
  }, [token]);
  if (!img) return null;
  return (
    <section className="card mt-6 flex flex-wrap items-center gap-4 p-5">
      <button type="button" onClick={() => setOpen(true)} className="rounded-xl border border-line bg-white p-2" aria-label="تكبير رمز العقار">
        <img src={img} alt={`رمز QR للعقار ${code}`} className="h-28 w-28" />
      </button>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">رمز العقار</p>
        <p className="text-sm text-muted">اعرضه على فني فرجار عند الزيارة ليفتح ملف عقارك وزيارتك مباشرة. لا يكشف بياناتك لأي شخص آخر — يعمل فقط لفريق فرجار المسند لزيارتك.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => setOpen(true)}>عرض بحجم كبير</Button>
      </div>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={`رمز العقار ${code}`}>
          <img src={img} alt={`رمز QR للعقار ${code}`} className="mx-auto w-full max-w-sm rounded-lg bg-white p-2" />
        </Modal>
      )}
    </section>
  );
}
