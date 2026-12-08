import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { LogoMark } from '../layout/Logo';
import { formatDate } from '../../lib/format';
import { CERTAINTY_LABEL, SEVERITY_LABEL, type InspectionReport } from '../../lib/inspection';

const SCORE_LABEL: Record<string, string> = { '4': 'ممتاز', '3': 'جيد', '2': 'متوسط', '1': 'ضعيف', '0': 'حرج', NA: 'غير منطبق', NI: 'لم يُفحص' };

/**
 * التقرير الفني للطباعة (A4، عربي RTL، بهوية فرجار): رقم التقرير والعقار والإصدار، التقييم العام والأقسام،
 * البنود والصور والقياسات، المشكلات بدرجة الثقة، التوصيات وحدود الفحص، المعدّ والمراجع والمعتمد، ورمز تحقق.
 */
export function ReportDocument({ r, draft = false }: { r: InspectionReport; draft?: boolean }) {
  const [qr, setQr] = useState('');
  const verifyUrl = r.verifyToken ? `${window.location.origin}/verify/${r.verifyToken}` : '';
  useEffect(() => {
    if (verifyUrl) QRCode.toDataURL(verifyUrl, { margin: 0, width: 160 }).then(setQr).catch(() => setQr(''));
  }, [verifyUrl]);
  const photo = (id: string) => r.photos.find((p) => p.id === id);
  const a = r.auto;
  const p = r.request.property;

  return (
    <article className="report-doc mx-auto max-w-[210mm] bg-white text-[10.5pt] leading-relaxed text-[#2b2b2d]" dir="rtl">
      <style>{`
        @page { size: A4; margin: 14mm 12mm 16mm; @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font-size: 8pt; color: #6e6e70; } }
        .report-doc table { width: 100%; border-collapse: collapse; }
        .report-doc th { background: #ededed; text-align: start; font-weight: 700; padding: 4px 6px; border-bottom: 2px solid #f4a62a; font-size: 9pt; }
        .report-doc td { border-bottom: 1px solid #dcdcdc; padding: 4px 6px; vertical-align: top; }
        .report-doc tr, .report-doc .avoid { break-inside: avoid; }
        .report-doc h2 { font-size: 13pt; margin: 14px 0 6px; display: flex; gap: 8px; align-items: center; break-after: avoid; }
        .report-doc h2 .n { background: #333335; color: #f4a62a; border-radius: 4px; width: 24px; height: 24px; display: inline-grid; place-items: center; font-size: 10pt; }
        @media print { body { background: #fff !important; } .no-print { display: none !important; } }
      `}</style>

      {draft && <p className="no-print mb-2 rounded bg-[#f4a62a]/20 p-2 text-center text-sm">نسخة غير معتمدة — للمراجعة الداخلية فقط</p>}

      <header className="avoid relative overflow-hidden rounded-lg bg-[#333335] p-5 text-white">
        <div className="flex items-start justify-between gap-4">
          <div>
            <LogoMark light className="h-12 w-auto" />
            <p className="mt-3 text-[8pt] tracking-[0.3em] text-[#f4a62a]">PROPERTY INSPECTION REPORT</p>
            <h1 className="text-[18pt] font-bold leading-snug !text-white">{r.snapshot.templateName}</h1>
          </div>
          {qr && (
            <div className="shrink-0 rounded bg-white p-1.5 text-center text-[7pt] text-[#2b2b2d]">
              <img src={qr} alt="رمز التحقق" className="h-24 w-24" />
              تحقق من صحة التقرير
            </div>
          )}
        </div>
        <div className="absolute inset-x-0 bottom-0 h-1 bg-[#f4a62a]" />
      </header>

      <div className="avoid mt-3 grid grid-cols-4 gap-2 text-[9pt]">
        {[
          ['رقم التقرير', r.number],
          ['الإصدار', String(r.version)],
          ['تاريخ الزيارة', formatDate(r.request.scheduledAt)],
          ['تاريخ الاعتماد', r.approvedAt ? formatDate(r.approvedAt) : 'غير معتمد'],
        ].map(([k, v]) => (
          <div key={k} className="rounded border-t-2 border-[#f4a62a] bg-[#f2f2f2] px-2 py-1.5">
            <span className="block text-[7.5pt] text-[#6e6e70]">{k}</span>
            <b dir={k === 'رقم التقرير' ? 'ltr' : undefined}>{v}</b>
          </div>
        ))}
      </div>

      <h2><span className="n">1</span>بيانات العقار والعميل</h2>
      <table>
        <tbody>
          <tr><td className="w-1/4 font-semibold">العميل</td><td>{r.request.name}</td><td className="w-1/4 font-semibold">رقم العقار</td><td dir="ltr" className="text-start">{p?.code ?? '—'}</td></tr>
          <tr><td className="font-semibold">العقار</td><td>{p?.title ?? r.request.propertyType}</td><td className="font-semibold">الموقع</td><td>{r.request.area} — {r.request.address}</td></tr>
          <tr><td className="font-semibold">المساحة</td><td>{p?.sizeSqm ? `${p.sizeSqm} م²` : '—'}</td><td className="font-semibold">الطوابق / العمر</td><td>{p?.floors ?? '—'} / {p?.ageYears != null ? `${p.ageYears} سنة` : '—'}</td></tr>
          <tr><td className="font-semibold">الفريق</td><td>{r.team.join('، ') || r.request.technician?.name || '—'}</td><td className="font-semibold">وقت الفحص</td><td>{r.startedAt ? formatDate(r.startedAt, true) : '—'}{r.finishedAt ? ` ← ${formatDate(r.finishedAt, true)}` : ''}</td></tr>
          <tr><td className="font-semibold">الأجهزة المستخدمة</td><td colSpan={3}>{r.devicesUsed.join('، ') || '—'}</td></tr>
        </tbody>
      </table>

      <h2><span className="n">2</span>التقييم العام</h2>
      <div className="avoid grid grid-cols-3 gap-2">
        <div className={`rounded p-3 text-white ${a.hasCritical ? 'bg-[#333335] ring-2 ring-[#f4a62a]' : 'bg-[#333335]'}`}>
          <span className="block text-[8pt] opacity-75">النتيجة النهائية</span>
          <b className="text-[20pt] text-[#f4a62a]">{a.score ?? '—'}</b> / 100
          <span className="block font-bold">{a.grade ?? '—'}</span>
        </div>
        <div className="rounded bg-[#f2f2f2] p-3"><span className="block text-[8pt] text-[#6e6e70]">نسبة اكتمال الفحص</span><b className="text-[16pt]">{a.completion}%</b></div>
        <div className="rounded bg-[#f2f2f2] p-3"><span className="block text-[8pt] text-[#6e6e70]">بنود لم تُفحص (NI)</span><b className="text-[16pt]">{a.notInspected.length}</b></div>
      </div>
      {a.hasCritical && (
        <p className="avoid mt-2 rounded border-r-4 border-[#f4a62a] bg-[#333335] px-3 py-2 text-white">
          <b className="text-[#f4a62a]">تحذير — توجد عيوب حرجة:</b> {a.criticalItems.map((c) => `${c.name} (${c.score})`).join('، ')}. تستوجب المعالجة أو التقييم المتخصص مهما كانت النتيجة الرقمية.
        </p>
      )}
      <table className="mt-2">
        <thead><tr><th>القسم</th><th>الوزن</th><th>مفحوص / منطبق</th><th>المتوسط (0–4)</th><th>النقاط</th></tr></thead>
        <tbody>
          {a.sections.map((s) => (
            <tr key={s.code}>
              <td>{s.code}. {s.name}</td>
              <td>{s.weight}</td>
              <td>{s.evaluated} / {s.applicable}</td>
              <td>{s.average ?? '—'}</td>
              <td>{s.rated ? s.points : 'غير مقيّم'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[8pt] text-[#6e6e70]">نقاط القسم = متوسط البنود المفحوصة ÷ 4 × الوزن · النتيجة = مجموع النقاط ÷ أوزان الأقسام المقيّمة × 100 · بنود N/A وNI لا تدخل في المتوسط.</p>

      <h2><span className="n">3</span>التقييم الفني التفصيلي</h2>
      {r.snapshot.sections.map((sec) => (
        <div key={sec.code} className="mb-3">
          <p className="avoid mb-1 rounded bg-[#333335] px-2 py-1 font-bold text-white"><span className="text-[#f4a62a]">{sec.code}</span> {sec.name} — {sec.weight} نقطة</p>
          <table>
            <thead><tr><th className="w-[40%]">بند الفحص</th><th>الدرجة</th><th>الملاحظات والموقع</th></tr></thead>
            <tbody>
              {sec.items.map((it) => {
                const res = r.results.find((x) => x.itemId === it.id);
                return (
                  <tr key={it.id}>
                    <td>{it.name}</td>
                    <td className="whitespace-nowrap font-bold">{res?.score ? `${res.score === 'NA' ? 'N/A' : res.score} · ${SCORE_LABEL[res.score]}` : '—'}</td>
                    <td>
                      {[res?.note, res?.reason && `السبب: ${res.reason}`].filter(Boolean).join(' — ')}
                      {res?.photoIds?.length ? (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {res.photoIds.map((id) => photo(id)).filter(Boolean).map((ph) => <img key={ph!.id} src={ph!.url} alt="" className="h-20 w-28 rounded object-cover" />)}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}

      {r.measurements.length > 0 && (
        <>
          <h2><span className="n">4</span>القياسات الفنية</h2>
          <table>
            <thead><tr><th>القياس</th><th>الموقع</th><th>القراءة</th><th>الجهاز</th><th>المرجع</th></tr></thead>
            <tbody>
              {r.measurements.map((m, i) => (
                <tr key={i}><td>{m.kind}</td><td>{m.location}</td><td dir="ltr" className="text-start">{m.value} {m.unit}</td><td>{m.device}</td><td>{m.reference}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {r.issues.length > 0 && (
        <>
          <h2><span className="n">5</span>الملاحظات الفنية ذات الأولوية</h2>
          <table>
            <thead><tr><th>#</th><th>الموقع</th><th>الوصف والسبب المحتمل</th><th>الخطورة</th><th>الإجراء المقترح</th></tr></thead>
            <tbody>
              {r.issues.map((x, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{x.location}</td>
                  <td>
                    {x.description}
                    {x.cause && <span className="block text-[9pt] text-[#6e6e70]">السبب: {x.cause} — <b>{CERTAINTY_LABEL[x.certainty]}</b></span>}
                  </td>
                  <td className="font-bold">{SEVERITY_LABEL[x.severity]}</td>
                  <td>{x.action}{x.estCost != null && <span className="block text-[9pt]">تقديريًا: {x.estCost} د.أ</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[8pt] text-[#6e6e70]">السبب "المرجح" أو "يحتاج فحصًا إضافيًا" تشخيص محتمل وليس حقيقة مؤكدة.</p>
        </>
      )}

      <h2><span className="n">6</span>الخلاصة والتوصيات</h2>
      <div className="avoid space-y-2">
        {r.summary && <p className="whitespace-pre-line"><b>الخلاصة: </b>{r.summary}</p>}
        {r.recommendations && <p className="whitespace-pre-line"><b>التوصيات: </b>{r.recommendations}</p>}
        {a.notInspected.length > 0 && <p><b>أجزاء تعذّر فحصها (NI): </b>{a.notInspected.map((x) => x.name).join('، ')} — عدم فحص عنصر لا يعني أنه سليم.</p>}
      </div>

      <h2><span className="n">7</span>حدود الفحص والتوثيق</h2>
      <div className="avoid space-y-2 text-[9.5pt]">
        {r.inaccessible && <p><b>مناطق تعذّر الوصول إليها: </b>{r.inaccessible}</p>}
        <p>
          <b>حدود المسؤولية: </b>
          {r.limitations || 'يقتصر التقرير على ما أمكن رصده وقياسه بطرق غير تدميرية في تاريخ الفحص، ولا يمثل ضمانًا مستقبليًا أو حكمًا قانونيًا أو شهادة سلامة إنشائية.'}
        </p>
        {r.exceptionNote && <p><b>استثناء موثق: </b>{r.exceptionNote}</p>}
        {r.changeReason && <p><b>سبب الإصدار {r.version}: </b>{r.changeReason}</p>}
        <table className="mt-2">
          <tbody>
            <tr><td className="font-semibold">أعدّه</td><td>{r.preparedBy ?? '—'}</td><td className="font-semibold">راجعه</td><td>{r.reviewedBy ?? '—'}</td><td className="font-semibold">اعتمده</td><td>{r.approvedBy ?? '—'}</td></tr>
          </tbody>
        </table>
      </div>

      <footer className="avoid mt-5 flex items-center justify-between gap-4 rounded bg-[#333335] p-4 text-white">
        <LogoMark light className="h-9 w-auto" />
        <div className="text-end text-[9pt]">
          <p className="opacity-80">نحن لا نكتفي بمظهر العقار، بل نهتم بالتفاصيل الفنية التي قد لا تظهر بالعين المجردة.</p>
          <b className="text-[#f4a62a]">FARJARgroup — From Inspection to Asset Care</b>
          {verifyUrl && <p dir="ltr" className="mt-1 text-[7.5pt] opacity-70">{verifyUrl}</p>}
        </div>
      </footer>
    </article>
  );
}
