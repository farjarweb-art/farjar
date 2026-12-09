import { useState, type FormEvent } from 'react';
import { useAuth } from '../../context/Auth';
import { useToast } from '../../context/ToastContext';
import { ApiError, api } from '../../lib/api';
import { formatJOD } from '../../lib/format';
import { useAsync } from '../../lib/useAsync';
import { storedUtm } from '../../lib/utm';
import { Button, Icon, Input, Modal } from '../ui';

type Plan = { id: string; name: string; description: string; visitsPerYear: number; included: string[]; excluded: string[]; limits: string; price: number; durationMonths: number; renewalTerms: string; cancellationTerms: string; eligibleTypes: string[] };

/** قسم FARJAR CARE في الرئيسية: الباقات بحدودها الواضحة وطلب الاشتراك */
export function CareSection() {
  const q = useAsync(() => api.get<Plan[]>('/care/plans'), [], 'care/plans');
  const [pick, setPick] = useState<Plan | null>(null);
  if (!q.data?.length) return null;
  return (
    <section id="care" className="section scroll-mt-20 bg-[#0f0f0f] text-white" aria-labelledby="care-title">
      <div className="container">
        <p className="eyebrow !text-primary">FARJAR CARE</p>
        <h2 id="care-title" className="mt-2 text-2xl font-extrabold text-white sm:text-3xl">اشتراك الصيانة الدورية لعقارك</h2>
        <p className="mt-2 max-w-2xl text-white/70">زيارات فحص وصيانة مجدولة على مدار السنة، بأولوية في الخدمة وسجل كامل لعقارك. كل باقة توضح ما يشمله الاشتراك وما لا يشمله.</p>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {q.data.map((p) => (
            <article key={p.id} className="flex flex-col rounded-2xl border border-white/10 bg-white/5 p-5">
              <h3 className="text-lg font-bold text-white">{p.name}</h3>
              <p className="mt-1 text-3xl font-extrabold text-primary">{formatJOD(p.price)} <span className="text-sm font-normal text-white/60">/ {p.durationMonths === 12 ? 'سنويًا' : `${p.durationMonths} شهر`}</span></p>
              <p className="mt-1 text-sm text-white/70">{p.visitsPerYear} زيارات دورية سنويًا</p>
              {p.description && <p className="mt-2 text-sm text-white/70">{p.description}</p>}
              <ul className="mt-3 space-y-1 text-sm">
                {p.included.map((x) => <li key={x} className="flex gap-2"><Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />{x}</li>)}
              </ul>
              {p.excluded.length > 0 && <p className="mt-3 text-xs text-white/55">لا يشمل: {p.excluded.join('، ')}</p>}
              {p.limits && <p className="mt-1 text-xs text-white/55">{p.limits}</p>}
              {p.eligibleTypes.length > 0 && <p className="mt-1 text-xs text-white/55">للعقارات: {p.eligibleTypes.join('، ')}</p>}
              <div className="mt-auto pt-4"><Button block onClick={() => setPick(p)}>اطلب الاشتراك</Button></div>
            </article>
          ))}
        </div>
      </div>
      {pick && <InterestModal plan={pick} onClose={() => setPick(null)} />}
    </section>
  );
}

function InterestModal({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const { user } = useAuth();
  const customer = user?.role === 'CUSTOMER' ? user : null;
  const { toast } = useToast();
  const [v, setV] = useState({ name: customer?.name ?? '', phone: customer?.phone ?? '', area: '', propertyType: '' });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await api.post('/care/interest', { ...v, planId: plan.id, utm: storedUtm() });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        if (!Object.keys(err.fields).length) toast(err.message, 'error');
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`اشتراك ${plan.name}`}>
      {done ? (
        <div className="py-4 text-center">
          <Icon name="check" className="mx-auto h-10 w-10 text-success" />
          <p className="mt-2 font-semibold">وصلنا طلبك</p>
          <p className="text-sm text-muted">سيتواصل معك فريقنا لتأكيد العقارات وموعد بدء الاشتراك.</p>
          <Button className="mt-4" onClick={onClose}>تم</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <Input label="الاسم" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={errors.name} required />
          <Input label="الهاتف" dir="ltr" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} error={errors.phone} required />
          <Input label="المنطقة" value={v.area} onChange={(e) => setV({ ...v, area: e.target.value })} optional />
          <Input label="نوع العقار" value={v.propertyType} onChange={(e) => setV({ ...v, propertyType: e.target.value })} placeholder="شقة، فيلا…" optional />
          <p className="text-xs text-muted sm:col-span-2">الاشتراك لا يُفعّل إلا بعد تأكيد العقار والشروط معك — لا يُطلب منك دفع الآن.</p>
          <Button type="submit" loading={busy} className="sm:col-span-2">إرسال الطلب</Button>
        </form>
      )}
    </Modal>
  );
}
