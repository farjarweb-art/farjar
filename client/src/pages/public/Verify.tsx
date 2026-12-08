import { Link, useParams } from 'react-router-dom';
import { ErrorState, Icon, SkeletonRows } from '../../components/ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useAsync, useDocumentTitle } from '../../lib/useAsync';

type V = { valid: boolean; superseded: boolean; latestVersion: number | null; number: string; version: number; type: string; propertyCode: string | null; approvedAt: string | null; approvedBy: string | null; score: number | null; grade: string | null; hasCritical: boolean };

/** التحقق من صحة تقرير فني برمز QR المطبوع عليه — دون أي بيانات شخصية */
export default function Verify() {
  const { token = '' } = useParams();
  useDocumentTitle('التحقق من تقرير فني');
  const q = useAsync(() => api.get<V>(`/verify/${token}`), [token], `verify/${token}`);
  return (
    <div className="container max-w-lg py-12">
      <h1 className="text-2xl">التحقق من تقرير فني</h1>
      {q.loading && !q.data ? (
        <SkeletonRows rows={3} />
      ) : q.error || !q.data ? (
        <ErrorState message="رمز التحقق غير صحيح — هذا التقرير غير صادر من FARJAR" />
      ) : (
        <div className="card mt-5 space-y-3 p-5">
          <p className={`flex items-center gap-2 text-lg font-bold ${q.data.valid ? 'text-success' : 'text-warn'}`}>
            <Icon name={q.data.valid ? 'check' : 'alert'} className="h-6 w-6" />
            {q.data.valid ? 'تقرير صحيح ومعتمد' : q.data.superseded ? `صدر إصدار أحدث (${q.data.latestVersion}) — هذه النسخة لم تعد سارية` : 'التقرير غير معتمد'}
          </p>
          <dl className="grid grid-cols-2 gap-2 text-[15px]">
            <dt className="text-muted">رقم التقرير</dt><dd className="ltr text-start">{q.data.number}</dd>
            <dt className="text-muted">الإصدار</dt><dd>{q.data.version}</dd>
            <dt className="text-muted">النوع</dt><dd>{q.data.type}</dd>
            <dt className="text-muted">رقم العقار</dt><dd className="ltr text-start">{q.data.propertyCode ?? '—'}</dd>
            <dt className="text-muted">تاريخ الاعتماد</dt><dd>{q.data.approvedAt ? formatDate(q.data.approvedAt) : '—'}</dd>
            <dt className="text-muted">المعتمد</dt><dd>{q.data.approvedBy ?? '—'}</dd>
            <dt className="text-muted">النتيجة</dt><dd>{q.data.score ?? '—'} / 100 — {q.data.grade}</dd>
          </dl>
          <p className="text-xs text-muted">لا تُعرض بيانات العميل الشخصية في صفحة التحقق. لنسخة التقرير الكاملة تواصل مع صاحب العقار.</p>
        </div>
      )}
      <Link to="/" className="mt-6 inline-block text-sm text-muted hover:underline">FARJARgroup</Link>
    </div>
  );
}
