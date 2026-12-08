import type { UserRole } from '@prisma/client';

/**
 * الصلاحيات (RBAC): قائمة ثابتة في الكود (تتطور مع الإصدارات)، ولكل مستخدم قائمته الفعلية
 * في قاعدة البيانات (User.permissions) يحددها الـ Super Admin، وتبدأ من صلاحيات دوره.
 * الـ Super Admin (ADMIN) يملك كل الصلاحيات دائمًا.
 */
export const PERMISSIONS = [
  'dashboard.view',
  'users.manage',
  'orders.view',
  'orders.manage',
  'orders.assign',
  'orders.editAmounts',
  'delivery.manage',
  'collections.view',
  'collections.settle',
  'proofs.edit',
  'customers.view',
  'customers.manage',
  'suppliers.view',
  'suppliers.manage',
  'catalog.manage',
  'market.view',
  'market.manage',
  'market.finance',
  'bookings.manage',
  /** طلبات المعاينات والصيانة: الحجوزات، الفنيين، التقارير وعروض أسعار الإصلاح */
  'services.requests',
  /** كتالوج الخدمات: الخدمات والأسعار والأجهزة والمناطق والزيارات المجمعة */
  'services.manage',
  'corporate.manage',
  'payments.view',
  'payments.manage',
  'reports.view',
  'settings.manage',
  'newsletter.manage',
  'audit.view',
  'driver.app',
  /** إحصائيات المنصة الشهرية ونمو المنصة (Super Admin فقط) */
  'insights.view',
  /** التميز الشهري والمكافآت والكوبونات (Super Admin فقط) */
  'rewards.manage',
  // ───── FARJAR OS ─────
  /** ملفات العقارات وجهات الاتصال */
  'properties.view',
  'properties.manage',
  /** دمج السجلات المكررة (عملاء وعقارات) */
  'records.merge',
  /** إدارة المحتوى: الأسئلة الشائعة والمقالات والصفحات والإعلانات */
  'cms.manage',
  /** تصدير البيانات (Excel/CSV/JSON) — يُسجَّل في سجل التدقيق */
  'data.export',
  /** توزيع الزيارات على الفرق وتغيير مواعيدها */
  'visits.assign',
  /** رؤية كل الزيارات (بدونها يرى الفني زياراته فقط) */
  'visits.all',
  /** تعبئة التقرير الفني وإرساله للمراجعة */
  'reports.fill',
  /** المراجعة والاعتماد الفني */
  'reports.review',
  /** الاعتماد النهائي للإصدار وتعديل أوزان التقييم ونماذج الفحص */
  'reports.approve',
  /** إنشاء عروض الأسعار وإرسالها */
  'quotes.manage',
  /** اعتماد عروض الأسعار للإرسال */
  'quotes.approve',
  'projects.view',
  'projects.manage',
  /** المعدات والعهد */
  'equipment.manage',
  /** المواد والمخزون والموردون */
  'inventory.manage',
  /** المالية: العرض، الإنشاء، الاعتماد (منفصلة) */
  'finance.view',
  'finance.create',
  'finance.approve',
  /** الموظفون والحضور والتقييمات */
  'hr.view',
  'hr.manage',
  /** الرواتب والمستحقات (حساسة) */
  'salaries.view',
  /** التسويق والعملاء المحتملون */
  'crm.manage',
  /** اشتراكات FARJAR CARE */
  'care.manage',
  /** لوحات التحليل ومؤشرات الأداء و80/20 */
  'analytics.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS] as Permission[];

/** صلاحيات لا تُمنح إلا للـ Super Admin (منع رفع الصلاحيات) */
const SUPER_ONLY: Permission[] = ['users.manage', 'insights.view', 'rewards.manage'];

/**
 * الأدوار الوظيفية في FARJAR OS (البند 18): كل دور حزمة صلاحيات افتراضية قابلة للتعديل لكل مستخدم.
 * المالك يأخذ دور ADMIN (كل الصلاحيات)، وباقي الأدوار STAFF بالصلاحيات المذكورة.
 */
export const JOB_ROLES = {
  OWNER: { label: 'مالك النظام', perms: [] as string[] },
  PARTNER: {
    label: 'شريك',
    perms: ['dashboard.view', 'analytics.view', 'reports.view', 'finance.view', 'projects.view', 'properties.view', 'customers.view', 'hr.view', 'audit.view'],
  },
  EXECUTIVE: {
    label: 'مدير تنفيذي',
    perms: [
      'dashboard.view', 'analytics.view', 'reports.view', 'customers.view', 'customers.manage', 'properties.view', 'properties.manage', 'records.merge',
      'services.requests', 'services.manage', 'visits.assign', 'visits.all', 'reports.review', 'reports.approve', 'quotes.manage', 'quotes.approve',
      'projects.view', 'projects.manage', 'equipment.manage', 'inventory.manage', 'finance.view', 'finance.approve', 'hr.view', 'hr.manage',
      'crm.manage', 'care.manage', 'cms.manage', 'data.export', 'audit.view', 'corporate.manage', 'settings.manage', 'payments.view',
    ],
  },
  DEPT_MANAGER: {
    label: 'مدير قسم',
    perms: ['dashboard.view', 'customers.view', 'properties.view', 'services.requests', 'visits.assign', 'visits.all', 'reports.review', 'projects.view', 'projects.manage', 'equipment.manage', 'hr.view'],
  },
  TECH_SUPERVISOR: {
    label: 'مشرف فني',
    perms: ['dashboard.view', 'customers.view', 'properties.view', 'services.requests', 'visits.assign', 'visits.all', 'reports.fill', 'reports.review', 'quotes.manage', 'projects.view', 'projects.manage', 'equipment.manage'],
  },
  TECHNICIAN: { label: 'فني / مفتش', perms: ['reports.fill'] },
  TEAM_LEAD: { label: 'قائد فريق', perms: ['reports.fill', 'projects.view'] },
  WORKER: { label: 'عامل', perms: ['projects.view'] },
  ACCOUNTANT: { label: 'محاسب', perms: ['dashboard.view', 'customers.view', 'finance.view', 'finance.create', 'payments.view', 'payments.manage', 'salaries.view', 'projects.view', 'data.export', 'reports.view'] },
  MARKETING: { label: 'موظف تسويق', perms: ['dashboard.view', 'crm.manage', 'customers.view', 'cms.manage', 'analytics.view'] },
  CUSTOMER_SERVICE: {
    label: 'خدمة عملاء',
    perms: ['dashboard.view', 'customers.view', 'customers.manage', 'properties.view', 'properties.manage', 'services.requests', 'crm.manage', 'care.manage', 'payments.view'],
  },
} as const;
export type JobRole = keyof typeof JOB_ROLES;
export const JOB_ROLE_KEYS = Object.keys(JOB_ROLES) as JobRole[];

/** ما يمكن منحه لكل دور (الحد الأقصى) */
const ALLOWED: Record<UserRole, Permission[]> = {
  ADMIN: ALL,
  STAFF: ALL.filter((p) => !SUPER_ONLY.includes(p) && p !== 'driver.app'),
  MANAGER: ALL.filter((p) => !SUPER_ONLY.includes(p) && p !== 'driver.app'),
  DRIVER: ['driver.app'],
};

/** الصلاحيات الافتراضية عند إنشاء مستخدم بهذا الدور */
export const ROLE_DEFAULTS: Record<UserRole, Permission[]> = {
  ADMIN: ALL,
  // موظف الإدارة: كل شيء عدا إدارة المستخدمين (كما كان يعمل قبل نظام الصلاحيات)
  STAFF: ALLOWED.STAFF,
  MANAGER: [
    'dashboard.view',
    'orders.view',
    'orders.manage',
    'orders.assign',
    'delivery.manage',
    'collections.view',
    'collections.settle',
    'customers.view',
    'suppliers.view',
    'market.view',
    'reports.view',
  ],
  DRIVER: ['driver.app'],
};

export function allowedFor(role: UserRole): Permission[] {
  return ALLOWED[role];
}

/** يقصر القائمة المطلوبة على ما يسمح به الدور ويزيل التكرار والقيم غير المعروفة */
export function sanitizePermissions(role: UserRole, list: string[]): Permission[] {
  const allowed = new Set(ALLOWED[role]);
  return [...new Set(list)].filter((p): p is Permission => allowed.has(p as Permission));
}

/** الصلاحيات الفعلية: الـ Super Admin كل شيء؛ القائمة الفارغة (حسابات قديمة) = صلاحيات الدور الافتراضية */
export function effectivePermissions(role: UserRole, stored: string[]): Permission[] {
  if (role === 'ADMIN') return ALL;
  if (!stored.length) return ROLE_DEFAULTS[role];
  return sanitizePermissions(role, stored);
}

/** أدوار لوحة التحكم (الإدارة) — موظف التوصيل له لوحته الخاصة */
export const STAFF_ROLES: UserRole[] = ['ADMIN', 'STAFF', 'MANAGER'];
