import { useState } from 'react';
import { Button, EmptyState, ErrorState, SkeletonRows, Tag } from '../../components/ui';
import { useToast } from '../../context/ToastContext';
import { ApiError, api, fileHref } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useAsync } from '../../lib/useAsync';

type Row = {
  id: string;
  code: string;
  title: string;
  status: string;
  statusLabel: string;
  progress: number;
  startDate: string | null;
  dueDate: string | null;
  actualEndDate: string | null;
  photos: { id: string; url: string; stage: 'BEFORE' | 'AFTER' }[];
  warranties: { id: string; workType: string; startDate: string; endDate: string; terms: string; exclusions: string; status: string }[];
  handover: { accepted: boolean; createdAt: string; method: string } | null;
  canAccept: boolean;
};

/** أعمال الصيانة والتنفيذ: نسبة الإنجاز، صور قبل/بعد، تأكيد الاستلام، والضمانات */
export function ProjectsTab() {
  const q = useAsync(() => api.get<Row[]>('/account/projects'), [], 'account/projects');
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (q.loading && !q.data) return <SkeletonRows rows={3} />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.reload} />;
  if (!q.data?.length) return <EmptyState title="لا توجد أعمال تنفيذ بعد" description="عند موافقتك على عرض سعر، تتابع هنا تقدم العمل والضمان." />;
  const accept = async (id: string) => {
    if (!window.confirm('أؤكد أنني استلمت الأعمال بحالة مرضية؟')) return;
    setBusy(id);
    try {
      await api.post(`/account/projects/${id}/accept`, {});
      toast('شكرًا، تم تسجيل استلامك للأعمال', 'success');
      q.reload();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'تعذر التأكيد', 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <ul className="space-y-4">
      {q.data.map((p) => (
        <li key={p.id} className="rounded-2xl border border-line bg-surface p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-semibold">{p.title}</p>
              <p className="ltr text-xs text-muted">{p.code}</p>
            </div>
            <Tag tone={p.status === 'CLOSED' ? 'success' : p.status === 'AWAITING_HANDOVER' ? 'brand' : 'neutral'}>{p.statusLabel}</Tag>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={p.progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-primary" style={{ width: `${p.progress}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted">
            الإنجاز {p.progress}%{p.dueDate && ` · التسليم المتوقع ${formatDate(p.dueDate)}`}{p.actualEndDate && ` · انتهى ${formatDate(p.actualEndDate)}`}
          </p>
          {p.photos.length > 0 && (
            <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-6">
              {p.photos.slice(0, 12).map((ph) => (
                <a key={ph.id} href={fileHref(ph.url)} target="_blank" rel="noreferrer" className="relative block">
                  <img src={fileHref(ph.url)} alt={ph.stage === 'BEFORE' ? 'قبل' : 'بعد'} className="aspect-square w-full rounded-lg object-cover" loading="lazy" />
                  <span className="absolute bottom-1 start-1 rounded bg-black/60 px-1 text-[10px] text-white">{ph.stage === 'BEFORE' ? 'قبل' : 'بعد'}</span>
                </a>
              ))}
            </div>
          )}
          {p.canAccept && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-primary/10 p-3">
              <span className="text-sm">انتهت الأعمال — نرجو تأكيد الاستلام.</span>
              <Button size="sm" loading={busy === p.id} onClick={() => accept(p.id)}>تأكيد الاستلام</Button>
            </div>
          )}
          {p.handover && <p className="mt-2 text-sm text-success">تم الاستلام في {formatDate(p.handover.createdAt, true)}</p>}
          {p.warranties.length > 0 && (
            <div className="mt-3 border-t border-line pt-3">
              <p className="mb-1 text-sm font-semibold">الضمانات</p>
              <ul className="space-y-1 text-sm">
                {p.warranties.map((w) => (
                  <li key={w.id}>
                    <b>{w.workType}</b> — من {formatDate(w.startDate)} إلى {formatDate(w.endDate)} {new Date(w.endDate) < new Date() ? <Tag>منتهي</Tag> : <Tag tone="success">ساري</Tag>}
                    <span className="block text-xs text-muted">{w.terms}{w.exclusions && ` · لا يشمل: ${w.exclusions}`}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
