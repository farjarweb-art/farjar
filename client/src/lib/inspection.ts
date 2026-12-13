import type { ScoreResult, Snapshot } from './autoScore';

export type ReportStatus = 'DRAFT' | 'IN_REVIEW' | 'CHANGES_REQUESTED' | 'TECH_APPROVED' | 'APPROVED' | 'SUPERSEDED';
export const REPORT_STATUS_LABEL: Record<ReportStatus, string> = {
  DRAFT: 'مسودة',
  IN_REVIEW: 'بانتظار مراجعة الإدارة',
  CHANGES_REQUESTED: 'مطلوب تعديل',
  TECH_APPROVED: 'معتمد فنيًا — بانتظار الاعتماد النهائي',
  APPROVED: 'معتمد',
  SUPERSEDED: 'إصدار سابق',
};
export const reportTone = (s: ReportStatus) =>
  s === 'APPROVED' ? 'success' : s === 'CHANGES_REQUESTED' ? 'danger' : s === 'SUPERSEDED' ? 'neutral' : s === 'DRAFT' ? 'sand' : 'brand';

export const SCORE_OPTIONS: { v: string; label: string; hint: string }[] = [
  { v: '4', label: '4', hint: 'ممتاز' },
  { v: '3', label: '3', hint: 'جيد' },
  { v: '2', label: '2', hint: 'متوسط' },
  { v: '1', label: '1', hint: 'ضعيف' },
  { v: '0', label: '0', hint: 'حرج' },
  { v: 'NA', label: 'N/A', hint: 'غير منطبق' },
  { v: 'NI', label: 'NI', hint: 'لم يُفحص' },
];

export const CERTAINTY_LABEL = { CONFIRMED: 'سبب مؤكد', LIKELY: 'سبب مرجح', NEEDS_TESTING: 'يحتاج فحصًا إضافيًا' } as const;
export const SEVERITY_LABEL = { CRITICAL: 'حرج', HIGH: 'مرتفع', MEDIUM: 'متوسط', LOW: 'منخفض' } as const;

export type Result = { id: string; itemId: string; sectionCode: string; itemName: string; score: string | null; note: string; location: string; reason: string; device: string; photoIds: string[] };
export type Measurement = { sectionCode: string; kind: string; location: string; value: string; unit: string; device: string; reference: string; note: string };
export type Issue = {
  sectionCode: string;
  location: string;
  description: string;
  cause: string;
  certainty: keyof typeof CERTAINTY_LABEL;
  severity: keyof typeof SEVERITY_LABEL;
  action: string;
  priority: number;
  estCost: number | null;
  device: string;
  measurements: string;
  treatmentStatus: string;
  recheckResult: string;
  photoIds: string[];
};
export type Photo = { id: string; url: string; caption: string };

export type InspectionReport = {
  id: string;
  number: string;
  version: number;
  status: ReportStatus;
  snapshot: Snapshot;
  rev: number;
  arrivedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  team: string[];
  devicesUsed: string[];
  equipmentIds?: string[];
  summary: string;
  recommendations: string;
  limitations: string;
  inaccessible: string;
  score: number | null;
  completion: number | null;
  grade: string | null;
  hasCritical: boolean;
  exceptionNote: string | null;
  reviewNote?: string | null;
  changeReason: string | null;
  approvedAt: string | null;
  verifyToken: string | null;
  preparedById: string | null;
  preparedBy: string | null;
  submittedAt?: string | null;
  reviewedBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  results: Result[];
  measurements: Measurement[];
  issues: Issue[];
  photos: Photo[];
  auto: ScoreResult;
  versions?: { id: string; version: number; status: ReportStatus; approvedAt: string | null; changeReason: string | null; createdAt: string }[];
  request: {
    id: string;
    number: number;
    ref: string;
    name: string;
    phone: string;
    scheduledAt: string;
    address: string;
    area: string;
    propertyType: string;
    status: string;
    technician: { id: string; name: string } | null;
    property: { id: string; code: string; title: string; type: string; city: string; area: string; address: string; sizeSqm: number | null; floors: number | null; ageYears: number | null } | null;
  };
};
