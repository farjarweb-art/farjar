import { Prisma, type PrismaClient } from '@prisma/client';

type Sec = { code: string; name: string; weight: number; critical?: boolean; items: (string | [string, true])[] };

/** أقسام الفحص الشامل — الأوزان المقترحة في وثيقة FARJAR OS (مجموعها 100)، والبنود من نموذج التقرير المعتمد. البند المعلّم أساسي. */
const FULL: Sec[] = [
  {
    code: 'A', name: 'الهيكل الإنشائي', weight: 25, critical: true,
    items: [['حالة الجسور والأعمدة الظاهرة', true], ['الشقوق والتصدعات (النوع، العرض، الاتجاه)', true], ['مؤشرات الهبوط أو الحركة', true], 'حالة الأسقف والبلاطات الظاهرة', 'مؤشرات الصدأ أو انكشاف التسليح', 'الواجهات والجدران الخارجية'],
  },
  {
    code: 'B', name: 'الرطوبة والعزل المائي وتصريف الأمطار', weight: 20,
    items: [['قياس رطوبة الجدران', true], 'مؤشرات الرطوبة الصاعدة', 'تبلور الأملاح والتقشر', ['مؤشرات تسرب المياه (بما فيها الحمامات والمطبخ)', true], ['عزل السطح وميول تصريف مياه الأمطار', true], 'مؤشرات العزل المائي المتاحة للفحص'],
  },
  {
    code: 'C', name: 'المياه والصرف', weight: 15,
    items: [['ضغط شبكة المياه', true], ['مؤشرات التسريب في المواسير', true], 'حالة التمديدات الظاهرة', ['كفاءة التصريف ومؤشرات الانسداد أو الارتداد', true], 'حالة الخلاطات والأدوات الصحية', 'خزانات المياه وتثبيتها والسخان'],
  },
  {
    code: 'D', name: 'الكهرباء', weight: 15, critical: true,
    items: [['حالة لوحة التوزيع الكهربائية', true], ['القواطع وأجهزة الحماية (بما فيها قاطع التسرب RCD)', true], 'التوصيلات الظاهرة', ['التأريض المتاح للفحص', true], 'مؤشرات الأحمال وارتفاع الحرارة', 'سلامة نقاط الكهرباء والمفاتيح'],
  },
  {
    code: 'E', name: 'التكييف والتهوية', weight: 10,
    items: ['كفاءة الشفط في الحمامات والمطبخ', 'التهوية الطبيعية للغرف', 'حالة وحدات التكييف وتصريف مياهها', 'مستوى الضوضاء'],
  },
  {
    code: 'F', name: 'الواجهات والأبواب والنوافذ والتشطيبات', weight: 5,
    items: ['القصارة والدهان', 'الأرضيات والبلاط', 'الجدران الداخلية والفواصل', 'الأبواب والنوافذ وإحكام إغلاقها', 'الأسقف المستعارة والديكورات'],
  },
  {
    code: 'G', name: 'السلامة العامة والغاز والحريق والمناطق الخارجية', weight: 10, critical: true,
    items: [['تمديدات الغاز والوصلات والمنظمات', true], 'موقع الأسطوانات أو العداد وتهويته', ['كشف تسرب الغاز', true], 'مخارج ومسارات الحركة', 'مؤشرات السلامة من الحريق (كواشف، طفايات)', 'الحواجز والدرابزين', 'المناطق الخارجية والأسوار', 'أنظمة الطاقة الشمسية (إن وجدت)'],
  },
];

const pick = (code: string, weight = 100): Sec => ({ ...FULL.find((s) => s.code === code)!, weight });

const TEMPLATES: { slug: string; name: string; description: string; sections: Sec[] }[] = [
  { slug: 'pre-purchase', name: 'تقرير فحص عقار قبل الشراء', description: 'فحص شامل للحالة الفنية الظاهرة قبل قرار الشراء', sections: FULL },
  { slug: 'existing-property', name: 'تقرير فحص عقار قائم', description: 'فحص شامل لعقار مأهول أو مستخدم', sections: FULL },
  {
    slug: 'problem-diagnosis', name: 'تقرير تشخيص مشكلة محددة', description: 'تشخيص مشكلة بعينها — تُسجَّل كل مشكلة بموقعها وسببها ودرجة الثقة',
    sections: [{ code: 'P', name: 'تشخيص المشكلة', weight: 100, items: [['وصف المشكلة ومكانها', true], ['القياسات ذات العلاقة', true], 'امتداد الضرر', 'المصدر المحتمل', 'مؤشرات السلامة المرتبطة'] }],
  },
  { slug: 'moisture', name: 'تقرير فحص الرطوبة والتسربات', description: 'كاميرا حرارية وقياس رطوبة وكشف تسربات', sections: [pick('B', 60), pick('C', 40)] },
  { slug: 'electrical', name: 'تقرير فحص الكهرباء', description: 'لوحة التوزيع والحماية والتأريض والأحمال', sections: [pick('D')] },
  { slug: 'water-drainage', name: 'تقرير فحص المياه والصرف', description: 'ضغط الشبكة والتسريب والتصريف والخزانات', sections: [pick('C')] },
  { slug: 'hvac', name: 'تقرير فحص التكييف والتهوية', description: 'الشفط والتهوية ووحدات التكييف والضوضاء', sections: [pick('E')] },
  {
    slug: 'repair-followup', name: 'تقرير متابعة إصلاح', description: 'متابعة تنفيذ أعمال الإصلاح ومطابقتها',
    sections: [{ code: 'R', name: 'متابعة الإصلاح', weight: 100, items: [['مطابقة العمل لعرض السعر والمواصفات', true], ['معالجة الملاحظة الأصلية', true], 'جودة المواد', 'جودة التنفيذ', 'النظافة بعد العمل', 'توثيق الصور قبل وبعد'] }],
  },
  {
    slug: 'recheck', name: 'تقرير إعادة فحص', description: 'إعادة فحص بعد المعالجة أو عند تكرار المشكلة',
    sections: [{ code: 'K', name: 'إعادة الفحص', weight: 100, items: [['معالجة الملاحظات السابقة', true], ['القياسات بعد المعالجة', true], 'مؤشرات تكرار المشكلة', 'ملاحظات جديدة'] }],
  },
  { slug: 'periodic-care', name: 'تقرير فحص دوري (FARJAR CARE)', description: 'زيارة دورية ضمن اشتراك الصيانة', sections: FULL },
];

export async function seedTemplates(prisma: PrismaClient) {
  const marker = 'seed_templates_v1';
  if (await prisma.counter.findUnique({ where: { key: marker } })) return;
  let order = 0;
  for (const t of TEMPLATES) {
    if (await prisma.inspectionTemplate.findUnique({ where: { slug: t.slug } })) continue;
    await prisma.inspectionTemplate.create({
      data: {
        slug: t.slug,
        name: t.name,
        description: t.description,
        sortOrder: order++,
        sections: {
          create: t.sections.map((s, si) => ({
            code: s.code,
            name: s.name,
            weight: new Prisma.Decimal(s.weight),
            critical: Boolean(s.critical),
            sortOrder: si,
            items: { create: s.items.map((it, ii) => (Array.isArray(it) ? { name: it[0], essential: true, sortOrder: ii } : { name: it, sortOrder: ii })) },
          })),
        },
      },
    });
  }
  await prisma.counter.create({ data: { key: marker, value: TEMPLATES.length } });
  console.log('✓ نماذج الفحص العشرة');
}
