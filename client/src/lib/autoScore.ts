/**
 * Auto Score (الوثيقة — سادسًا/3 و4، ونموذج التقرير المطبوع):
 * - كل بند: 0..4، أو N/A (غير منطبق — يُستبعد من المقام بسبب مسجل)، أو NI (لم يُفحص — بلا درجة ويخفض نسبة الاكتمال)
 * - نقاط القسم = متوسط درجات البنود المفحوصة ÷ 4 × وزن القسم
 * - قاعدة التغطية: إذا فُحص أقل من نصف بنود القسم المنطبقة يُسجَّل القسم "غير مقيّم" ويُستبعد وزنه
 * - النتيجة = مجموع النقاط ÷ مجموع أوزان الأقسام المقيّمة × 100
 * - قاعدة العيب الحرج: أي بند بدرجة 0، أو بدرجة 1 في قسم حرج (الإنشائي، الكهرباء، الغاز)، يجعل التقييم "توجد عيوب حرجة"
 *   مهما كانت النتيجة الرقمية — ولا يخفي المعدل العام وجود بند حرج.
 */

export type SnapshotItem = { id: string; name: string; essential: boolean };
export type SnapshotSection = { code: string; name: string; weight: number; critical: boolean; items: SnapshotItem[] };
export type ScoreBand = { min: number; label: string };
export type Snapshot = { templateId: string; templateName: string; sections: SnapshotSection[]; bands: ScoreBand[] };

/** التصنيفات المقترحة في الوثيقة — تشغيلية داخلية وليست شهادة سلامة */
export const DEFAULT_BANDS: ScoreBand[] = [
  { min: 90, label: 'ممتاز' },
  { min: 80, label: 'جيد' },
  { min: 65, label: 'متوسط' },
  { min: 50, label: 'ضعيف' },
  { min: 0, label: 'حرج' },
];

export const SCORE_VALUES = ['0', '1', '2', '3', '4', 'NA', 'NI'] as const;
export type ScoreValue = (typeof SCORE_VALUES)[number];
export type ResultInput = { itemId: string; score: string | null };

export type SectionScore = {
  code: string;
  name: string;
  weight: number;
  items: number;
  applicable: number;
  evaluated: number;
  notInspected: number;
  average: number | null;
  points: number | null;
  rated: boolean;
};

export type ScoreResult = {
  score: number | null;
  completion: number;
  grade: string | null;
  hasCritical: boolean;
  criticalItems: { itemId: string; name: string; section: string; score: number }[];
  zeroItems: { itemId: string; name: string; section: string }[];
  notInspected: { itemId: string; name: string; section: string; essential: boolean }[];
  unanswered: number;
  sections: SectionScore[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

export function computeScore(snapshot: Snapshot, results: ResultInput[]): ScoreResult {
  const byItem = new Map(results.map((r) => [r.itemId, r.score]));
  const sections: SectionScore[] = [];
  const criticalItems: ScoreResult['criticalItems'] = [];
  const zeroItems: ScoreResult['zeroItems'] = [];
  const notInspected: ScoreResult['notInspected'] = [];
  let unanswered = 0;
  let applicableTotal = 0;
  let evaluatedTotal = 0;

  for (const sec of snapshot.sections) {
    const scores: number[] = [];
    let applicable = 0;
    let ni = 0;
    for (const item of sec.items) {
      const v = byItem.get(item.id) ?? null;
      if (v === 'NA') continue;
      applicable++;
      if (v === null || v === '') {
        unanswered++;
        continue;
      }
      if (v === 'NI') {
        ni++;
        notInspected.push({ itemId: item.id, name: item.name, section: sec.code, essential: item.essential });
        continue;
      }
      const n = Number(v);
      scores.push(n);
      if (n === 0) zeroItems.push({ itemId: item.id, name: item.name, section: sec.code });
      if (n === 0 || (n === 1 && sec.critical)) criticalItems.push({ itemId: item.id, name: item.name, section: sec.code, score: n });
    }
    applicableTotal += applicable;
    evaluatedTotal += scores.length;
    // قاعدة التغطية: نصف البنود المنطبقة على الأقل
    const rated = applicable > 0 && scores.length * 2 >= applicable;
    const average = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    sections.push({
      code: sec.code,
      name: sec.name,
      weight: sec.weight,
      items: sec.items.length,
      applicable,
      evaluated: scores.length,
      notInspected: ni,
      average: average === null ? null : r2(average),
      points: rated && average !== null ? r2((average / 4) * sec.weight) : null,
      rated,
    });
  }

  const ratedSections = sections.filter((s) => s.rated);
  const weightSum = ratedSections.reduce((a, s) => a + s.weight, 0);
  const points = ratedSections.reduce((a, s) => a + (s.points ?? 0), 0);
  const score = weightSum > 0 ? r2((points / weightSum) * 100) : null;
  const hasCritical = criticalItems.length > 0;
  const bands = [...(snapshot.bands?.length ? snapshot.bands : DEFAULT_BANDS)].sort((a, b) => b.min - a.min);
  const grade = hasCritical ? 'توجد عيوب حرجة' : score === null ? null : bands.find((b) => score >= b.min)?.label ?? bands[bands.length - 1].label;
  const completion = applicableTotal > 0 ? r2((evaluatedTotal / applicableTotal) * 100) : 0;
  return { score, completion, grade, hasCritical, criticalItems, zeroItems, notInspected, unanswered, sections };
}
