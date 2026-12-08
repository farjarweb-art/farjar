import { useParams } from 'react-router-dom';
import { useAdminQuery } from '../../components/admin/hooks';
import { ReportDocument } from '../../components/inspection/ReportDocument';
import { Button, ErrorState, PageLoader } from '../../components/ui';
import { api } from '../../lib/api';
import type { InspectionReport } from '../../lib/inspection';
import { useDocumentTitle } from '../../lib/useAsync';

/** نسخة الطباعة / PDF للتقرير الفني من لوحة التحكم */
export default function InspectionPrint() {
  const { id = '' } = useParams();
  const q = useAdminQuery(() => api.get<InspectionReport>(`/admin/inspection/reports/${id}`), [id]);
  useDocumentTitle(q.data ? `${q.data.number}-v${q.data.version}` : 'التقرير');
  if (q.error) return <ErrorState message={q.error.message} onRetry={q.retry} />;
  if (!q.data) return <PageLoader />;
  return (
    <div className="min-h-screen bg-subtle p-4 print:bg-white print:p-0">
      <div className="no-print mx-auto mb-4 flex max-w-[210mm] justify-end gap-2 print:hidden">
        <Button onClick={() => window.print()}>طباعة / حفظ PDF</Button>
      </div>
      <ReportDocument r={q.data} draft={q.data.status !== 'APPROVED' && q.data.status !== 'SUPERSEDED'} />
    </div>
  );
}
