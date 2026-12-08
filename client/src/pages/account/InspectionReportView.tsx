import { Link, useParams } from 'react-router-dom';
import { ReportDocument } from '../../components/inspection/ReportDocument';
import { Button, EmptyState, PageLoader } from '../../components/ui';
import { api } from '../../lib/api';
import type { InspectionReport } from '../../lib/inspection';
import { useAsync, useDocumentTitle } from '../../lib/useAsync';

/** التقرير الفني المعتمد للعميل — للعرض والطباعة وحفظه PDF */
export default function InspectionReportView() {
  const { id = '' } = useParams();
  const q = useAsync(() => api.get<InspectionReport>(`/account/service-requests/${id}/inspection-report`), [id], `account/ir/${id}`);
  useDocumentTitle(q.data ? `${q.data.number}-v${q.data.version}` : 'التقرير الفني');
  if (q.loading && !q.data) return <PageLoader />;
  if (q.error || !q.data)
    return (
      <div className="container max-w-lg py-16">
        <EmptyState title="لا يوجد تقرير معتمد بعد" description="يظهر التقرير هنا بعد مراجعته واعتماده." action={<Link className="underline" to={`/account/services/${id}`}>العودة للطلب</Link>} />
      </div>
    );
  return (
    <div className="min-h-screen bg-subtle p-4 print:bg-white print:p-0">
      <div className="mx-auto mb-4 flex max-w-[210mm] justify-between gap-2 print:hidden">
        <Link to={`/account/services/${id}`} className="text-sm text-muted hover:underline">العودة للطلب</Link>
        <Button onClick={() => window.print()}>طباعة / حفظ PDF</Button>
      </div>
      <ReportDocument r={q.data} />
    </div>
  );
}
