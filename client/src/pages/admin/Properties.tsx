import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { DataTable, type Column } from '../../components/admin/DataTable';
import { useAdminQuery, useFilters, useMutation } from '../../components/admin/hooks';
import { AdminPage, FilterBar, FilterSelect, SearchInput } from '../../components/admin/ui';
import { Button, Icon, Input, Modal, Select, Tag, Textarea } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { displayPhone, formatDate } from '../../lib/format';
import type { Paged } from '../../lib/types';
import { useDocumentTitle } from '../../lib/useAsync';

export type PropertyRow = {
  id: string;
  code: string;
  title: string;
  type: string;
  city: string;
  area: string;
  status: 'ACTIVE' | 'ARCHIVED';
  lastVisitAt: string | null;
  createdAt: string;
  contacts: { relation: string; isPrimary: boolean; customer: { id: string; name: string; phone: string } }[];
  _count: { serviceRequests: number };
};

export const PROPERTY_TYPES = ['شقة', 'منزل مستقل', 'فيلا', 'مبنى', 'تجاري', 'صناعي', 'مستودع', 'أرض'];
export const RELATION_LABEL: Record<string, string> = {
  OWNER: 'مالك',
  TENANT: 'مستأجر',
  REPRESENTATIVE: 'ممثل عن المالك',
  MANAGER: 'مدير عقار',
  BOOKING_ONLY: 'مفوض بالحجز فقط',
};

const KEYS = ['q', 'status'] as const;

/** ملفات العقارات: لكل عقار رقم وملف وسجل تاريخي مستقل عن العميل */
export default function Properties() {
  useDocumentTitle('العقارات');
  const { admin } = useAdmin();
  const canEdit = hasPerm(admin, 'properties.manage');
  const f = useFilters(KEYS);
  const { values: v, page } = f;
  const list = useAdminQuery(() => api.get<Paged<PropertyRow>>('/admin/properties', { ...v, page, pageSize: 20 }), [v.q, v.status, page], { keep: true });
  const [creating, setCreating] = useState(false);

  const columns: Column<PropertyRow>[] = [
    {
      key: 'title',
      header: 'العقار',
      cell: (p) => (
        <span className="flex flex-col">
          <span>{p.title}</span>
          <span className="ltr text-xs font-normal text-muted">{p.code}</span>
        </span>
      ),
    },
    { key: 'type', header: 'النوع', cell: (p) => p.type },
    { key: 'area', header: 'المنطقة', cell: (p) => [p.city, p.area].filter(Boolean).join(' — ') || '—', hideOnMobile: true },
    {
      key: 'owner',
      header: 'جهة الاتصال',
      cell: (p) => {
        const c = p.contacts.find((x) => x.isPrimary) ?? p.contacts[0];
        return c ? (
          <span className="flex flex-col">
            <span>{c.customer.name}</span>
            <span className="text-xs text-muted">
              {RELATION_LABEL[c.relation]} · <span className="ltr">{displayPhone(c.customer.phone)}</span>
            </span>
          </span>
        ) : (
          <span className="text-muted">—</span>
        );
      },
    },
    { key: 'visits', header: 'الزيارات', cell: (p) => <span className="tabular-nums">{p._count.serviceRequests}</span>, align: 'center' },
    { key: 'last', header: 'آخر زيارة', cell: (p) => (p.lastVisitAt ? formatDate(p.lastVisitAt) : '—'), hideOnMobile: true },
    { key: 'status', header: 'الحالة', cell: (p) => (p.status === 'ACTIVE' ? <Tag tone="success">نشط</Tag> : <Tag>مؤرشف</Tag>) },
  ];

  return (
    <AdminPage
      title="العقارات"
      description="ملف مستقل لكل عقار: الزيارات والتقارير وعروض الأسعار وجهات الاتصال"
      actions={canEdit && <Button size="sm" onClick={() => setCreating(true)}><Icon name="plus" className="h-4 w-4" /> عقار جديد</Button>}
    >
      <FilterBar onClear={f.clear} active={f.active}>
        <SearchInput value={v.q} onChange={(q) => f.set({ q })} placeholder="رقم العقار، العنوان، اسم أو هاتف العميل…" />
        <FilterSelect label="الحالة" value={v.status} onChange={(e) => f.set({ status: e.target.value })}>
          <option value="">النشطة</option>
          <option value="ARCHIVED">المؤرشفة</option>
        </FilterSelect>
      </FilterBar>
      <DataTable
        rows={list.data?.items}
        columns={columns}
        rowKey={(p) => p.id}
        rowHref={(p) => `/admin/properties/${p.id}`}
        loading={list.loading}
        refreshing={list.refreshing}
        error={list.error}
        onRetry={list.retry}
        total={list.data?.total}
        page={list.data?.page}
        pages={list.data?.pages}
        onPage={f.setPage}
        empty={{ title: f.active ? 'لا توجد عقارات مطابقة' : 'لا توجد عقارات بعد — تُنشأ تلقائيًا مع أول حجز' }}
      />
      {creating && <PropertyForm onClose={() => setCreating(false)} />}
    </AdminPage>
  );
}

export type PropertyFields = {
  title: string;
  type: string;
  usage: string;
  city: string;
  area: string;
  address: string;
  sizeSqm: string;
  floors: string;
  ageYears: string;
  ownerName: string;
  notes: string;
};

const toNum = (s: string) => (s.trim() === '' ? null : Number(s));

/** نموذج إنشاء أو تعديل عقار */
export function PropertyForm({ initial, id, onClose, onSaved }: { initial?: Partial<PropertyFields>; id?: string; onClose: () => void; onSaved?: () => void }) {
  const m = useMutation();
  const navigate = useNavigate();
  const [v, setV] = useState<PropertyFields>({
    title: '', type: 'شقة', usage: '', city: 'عمّان', area: '', address: '', sizeSqm: '', floors: '', ageYears: '', ownerName: '', notes: '', ...initial,
  });
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [phoneErr, setPhoneErr] = useState<string>();
  const set = (k: keyof PropertyFields) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fe = (k: string) => m.fieldErrors[k];

  async function save() {
    const body = { ...v, sizeSqm: toNum(v.sizeSqm), floors: toNum(v.floors), ageYears: toNum(v.ageYears) };
    if (id) {
      if (await m.run('save', () => api.patch(`/admin/properties/${id}`, { ...body, reason: reason || undefined }), 'تم حفظ التعديلات')) {
        onSaved?.();
        onClose();
      }
      return;
    }
    let customerId: string | undefined;
    if (phone.trim()) {
      const found = await m.run('find', () => api.get<Paged<{ id: string }>>('/admin/customers', { q: phone, pageSize: 1 }));
      customerId = found?.items[0]?.id;
      if (!customerId) return setPhoneErr('لا يوجد عميل بهذا الرقم — اترك الحقل فارغًا وأضف جهة الاتصال لاحقًا');
    }
    const r = await m.run('save', () => api.post<{ id: string }>('/admin/properties', { ...body, customerId }), 'تم إنشاء ملف العقار');
    if (r) navigate(`/admin/properties/${r.id}`);
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={id ? 'تعديل بيانات العقار' : 'عقار جديد'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button loading={m.pending === 'save'} onClick={save}>حفظ</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="اسم أو وصف العقار" value={v.title} onChange={set('title')} error={fe('title')} placeholder="شقة الطابق الثالث — عبدون" optional />
        <Select label="نوع العقار" value={v.type} onChange={set('type')} error={fe('type')}>
          {PROPERTY_TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Input label="نوع الاستخدام" value={v.usage} onChange={set('usage')} placeholder="سكني، تجاري، مكتبي…" optional />
        <Input label="المدينة" value={v.city} onChange={set('city')} />
        <Input label="المنطقة" value={v.area} onChange={set('area')} error={fe('area')} />
        <Input label="العنوان" value={v.address} onChange={set('address')} error={fe('address')} />
        <Input label="المساحة (م²)" type="number" min={0} value={v.sizeSqm} onChange={set('sizeSqm')} error={fe('sizeSqm')} optional />
        <Input label="عدد الطوابق" type="number" min={0} value={v.floors} onChange={set('floors')} optional />
        <Input label="عمر العقار (سنة)" type="number" min={0} value={v.ageYears} onChange={set('ageYears')} optional />
        <Input label="اسم المالك المسجّل" value={v.ownerName} onChange={set('ownerName')} optional />
        {!id && <Input label="هاتف العميل (اختياري)" dir="ltr" value={phone} onChange={(e) => { setPhone(e.target.value); setPhoneErr(undefined); }} error={phoneErr} hint="يُربط كمالك للعقار" optional />}
        <Textarea label="ملاحظات" rows={2} value={v.notes} onChange={set('notes')} wrapperClassName="sm:col-span-2" optional />
        {id && <Input label="سبب التعديل" value={reason} onChange={(e) => setReason(e.target.value)} wrapperClassName="sm:col-span-2" hint="يُحفظ في سجل التدقيق" optional />}
      </div>
    </Modal>
  );
}
