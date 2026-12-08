import { useState } from 'react';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, Panel, Switch } from '../../components/admin/ui';
import { Button, ErrorState, Icon, Input, Modal, Select, SkeletonRows, Tag, Textarea } from '../../components/ui';
import { api } from '../../lib/api';
import { useDocumentTitle } from '../../lib/useAsync';

type Item = {
  id: string;
  kind: Kind;
  slug: string;
  title: string;
  titleEn: string;
  summary: string;
  summaryEn: string;
  body: string;
  bodyEn: string;
  imageUrl: string | null;
  link: string | null;
  active: boolean;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
};
type Kind = 'FAQ' | 'ARTICLE' | 'PAGE' | 'ANNOUNCEMENT' | 'SERVICE_BLOCK' | 'REPORT_SAMPLE';

const KINDS: Record<Kind, { label: string; hint: string }> = {
  SERVICE_BLOCK: { label: 'أقسام الخدمات', hint: 'بطاقات «خدماتنا» في الصفحة الرئيسية (فحص، صيانة، تنفيذ، إدارة عقارات)' },
  FAQ: { label: 'الأسئلة الشائعة', hint: 'تظهر في الصفحة الرئيسية' },
  ANNOUNCEMENT: { label: 'الإعلانات والعروض', hint: 'تظهر خلال المدة المحددة فقط' },
  ARTICLE: { label: 'المقالات والمحتوى التثقيفي', hint: 'مقالات عن فحص العقارات والصيانة' },
  REPORT_SAMPLE: { label: 'نماذج التقارير والأعمال', hint: 'نماذج من تقارير وأعمال سابقة (بموافقة العميل فقط)' },
  PAGE: { label: 'الصفحات والسياسات', hint: 'الشروط، الخصوصية، وغيرها' },
};

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || `item-${Date.now().toString(36)}`;

/** إدارة المحتوى (البند 2/3): نصوص وأقسام الموقع دون الرجوع للمبرمج */
export default function Content() {
  useDocumentTitle('إدارة المحتوى');
  const q = useAdminQuery(() => api.get<Item[]>('/admin/content'), [], { keep: true });
  const [edit, setEdit] = useState<Item | { new: Kind } | null>(null);
  const m = useMutation();

  return (
    <AdminPage title="إدارة المحتوى" description="الأسئلة الشائعة، أقسام الخدمات، الإعلانات، المقالات، نماذج التقارير، والصفحات — بالعربية والإنجليزية">
      {q.error ? (
        <ErrorState message={q.error.message} onRetry={q.retry} />
      ) : !q.data ? (
        <SkeletonRows rows={6} />
      ) : (
        <div className="space-y-5">
          {(Object.keys(KINDS) as Kind[]).map((k) => {
            const items = q.data!.filter((x) => x.kind === k);
            return (
              <Panel
                key={k}
                title={`${KINDS[k].label} (${items.length})`}
                actions={<Button size="sm" variant="outline" onClick={() => setEdit({ new: k })}><Icon name="plus" className="h-4 w-4" /> إضافة</Button>}
                bodyClassName="p-0"
              >
                <p className="border-b border-line px-4 py-2 text-[13px] text-muted">{KINDS[k].hint}</p>
                {items.length === 0 ? (
                  <p className="px-4 py-5 text-center text-sm text-muted">لا يوجد محتوى بعد.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {items.map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <button type="button" className="min-w-0 flex-1 text-start" onClick={() => setEdit(x)}>
                          <span className="block font-semibold">{x.title} {!x.active && <Tag>موقوف</Tag>}</span>
                          <span className="line-clamp-1 text-sm text-muted">{x.summary || x.body || '—'}</span>
                        </button>
                        <Switch
                          checked={x.active}
                          label="تفعيل"
                          disabled={m.busy}
                          onChange={async (v) => {
                            if (await m.run(`t-${x.id}`, () => api.patch(`/admin/content/${x.id}`, { active: v }))) q.reload();
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            );
          })}
        </div>
      )}
      {edit && <ItemModal item={edit} onClose={() => setEdit(null)} onSaved={q.reload} />}
    </AdminPage>
  );
}

function ItemModal({ item, onClose, onSaved }: { item: Item | { new: Kind }; onClose: () => void; onSaved: () => void }) {
  const m = useMutation();
  const isNew = 'new' in item;
  const src = isNew ? null : item;
  const [v, setV] = useState({
    kind: isNew ? item.new : item.kind,
    title: src?.title ?? '',
    titleEn: src?.titleEn ?? '',
    slug: src?.slug ?? '',
    summary: src?.summary ?? '',
    summaryEn: src?.summaryEn ?? '',
    body: src?.body ?? '',
    bodyEn: src?.bodyEn ?? '',
    imageUrl: src?.imageUrl ?? '',
    link: src?.link ?? '',
    sortOrder: src?.sortOrder ?? 0,
    active: src?.active ?? true,
    startsAt: src?.startsAt?.slice(0, 10) ?? '',
    endsAt: src?.endsAt?.slice(0, 10) ?? '',
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const fe = (k: string) => m.fieldErrors[k];

  async function save() {
    const body = {
      ...v,
      slug: v.slug || slugify(v.titleEn || v.title),
      imageUrl: v.imageUrl || null,
      link: v.link || null,
      sortOrder: Number(v.sortOrder) || 0,
      startsAt: v.startsAt ? new Date(`${v.startsAt}T00:00:00`).toISOString() : null,
      endsAt: v.endsAt ? new Date(`${v.endsAt}T23:59:59`).toISOString() : null,
    };
    const r = await m.run('s', () => (isNew ? api.post('/admin/content', body) : api.patch(`/admin/content/${src!.id}`, body)), 'تم الحفظ');
    if (r !== undefined) {
      onSaved();
      onClose();
    }
  }
  async function remove() {
    if (await m.run('d', () => api.del(`/admin/content/${src!.id}`), 'تم الحذف')) {
      onSaved();
      onClose();
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={isNew ? `إضافة — ${KINDS[v.kind].label}` : `تعديل: ${src!.title}`}
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          {!isNew ? <Button variant="ghost" className="text-danger" loading={m.pending === 'd'} onClick={remove}>حذف</Button> : <span />}
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose}>إلغاء</Button>
            <Button loading={m.pending === 's'} onClick={save}>حفظ</Button>
          </span>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="النوع" value={v.kind} onChange={(e) => setV((x) => ({ ...x, kind: e.target.value as Kind }))}>
          {(Object.keys(KINDS) as Kind[]).map((k) => <option key={k} value={k}>{KINDS[k].label}</option>)}
        </Select>
        <Input label="الترتيب" type="number" min={0} value={v.sortOrder} onChange={set('sortOrder')} />
        <Input label="العنوان (عربي)" value={v.title} onChange={set('title')} error={fe('title')} />
        <Input label="Title (English)" dir="ltr" value={v.titleEn} onChange={set('titleEn')} optional />
        <Textarea label="ملخص (عربي)" rows={2} value={v.summary} onChange={set('summary')} optional />
        <Textarea label="Summary (English)" dir="ltr" rows={2} value={v.summaryEn} onChange={set('summaryEn')} optional />
        <Textarea label={v.kind === 'FAQ' ? 'الجواب (عربي)' : 'النص (عربي)'} rows={5} value={v.body} onChange={set('body')} optional />
        <Textarea label="Body (English)" dir="ltr" rows={5} value={v.bodyEn} onChange={set('bodyEn')} optional />
        <Input label="رابط الصورة" dir="ltr" value={v.imageUrl} onChange={set('imageUrl')} optional />
        <Input label="الرابط عند الضغط" dir="ltr" value={v.link} onChange={set('link')} placeholder="/book" optional />
        {v.kind === 'ANNOUNCEMENT' && (
          <>
            <Input label="يبدأ في" type="date" value={v.startsAt} onChange={set('startsAt')} optional />
            <Input label="ينتهي في" type="date" value={v.endsAt} onChange={set('endsAt')} optional />
          </>
        )}
        <Input label="المعرّف في الرابط" dir="ltr" value={v.slug} onChange={set('slug')} error={fe('slug')} hint="يُنشأ تلقائيًا إن تُرك فارغًا" optional />
      </div>
    </Modal>
  );
}
