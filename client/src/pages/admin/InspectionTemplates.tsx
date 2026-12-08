import { useState } from 'react';
import { useAdminQuery, useMutation } from '../../components/admin/hooks';
import { AdminPage, Panel, Switch } from '../../components/admin/ui';
import { Button, Checkbox, ErrorState, Icon, Input, Modal, SkeletonRows, Tag } from '../../components/ui';
import { useAdmin } from '../../context/AdminAuth';
import { hasPerm } from '../../context/Auth';
import { api } from '../../lib/api';
import { cx } from '../../lib/format';
import { useDocumentTitle } from '../../lib/useAsync';

type Item = { id?: string; name: string; essential: boolean; active: boolean };
type Section = { code: string; name: string; nameEn?: string; weight: number; critical: boolean; items: Item[] };
type Template = { id: string; slug: string; name: string; nameEn: string; description: string; active: boolean; sortOrder: number; sections: Section[] };
type Data = { templates: Template[]; bands: { min: number; label: string }[]; independentReview: boolean };

/** نماذج الفحص وأوزان Auto Score وحدود التصنيف — بصلاحية الاعتماد النهائي، ولا تتأثر التقارير السابقة */
export default function InspectionTemplates() {
  useDocumentTitle('نماذج الفحص والأوزان');
  const { admin } = useAdmin();
  const canEdit = hasPerm(admin, 'reports.approve');
  const q = useAdminQuery(() => api.get<Data>('/admin/inspection/templates'), [], { keep: true });
  const [edit, setEdit] = useState<Template | 'new' | null>(null);
  const [policy, setPolicy] = useState(false);

  return (
    <AdminPage
      title="نماذج الفحص والأوزان"
      description="تعديل الأوزان يسري على التقارير الجديدة فقط — كل تقرير يحفظ نسخة الأوزان وقت إنشائه."
      actions={
        canEdit && (
          <>
            <Button size="sm" variant="outline" onClick={() => setPolicy(true)}>حدود التصنيف وسياسة المراجعة</Button>
            <Button size="sm" onClick={() => setEdit('new')}><Icon name="plus" className="h-4 w-4" /> نموذج جديد</Button>
          </>
        )
      }
    >
      {q.error ? (
        <ErrorState message={q.error.message} onRetry={q.retry} />
      ) : !q.data ? (
        <SkeletonRows rows={6} />
      ) : (
        <>
          <p className="mb-4 rounded-xl bg-subtle px-4 py-3 text-sm text-muted">
            التصنيفات: {q.data.bands.map((b) => `${b.label} (${b.min}+)`).join(' · ')} — المراجعة المستقلة: {q.data.independentReview ? 'إلزامية' : 'اختيارية'}. التصنيفات تشغيلية داخلية وليست شهادة سلامة رسمية.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            {q.data.templates.map((t) => (
              <Panel key={t.id} title={<span>{t.name} {!t.active && <Tag>موقوف</Tag>}</span>} actions={canEdit && <Button size="sm" variant="outline" onClick={() => setEdit(t)}>تعديل</Button>}>
                <p className="mb-2 text-sm text-muted">{t.description}</p>
                <ul className="space-y-1 text-sm">
                  {t.sections.filter((s) => s.weight > 0).map((s) => (
                    <li key={s.code} className="flex justify-between gap-2">
                      <span>{s.code}. {s.name} {s.critical && <span className="text-xs text-danger">حرج</span>}</span>
                      <span className="tabular-nums text-muted">{s.weight}% · {s.items.filter((i) => i.active).length} بند</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            ))}
          </div>
        </>
      )}
      {edit && <TemplateModal t={edit} onClose={() => setEdit(null)} onSaved={q.reload} />}
      {policy && q.data && <PolicyModal data={q.data} onClose={() => setPolicy(false)} onSaved={q.reload} />}
    </AdminPage>
  );
}

function TemplateModal({ t, onClose, onSaved }: { t: Template | 'new'; onClose: () => void; onSaved: () => void }) {
  const m = useMutation();
  const isNew = t === 'new';
  const [v, setV] = useState<Omit<Template, 'id'>>(() =>
    isNew
      ? { slug: '', name: '', nameEn: '', description: '', active: true, sortOrder: 50, sections: [{ code: 'A', name: '', weight: 100, critical: false, items: [{ name: '', essential: false, active: true }] }] }
      : { ...t, sections: t.sections.filter((s) => s.weight > 0).map((s) => ({ ...s, items: s.items.filter((i) => i.active) })) },
  );
  const [reason, setReason] = useState('');
  const total = v.sections.reduce((a, s) => a + Number(s.weight || 0), 0);
  const setSec = (i: number, p: Partial<Section>) => setV((x) => ({ ...x, sections: x.sections.map((s, k) => (k === i ? { ...s, ...p } : s)) }));
  const setItem = (si: number, ii: number, p: Partial<Item>) => setSec(si, { items: v.sections[si].items.map((it, k) => (k === ii ? { ...it, ...p } : it)) });

  async function save() {
    const body = { ...v, reason, sections: v.sections.map((s) => ({ ...s, weight: Number(s.weight), items: s.items.filter((i) => i.name.trim()) })) };
    const r = await m.run('s', () => api.put(`/admin/inspection/templates/${isNew ? '' : t.id}`, body), 'تم حفظ النموذج');
    if (r !== undefined) {
      onSaved();
      onClose();
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={isNew ? 'نموذج فحص جديد' : `تعديل: ${t.name}`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className={cx('text-sm font-semibold tabular-nums', Math.abs(total - 100) < 0.01 ? 'text-success' : 'text-danger')}>مجموع الأوزان: {total}%</span>
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose}>إلغاء</Button>
            <Button loading={m.busy} onClick={save}>حفظ</Button>
          </span>
        </div>
      }
    >
      <div className="space-y-4">
        {m.error && <p className="rounded-lg bg-danger/10 p-2 text-sm text-danger">{m.error}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label="اسم النموذج" value={v.name} onChange={(e) => setV((x) => ({ ...x, name: e.target.value }))} />
          <Input label="المعرّف (إنجليزي)" dir="ltr" value={v.slug} onChange={(e) => setV((x) => ({ ...x, slug: e.target.value }))} error={m.fieldErrors.slug} />
          <Input label="الوصف" value={v.description} onChange={(e) => setV((x) => ({ ...x, description: e.target.value }))} wrapperClassName="sm:col-span-2" />
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold"><Switch checked={v.active} label="مفعّل" onChange={(x) => setV((y) => ({ ...y, active: x }))} /> مفعّل</label>
        {v.sections.map((s, si) => (
          <fieldset key={si} className="space-y-2 rounded-xl border border-line p-3">
            <div className="grid grid-cols-[4rem_1fr_6rem] gap-2">
              <input className="input" value={s.code} onChange={(e) => setSec(si, { code: e.target.value.toUpperCase() })} aria-label="رمز القسم" />
              <input className="input" placeholder="اسم القسم" value={s.name} onChange={(e) => setSec(si, { name: e.target.value })} />
              <input className="input" type="number" min={0} max={100} value={s.weight} onChange={(e) => setSec(si, { weight: Number(e.target.value) })} aria-label="الوزن %" />
            </div>
            <Checkbox label="قسم حرج (درجة 1 فيه = عيب حرج)" checked={s.critical} onChange={(c) => setSec(si, { critical: c })} />
            <ul className="space-y-1">
              {s.items.map((it, ii) => (
                <li key={ii} className="flex items-center gap-2">
                  <input className="input flex-1" placeholder="بند الفحص" value={it.name} onChange={(e) => setItem(si, ii, { name: e.target.value })} />
                  <label className="flex shrink-0 items-center gap-1 text-xs"><input type="checkbox" checked={it.essential} onChange={(e) => setItem(si, ii, { essential: e.target.checked })} /> أساسي</label>
                  <button type="button" className="text-danger" aria-label="حذف البند" onClick={() => setSec(si, { items: s.items.filter((_, k) => k !== ii) })}><Icon name="trash" className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
            <div className="flex justify-between">
              <Button size="sm" variant="outline" onClick={() => setSec(si, { items: [...s.items, { name: '', essential: false, active: true }] })}>+ بند</Button>
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setV((x) => ({ ...x, sections: x.sections.filter((_, k) => k !== si) }))}>حذف القسم</Button>
            </div>
          </fieldset>
        ))}
        <Button size="sm" variant="outline" onClick={() => setV((x) => ({ ...x, sections: [...x.sections, { code: String.fromCharCode(65 + x.sections.length), name: '', weight: 0, critical: false, items: [{ name: '', essential: false, active: true }] }] }))}>+ قسم</Button>
        <Input label="سبب التعديل / اسم المعتمد الفني" value={reason} onChange={(e) => setReason(e.target.value)} hint="يُحفظ في سجل التدقيق مع اسمك" />
      </div>
    </Modal>
  );
}

function PolicyModal({ data, onClose, onSaved }: { data: Data; onClose: () => void; onSaved: () => void }) {
  const m = useMutation();
  const [bands, setBands] = useState(data.bands);
  const [independent, setIndependent] = useState(data.independentReview);
  return (
    <Modal
      open
      onClose={onClose}
      title="حدود التصنيف وسياسة المراجعة"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>إلغاء</Button>
          <Button loading={m.busy} onClick={async () => { if (await m.run('p', () => api.put('/admin/inspection/policy', { bands, independentReview: independent }), 'تم الحفظ')) { onSaved(); onClose(); } }}>حفظ</Button>
        </>
      }
    >
      <div className="space-y-3">
        {bands.map((b, i) => (
          <div key={i} className="grid grid-cols-[6rem_1fr_auto] items-center gap-2">
            <input className="input" type="number" min={0} max={100} value={b.min} onChange={(e) => setBands(bands.map((x, k) => (k === i ? { ...x, min: Number(e.target.value) } : x)))} aria-label="من" />
            <input className="input" value={b.label} onChange={(e) => setBands(bands.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))} aria-label="التصنيف" />
            <button type="button" className="text-danger" onClick={() => setBands(bands.filter((_, k) => k !== i))} aria-label="حذف"><Icon name="trash" className="h-4 w-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={() => setBands([...bands, { min: 0, label: '' }])}>+ تصنيف</Button>
        <Checkbox label="المراجعة المستقلة إلزامية (لا يراجع الفني أو يعتمد تقريره)" checked={independent} onChange={setIndependent} />
      </div>
    </Modal>
  );
}
