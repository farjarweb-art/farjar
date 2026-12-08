import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { CustomerPicker, type PickedCustomer } from '../../components/admin/CustomerPicker';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, DefList, DetailSkeleton, Panel } from '../../components/admin/ui';
import { Button, buttonClass, Checkbox, ErrorState, Icon, Input, Modal, Select, Tag } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { displayPhone, formatDate, formatJOD } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';
import { PropertyForm, RELATION_LABEL } from './Properties';

type Contact = {
  id: string;
  relation: string;
  relationLabel: string;
  isPrimary: boolean;
  canBook: boolean;
  canViewReports: boolean;
  canApproveQuotes: boolean;
  revokedAt: string | null;
  customer: { id: string; name: string; phone: string; email: string | null };
};
type Visit = {
  id: string;
  number: number;
  status: string;
  statusReason: string | null;
  scheduledAt: string;
  services: { name: string }[];
  total: number;
  finalTotal: number | null;
  technician: { name: string } | null;
  report: { published: boolean } | null;
  quotes: { id: string; number: number; title: string; total: number; status: string }[];
};
type Detail = {
  id: string;
  code: string;
  title: string;
  type: string;
  usage: string;
  city: string;
  area: string;
  address: string;
  lat: number | null;
  lng: number | null;
  sizeSqm: number | null;
  floors: number | null;
  ageYears: number | null;
  ownerName: string;
  notes: string;
  status: 'ACTIVE' | 'ARCHIVED';
  qrToken: string;
  lastVisitAt: string | null;
  createdAt: string;
  contacts: Contact[];
  serviceRequests: Visit[];
  projects?: { id: string; code: string; title: string; status: string; createdAt: string; closedAt: string | null; warranties: { id: string; workType: string; endDate: string; status: string }[] }[];
  timeline: { at: string; kind: string; title: string; ref: string }[];
  statusLabels: Record<string, string>;
};

const KIND_ICON = { visit: 'calendar', report: 'file', quote: 'cash' } as const;

/** ملف العقار: البيانات، جهات الاتصال وصلاحياتها، السجل التاريخي، رمز QR */
export default function PropertyDetail() {
  const { id = '' } = useParams();
  const { admin } = useAdmin();
  const canEdit = hasPerm(admin, 'properties.manage');
  const q = useAdminQuery(() => api.get<Detail>(`/admin/properties/${id}`), [id]);
  useDocumentTitle(q.data ? `${q.data.code} — ${q.data.title}` : 'ملف العقار');
  const [edit, setEdit] = useState(false);
  const [archive, setArchive] = useState(false);
  const [contact, setContact] = useState(false);
  const [qr, setQr] = useState(false);
  const m = useMutation();

  if (q.error) return <AdminPage title="ملف العقار"><ErrorState message={q.error.message} onRetry={q.retry} /></AdminPage>;
  if (!q.data) return <AdminPage title="ملف العقار"><DetailSkeleton /></AdminPage>;
  const p = q.data;
  const active = p.contacts.filter((c) => !c.revokedAt);

  return (
    <AdminPage
      title={p.title}
      back={{ to: '/admin/properties', label: 'العقارات' }}
      meta={
        <>
          <Tag tone="dark"><span className="ltr">{p.code}</span></Tag>
          {p.status === 'ACTIVE' ? <Tag tone="success">نشط</Tag> : <Tag>مؤرشف</Tag>}
          <span className="text-sm text-muted">أُنشئ {formatDate(p.createdAt)}</span>
        </>
      }
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => setQr(true)}><Icon name="grid" className="h-4 w-4" /> رمز QR</Button>
          {canEdit && p.status === 'ACTIVE' && <Button size="sm" variant="outline" onClick={() => setEdit(true)}><Icon name="pen" className="h-4 w-4" /> تعديل</Button>}
          {canEdit && <Button size="sm" variant="ghost" onClick={() => setArchive(true)}>{p.status === 'ACTIVE' ? 'أرشفة' : 'إعادة تفعيل'}</Button>}
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="بيانات العقار">
            <DefList
              items={[
                ['النوع', p.type],
                p.usage && ['الاستخدام', p.usage],
                ['الموقع', [p.city, p.area].filter(Boolean).join(' — ') || '—'],
                p.address && ['العنوان', p.address],
                p.sizeSqm != null && ['المساحة', `${p.sizeSqm} م²`],
                p.floors != null && ['عدد الطوابق', String(p.floors)],
                p.ageYears != null && ['عمر العقار', `${p.ageYears} سنة`],
                p.ownerName && ['المالك المسجّل', p.ownerName],
                ['آخر زيارة', p.lastVisitAt ? formatDate(p.lastVisitAt) : '—'],
                p.lat != null && p.lng != null && [
                  'الخريطة',
                  <a className="text-brand-700 hover:underline dark:text-brand-300" href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer">فتح في خرائط Google</a>,
                ],
                p.notes && ['ملاحظات', <span className="whitespace-pre-line">{p.notes}</span>],
              ]}
            />
          </Panel>

          <Panel title={`الزيارات والتقارير (${p.serviceRequests.length})`} bodyClassName="p-0">
            {p.serviceRequests.length === 0 ? (
              <p className="p-5 text-sm text-muted">لا توجد زيارات لهذا العقار بعد.</p>
            ) : (
              <ul className="divide-y divide-line">
                {p.serviceRequests.map((r) => (
                  <li key={r.id}>
                    <Link to={`/admin/service-requests/${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/60">
                      <span className="min-w-0">
                        <span className="block font-semibold">
                          #{r.number} — {r.services.map((s) => s.name).join('، ')}
                        </span>
                        <span className="text-sm text-muted">
                          {formatDate(r.scheduledAt, true)} · {r.technician?.name ?? 'لم يُعيَّن فني'}
                          {r.statusReason && ` · السبب: ${r.statusReason}`}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-sm">
                        <Tag>{p.statusLabels[r.status] ?? r.status}</Tag>
                        {r.report?.published && <Tag tone="success">تقرير معتمد</Tag>}
                        {r.quotes.length > 0 && <Tag tone="sand">{r.quotes.length} عرض سعر</Tag>}
                        <span className="tabular-nums">{formatJOD(r.finalTotal ?? r.total)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {!!p.projects?.length && (
            <Panel title={`المشاريع والضمانات (${p.projects.length})`} bodyClassName="p-0">
              <ul className="divide-y divide-line text-sm">
                {p.projects.map((pr) => (
                  <li key={pr.id} className="px-4 py-3">
                    <Link to={`/admin/projects/${pr.id}`} className="font-semibold hover:underline"><span className="ltr">{pr.code}</span> — {pr.title}</Link>
                    <span className="block text-xs text-muted">
                      {formatDate(pr.createdAt)}
                      {pr.warranties.map((w) => ` · ضمان ${w.workType} حتى ${formatDate(w.endDate)}`).join('')}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <Panel title="السجل التاريخي">
            {p.timeline.length === 0 ? (
              <p className="text-sm text-muted">لا توجد أحداث بعد.</p>
            ) : (
              <ol className="relative space-y-3 border-s border-line ps-5">
                {p.timeline.map((e, i) => (
                  <li key={i} className="relative">
                    <span className="absolute -start-[29px] grid h-6 w-6 place-items-center rounded-full bg-subtle text-muted">
                      <Icon name={KIND_ICON[e.kind as keyof typeof KIND_ICON] ?? 'info'} className="h-3.5 w-3.5" />
                    </span>
                    <Link to={`/admin/service-requests/${e.ref}`} className="font-medium hover:underline">{e.title}</Link>
                    <span className="block text-xs text-muted">{formatDate(e.at, true)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <div className="space-y-4">
          <Panel title="جهات الاتصال والصلاحيات" actions={canEdit && <Button size="sm" variant="outline" onClick={() => setContact(true)}><Icon name="plus" className="h-4 w-4" /> إضافة</Button>}>
            {active.length === 0 ? (
              <p className="text-sm text-muted">لا توجد جهة اتصال مرتبطة.</p>
            ) : (
              <ul className="space-y-3">
                {active.map((c) => (
                  <li key={c.id} className="rounded-lg border border-line p-3">
                    <div className="flex items-start justify-between gap-2">
                      <Link to={`/admin/customers/${c.customer.id}`} className="font-semibold hover:underline">{c.customer.name}</Link>
                      <span className="flex gap-1">
                        {c.isPrimary && <Tag tone="brand">رئيسي</Tag>}
                        <Tag>{c.relationLabel}</Tag>
                      </span>
                    </div>
                    <p className="ltr mt-1 text-sm text-muted">{displayPhone(c.customer.phone)}</p>
                    <p className="mt-1 text-xs text-muted">
                      {[c.canBook && 'يحجز', c.canViewReports && 'يرى التقارير', c.canApproveQuotes && 'يوافق على العروض'].filter(Boolean).join(' · ') || 'بدون صلاحيات'}
                    </p>
                    {canEdit && (
                      <button
                        type="button"
                        className="mt-2 text-xs text-danger hover:underline"
                        onClick={async () => {
                          if (await m.run(`rv-${c.id}`, () => api.del(`/admin/properties/${p.id}/contacts/${c.id}`), 'تم سحب الصلاحية')) q.reload();
                        }}
                      >
                        سحب الصلاحية
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      {edit && (
        <PropertyForm
          id={p.id}
          initial={{
            title: p.title, type: p.type, usage: p.usage, city: p.city, area: p.area, address: p.address, ownerName: p.ownerName, notes: p.notes,
            sizeSqm: p.sizeSqm?.toString() ?? '', floors: p.floors?.toString() ?? '', ageYears: p.ageYears?.toString() ?? '',
          }}
          onClose={() => setEdit(false)}
          onSaved={q.reload}
        />
      )}
      {archive && <ArchiveDialog id={p.id} restore={p.status === 'ARCHIVED'} onClose={() => setArchive(false)} onDone={q.reload} />}
      {contact && <ContactDialog id={p.id} onClose={() => setContact(false)} onDone={q.reload} />}
      {qr && <QrDialog p={p} canEdit={canEdit} onClose={() => setQr(false)} onDone={q.reload} />}
    </AdminPage>
  );
}

function ArchiveDialog({ id, restore, onClose, onDone }: { id: string; restore: boolean; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [reason, setReason] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={restore ? 'إعادة تفعيل العقار' : 'أرشفة العقار'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>تراجع</Button>
          <Button
            variant={restore ? 'primary' : 'danger'}
            loading={m.busy}
            onClick={async () => {
              if (await m.run('a', () => api.post(`/admin/properties/${id}/archive`, { reason, restore }), restore ? 'تمت إعادة التفعيل' : 'تمت الأرشفة')) {
                onDone();
                onClose();
              }
            }}
          >
            {restore ? 'إعادة تفعيل' : 'أرشفة'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">لا يُحذف ملف العقار ولا سجله — تبقى الزيارات والتقارير محفوظة.</p>
      <Input label="السبب" value={reason} onChange={(e) => setReason(e.target.value)} error={m.fieldErrors.reason ?? (m.error && !reason ? m.error : undefined)} />
    </Modal>
  );
}

function ContactDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [v, setV] = useState({ relation: 'OWNER', isPrimary: false, canBook: true, canViewReports: true, canApproveQuotes: true });
  const bookingOnly = v.relation === 'BOOKING_ONLY';
  return (
    <Modal
      open
      onClose={onClose}
      title="إضافة جهة اتصال"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button
            loading={m.busy}
            disabled={!customer}
            onClick={async () => {
              if (await m.run('c', () => api.put(`/admin/properties/${id}/contacts`, { customerId: customer!.id, ...v }), 'تمت إضافة جهة الاتصال')) {
                onDone();
                onClose();
              }
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <CustomerPicker label="العميل" value={customer} onChange={setCustomer} error={m.fieldErrors.customerId} />
        <Select label="الصفة" value={v.relation} onChange={(e) => setV((x) => ({ ...x, relation: e.target.value }))}>
          {Object.entries(RELATION_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
        <Checkbox checked={v.isPrimary} onChange={(c) => setV((x) => ({ ...x, isPrimary: c }))} label="جهة الاتصال الرئيسية" />
        <Checkbox checked={v.canBook} onChange={(c) => setV((x) => ({ ...x, canBook: c }))} label="يستطيع حجز الزيارات" />
        {bookingOnly ? (
          <p className="rounded-lg bg-subtle px-3 py-2 text-sm text-muted">المفوض بالحجز فقط لا يرى التقارير ولا يوافق على عروض الأسعار.</p>
        ) : (
          <>
            <Checkbox checked={v.canViewReports} onChange={(c) => setV((x) => ({ ...x, canViewReports: c }))} label="يرى التقارير المعتمدة" />
            <Checkbox checked={v.canApproveQuotes} onChange={(c) => setV((x) => ({ ...x, canApproveQuotes: c }))} label="يوافق على عروض الأسعار" />
          </>
        )}
      </div>
    </Modal>
  );
}

/** رمز QR: لا يحمل بيانات شخصية — رابط عشوائي يفتح الملف بعد تسجيل الدخول فقط */
function QrDialog({ p, canEdit, onClose, onDone }: { p: Detail; canEdit: boolean; onClose: () => void; onDone: () => void }) {
  const m = useMutation();
  const url = `${window.location.origin}/q/${p.qrToken}`;
  const [img, setImg] = useState('');
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 1, width: 320, errorCorrectionLevel: 'M' }).then(setImg).catch(() => setImg(''));
  }, [url]);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`رمز QR — ${p.code}`}
      footer={
        <>
          {canEdit && (
            <Button
              variant="outline"
              loading={m.busy}
              onClick={async () => {
                if (await m.run('r', () => api.post(`/admin/properties/${p.id}/qr/rotate`), 'تم تجديد الرمز — الرمز القديم لم يعد يعمل')) onDone();
              }}
            >
              تجديد الرمز
            </Button>
          )}
          {img && <a className={buttonClass('primary')} href={img} download={`${p.code}-qr.png`}>تنزيل</a>}
        </>
      }
    >
      <div className="space-y-3 text-center">
        {img ? <img src={img} alt={`رمز QR للعقار ${p.code}`} className="mx-auto h-56 w-56 rounded-lg bg-white p-2" /> : <div className="mx-auto h-56 w-56 animate-pulse rounded-lg bg-subtle" />}
        <p className="text-sm text-muted">
          يفتح ملف العقار للموظفين، وللعميل المرتبط بالعقار بعد تسجيل الدخول فقط. لا يحتوي الرمز على أي بيانات شخصية.
        </p>
      </div>
    </Modal>
  );
}
