import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAdmin } from '../../context/AdminAuth';
import { useTheme } from '../../context/ThemeContext';
import { api } from '../../lib/api';
import { cx } from '../../lib/format';
import { Logo } from '../layout/Logo';
import { Icon } from '../ui';
import { useAdminQuery } from './hooks';
import { GlobalSearch } from './GlobalSearch';
import { LiveProvider, useLive } from './live';
import type { DashboardStats } from './types';
import { LangSwitch, useI18n, type MessageKey } from '../../lib/i18n';
import { hasPerm } from '../../context/Auth';
import { NotificationsBell } from '../NotificationsBell';

type NavItem = { to: string; label: string; k?: MessageKey; end?: boolean; badge?: (s: DashboardStats) => number; perm: string[] };

const NAV: { group?: string; items: NavItem[] }[] = [
  {
    items: [
      { to: '/admin', label: 'لوحة التحكم', end: true, perm: ['dashboard.view'] },
      { to: '/admin/analytics', label: 'التحليل ولوحات الأقسام', perm: ['analytics.view', 'finance.view', 'crm.manage', 'hr.view', 'hr.manage', 'projects.view', 'reports.review', 'reports.approve', 'care.manage', 'services.requests', 'customers.view'] },
    ],
  },
  {
    group: 'العملاء والعقارات',
    items: [
      { to: '/admin/customers', label: 'العملاء', perm: ['customers.view'] },
      { to: '/admin/properties', label: 'العقارات', perm: ['properties.view', 'properties.manage'] },
      { to: '/admin/care', label: 'FARJAR CARE — الاشتراكات', perm: ['care.manage'] },
    ],
  },
  {
    group: 'التشغيل الفني',
    items: [
      { to: '/admin/service-requests', label: 'الحجوزات والزيارات', badge: (s) => s.newServiceRequests ?? 0, perm: ['services.requests'] },
      { to: '/admin/field', label: 'الزيارات الميدانية', end: true, perm: ['reports.fill', 'visits.all'] },
      { to: '/admin/field/customers', label: 'عملائي وعقاراتهم', perm: ['reports.fill'] },
      { to: '/admin/field/reports', label: 'تقاريري', perm: ['reports.fill'] },
      { to: '/admin/inspection', label: 'الفحوص الواردة للمراجعة', end: true, perm: ['reports.review', 'reports.approve'] },
      { to: '/admin/inspection-templates', label: 'نماذج الفحص والأوزان', perm: ['reports.approve'] },
      { to: '/admin/packages', label: 'إدارة الباقات', perm: ['services.manage'] },
      { to: '/admin/site-services', label: 'الخدمات والأسعار', perm: ['services.requests', 'services.manage'] },
      { to: '/admin/technicians', label: 'الفنيون', perm: ['bookings.manage', 'services.requests'] },
    ],
  },
  {
    group: 'المشاريع والتنفيذ',
    items: [
      { to: '/admin/projects', label: 'المشاريع', perm: ['projects.view', 'projects.manage'] },
      { to: '/admin/equipment', label: 'المعدات والعهد', perm: ['equipment.manage'] },
      { to: '/admin/inventory', label: 'المواد والمخزون', perm: ['inventory.manage'] },
      { to: '/admin/my-custody', label: 'عهدتي', perm: [] },
    ],
  },
  {
    group: 'الموارد البشرية',
    items: [
      { to: '/admin/hr', label: 'الموظفون والحضور', perm: ['hr.view', 'hr.manage', 'salaries.view'] },
      { to: '/admin/my-hr', label: 'بوابتي (حضور وإجازات)', perm: [] },
    ],
  },
  {
    group: 'الشركات والعقود',
    items: [
      { to: '/admin/corporate', label: 'طلبات الشركات', badge: (s) => s.pendingCorporate, perm: ['corporate.manage'] },
      { to: '/admin/contracts', label: 'عقود الشركات', k: 'admin.contracts', badge: (s) => s.expiringContracts, perm: ['corporate.manage'] },
      { to: '/admin/tenders', label: 'العطاءات', k: 'admin.tenders', perm: ['corporate.manage'] },
      { to: '/admin/bookings', label: 'حجوزات الخدمات القديمة', badge: (s) => s.newBookings, perm: ['bookings.manage'] },
    ],
  },
  {
    group: 'المالية والتقارير',
    items: [
      { to: '/admin/accounting', label: 'المالية والمحاسبة', perm: ['finance.view', 'finance.create', 'finance.approve'] },
      { to: '/admin/finance', label: 'كشوف حسابات العملاء', perm: ['payments.view'] },
      { to: '/admin/reports', label: 'التقارير', k: 'admin.reports', perm: ['reports.view'] },
    ],
  },
  {
    group: 'المحتوى والتسويق',
    items: [
      { to: '/admin/crm', label: 'العملاء المحتملون والمبيعات', perm: ['crm.manage'] },
      { to: '/admin/content', label: 'إدارة المحتوى', perm: ['cms.manage'] },
      { to: '/admin/newsletter', label: 'النشرة البريدية', perm: ['newsletter.manage'] },
    ],
  },
  {
    group: 'النظام',
    items: [
      { to: '/admin/users', label: 'المستخدمون والصلاحيات', perm: ['users.manage'] },
      { to: '/admin/settings', label: 'الإعدادات', perm: ['settings.manage'] },
      { to: '/admin/logs', label: 'السجلات', perm: ['audit.view'] },
      { to: '/admin/security', label: 'أمان الحساب', perm: [] },
    ],
  },
  {
    group: 'الأرشيف (المتجر والسوق — متوقف)',
    items: [
      { to: '/admin/orders', label: 'طلبات المتجر', perm: ['orders.view'] },
      { to: '/admin/products', label: 'المنتجات', perm: ['catalog.manage'] },
      { to: '/admin/vendors', label: 'الموردون', perm: ['suppliers.view', 'suppliers.manage'] },
      { to: '/admin/market', label: 'السوق الصناعي', end: true, perm: ['market.view', 'market.manage'] },
      { to: '/admin/supplier-finance', label: 'مالية الموردين', perm: ['payments.view'] },
      { to: '/admin/delivery', label: 'التوصيل والتحصيل', k: 'admin.delivery', perm: ['orders.view', 'delivery.manage', 'collections.view'] },
      { to: '/admin/insights', label: 'أداء المنصة', end: true, perm: ['insights.view'] },
    ],
  },
];

function Sidebar({ stats, onNavigate }: { stats: DashboardStats | null; onNavigate?: () => void }) {
  const { t } = useI18n();
  const { admin } = useAdmin();
  // القائمة حسب صلاحيات المستخدم (RBAC)؛ المجموعة الفارغة لا تظهر
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((n) => !n.perm.length || hasPerm(admin, ...n.perm)) })).filter((g) => g.items.length);
  return (
    <nav aria-label="قائمة لوحة التحكم" className="flex-1 overflow-y-auto px-3 py-4">
      {groups.map((g, gi) => (
        <div key={gi} className={cx(gi > 0 && 'mt-5')}>
          {g.group && <p className="mb-1.5 px-3 text-[11px] font-semibold tracking-wide text-inverse-fg/40">{g.group}</p>}
          <ul className="space-y-0.5">
            {g.items.map((n) => {
              const count = stats && n.badge ? n.badge(stats) : 0;
              return (
                <li key={n.to}>
                  <NavLink
                    to={n.to}
                    end={n.end}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      cx(
                        'relative flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[15px] transition-colors',
                        isActive
                          ? 'bg-inverse-2 font-semibold text-inverse-fg before:absolute before:inset-y-2 before:start-0 before:w-[3px] before:rounded-full before:bg-primary'
                          : 'text-inverse-fg/70 hover:bg-inverse-2/60 hover:text-inverse-fg',
                      )
                    }
                  >
                    <span>{n.k ? t(n.k) : n.label}</span>
                    {count > 0 && (
                      <span className="min-w-[1.5rem] rounded-full bg-primary px-1.5 text-center text-xs font-bold tabular-nums text-primary-fg">{count}</span>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function Shell() {
  const { admin, logout } = useAdmin();
  const { theme, toggle } = useTheme();
  const { unseen, clearUnseen, connected } = useLive();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const canDashboard = hasPerm(admin, 'dashboard.view');
  const { data: stats } = useAdminQuery(
    () => (canDashboard ? api.get<DashboardStats>('/admin/dashboard/stats') : Promise.resolve(null as unknown as DashboardStats)),
    [location.pathname, canDashboard],
    { live: true, keep: true },
  );

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (location.pathname === '/admin' || location.pathname === '/admin/') clearUnseen();
  }, [location.pathname, clearUnseen]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const onLogout = async () => {
    await logout();
    navigate('/admin/login', { replace: true });
  };

  return (
    <div className="min-h-screen bg-subtle/50">
      {/* الشريط الجانبي — سطح المكتب (يمين الشاشة في RTL) */}
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-64 flex-col bg-inverse lg:flex print:!hidden">
        <div className="flex h-16 items-center border-b border-inverse-fg/10 px-5">
          <Logo to="/admin" light className="[&_svg]:h-9" />
        </div>
        <Sidebar stats={stats} />
      </aside>

      {/* درج الجوال */}
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="القائمة">
          <div className="absolute inset-0 bg-black/45" onClick={() => setOpen(false)} aria-hidden />
          <aside className="anim-fade absolute inset-y-0 start-0 flex w-72 max-w-[85vw] flex-col bg-inverse shadow-overlay">
            <div className="flex h-16 items-center justify-between border-b border-inverse-fg/10 px-4">
              <Logo to="/admin" light className="[&_svg]:h-9" />
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-2 text-inverse-fg/70 hover:bg-inverse-2" aria-label="إغلاق القائمة">
                <Icon name="close" />
              </button>
            </div>
            <Sidebar stats={stats} onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className="lg:ps-64 print:!ps-0">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-line bg-surface px-3 sm:px-5 print:hidden">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="grid h-10 w-10 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-ink lg:hidden"
            aria-label="فتح القائمة"
          >
            <Icon name="menu" />
          </button>
          <div className="hidden flex-1 md:block"><GlobalSearch /></div>

          <div className="ms-auto flex items-center gap-1">
            <Link
              to="/admin"
              onClick={clearUnseen}
              className={cx(
                'flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm',
                unseen > 0 ? 'bg-brand-100 font-semibold text-brand-900 dark:bg-brand-500/20 dark:text-brand-200' : 'text-muted hover:bg-subtle',
              )}
              title={connected ? 'الإشعارات اللحظية متصلة' : 'الإشعارات اللحظية غير متصلة'}
            >
              <span className={cx('h-2 w-2 rounded-full', connected ? 'bg-success' : 'bg-line')} aria-hidden />
              {unseen > 0 ? (
                <>
                  جديد <span className="tabular-nums">{unseen}</span>
                </>
              ) : (
                <span className="hidden sm:inline">مباشر</span>
              )}
            </Link>
            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="hidden h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted hover:bg-subtle hover:text-ink sm:flex"
            >
              <Icon name="external" className="h-4 w-4" /> عرض الموقع
            </a>
            <NotificationsBell hrefFor={(n) => (n.orderId ? `/admin/delivery/orders/${n.orderId}` : null)} />
            <LangSwitch className="grid h-9 min-w-9 place-items-center rounded-lg px-2 text-sm font-semibold text-muted hover:bg-subtle hover:text-ink" />
            <button
              type="button"
              onClick={toggle}
              className="grid h-9 w-9 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-ink"
              aria-label={theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي'}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="h-5 w-5" />
            </button>
            <span className="mx-1 hidden h-6 w-px bg-line sm:block" aria-hidden />
            <span className="hidden max-w-[10rem] truncate text-sm font-medium sm:block">{admin?.name}</span>
            <button
              type="button"
              onClick={onLogout}
              className="flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted hover:bg-subtle hover:text-ink"
            >
              <Icon name="logout" className="h-4 w-4" />
              <span className="hidden sm:inline">خروج</span>
            </button>
          </div>
        </header>
        <main id="admin-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function AdminLayout() {
  return (
    <LiveProvider>
      <Shell />
    </LiveProvider>
  );
}
