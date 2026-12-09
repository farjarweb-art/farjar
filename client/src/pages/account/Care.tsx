import { EmptyState, ErrorState, SkeletonRows, Tag } from '../../components/ui';
import { api } from '../../lib/api';
import { cx, formatDate, formatJOD } from '../../lib/format';
import { useAsync } from '../../lib/useAsync';
import { ButtonLink } from '../../components/ui';

type Contract = {
  id: string; number: string; status: string; statusLabel: string; startDate: string; endDate: string; value: number;
  plan: { name: string; visitsPerYear: number; included: string[]; excluded: string[]; limits: string; renewalTerms: string; cancellationTerms: string };
  properties: { id: string; title: string; code: string }[];
  visitsDone: number; visitsRemaining: number;
  visits: { id: string; propertyId: string; dueDate: string; status: string; doneAt: string | null }[];
};
const VISIT: Record<string, string> = { SCHEDULED: 'مجدولة', BOOKED: 'محجوزة', DONE: 'منفذة', MISSED: 'فائتة' };

/** اشتراكاتي في FARJAR CARE: الشروط كما وقت الاشتراك، والزيارات المنفذة والمتبقية */
export function CareTab() {
  const q = useAsync(() => api.get<Contract[]>('/account/care'), [], 'account/care');
  if (q.loading && !q.data) return <SkeletonRows rows={2} />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.reload} />;
  if (!q.data?.length) return <EmptyState title="لا يوجد اشتراك صيانة دورية" description="مع FARJAR CARE تحصل على زيارات فحص وصيانة مجدولة على مدار السنة وأولوية في الخدمة." action={<ButtonLink to="/#care">تعرّف على الباقات</ButtonLink>} />;
  return (
    <ul className="space-y-4">
      {q.data.map((c) => {
        const daysLeft = Math.ceil((new Date(c.endDate).getTime() - Date.now()) / 86400000);
        return (
          <li key={c.id} className="rounded-2xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-semibold">{c.plan.name}</p><p className="ltr text-xs text-muted">{c.number}</p></div>
              <span className="flex items-center gap-2">{c.status === 'ACTIVE' && daysLeft <= 30 && <Tag tone="sand">ينتهي خلال {daysLeft} يوم</Tag>}<Tag tone={c.status === 'ACTIVE' ? 'success' : c.status === 'CANCELLED' ? 'danger' : 'neutral'}>{c.statusLabel}</Tag></span>
            </div>
            <p className="mt-2 text-sm text-muted">{formatDate(c.startDate)} ← {formatDate(c.endDate)} · {formatJOD(c.value)} · {c.properties.map((p) => p.title).join('، ')}</p>
            <p className="mt-1 text-sm">الزيارات: <b>{c.visitsDone}</b> منفذة · <b>{c.visitsRemaining}</b> متبقية</p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {c.visits.map((v) => <li key={v.id} className={cx('rounded-lg px-2 py-1 text-xs', v.status === 'DONE' ? 'bg-success/15 text-success' : v.status === 'MISSED' ? 'bg-danger/10 text-danger' : 'bg-subtle')}>{formatDate(v.doneAt ?? v.dueDate)} · {VISIT[v.status]}</li>)}
            </ul>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted">شروط الاشتراك</summary>
              <p className="mt-2">يشمل: {c.plan.included.join('، ') || '—'}</p>
              <p className="text-danger">لا يشمل: {c.plan.excluded.join('، ') || '—'}</p>
              {c.plan.limits && <p>حدود الاستفادة: {c.plan.limits}</p>}
              {c.plan.renewalTerms && <p>التجديد: {c.plan.renewalTerms}</p>}
              {c.plan.cancellationTerms && <p>الإلغاء: {c.plan.cancellationTerms}</p>}
            </details>
          </li>
        );
      })}
    </ul>
  );
}
