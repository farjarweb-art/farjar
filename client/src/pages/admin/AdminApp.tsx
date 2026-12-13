import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AdminLayout } from '../../components/admin/AdminLayout';
import { AdminPage } from '../../components/admin/ui';
import { ButtonLink, EmptyState, Skeleton } from '../../components/ui';
import { AdminAuthProvider, useAdmin } from '../../context/AdminAuth';
import { hasPerm, isDriverUser, useAuth } from '../../context/Auth';
import { usePrefetchRoutes } from '../../lib/prefetch';

const P = {
  Login: () => import('./Login'),
  Dashboard: () => import('./Dashboard'),
  Bookings: () => import('./Bookings'),
  BookingDetail: () => import('./BookingDetail'),
  Orders: () => import('./Orders'),
  OrderDetail: () => import('./OrderDetail'),
  Products: () => import('./Products'),
  ProductEditor: () => import('./ProductEditor'),
  Categories: () => import('./Categories'),
  Corporate: () => import('./Corporate'),
  CorporateDetail: () => import('./CorporateDetail'),
  Contracts: () => import('./Contracts'),
  Finance: () => import('./Finance'),
  Customers: () => import('./Customers'),
  CustomerDetail: () => import('./CustomerDetail'),
  Technicians: () => import('./Technicians'),
  ServiceRequests: () => import('./ServiceRequests'),
  ServiceRequestDetail: () => import('./ServiceRequestDetail'),
  ServiceRequestPrint: () => import('./ServiceRequestPrint'),
  SiteServices: () => import('./SiteServices'),
  Packages: () => import('./Packages'),
  InspectionTemplates: () => import('./InspectionTemplates'),
  InspectionPrint: () => import('./InspectionPrint'),
  InspectionReport: () => import('./InspectionReport'),
  FieldList: () => import('./Field').then((m) => ({ default: m.FieldList })),
  FieldVisit: () => import('./Field').then((m) => ({ default: m.FieldVisit })),
  InspectionQueue: () => import('./Field').then((m) => ({ default: m.InspectionQueue })),
  MyReports: () => import('./Field').then((m) => ({ default: m.MyReports })),
  FieldCustomers: () => import('./Field').then((m) => ({ default: m.FieldCustomers })),
  FieldCustomer: () => import('./Field').then((m) => ({ default: m.FieldCustomer })),
  FieldProperty: () => import('./Field').then((m) => ({ default: m.FieldProperty })),
  Security: () => import('./Security'),
  AnalyticsBoard: () => import('./Analytics'),
  ParetoReport: () => import('./Analytics').then((m) => ({ default: m.ParetoReport })),
  Leads: () => import('./CRM'),
  LeadDetail: () => import('./CRM').then((m) => ({ default: m.LeadDetail })),
  CrmStats: () => import('./CRM').then((m) => ({ default: m.CrmStats })),
  Campaigns: () => import('./CRM').then((m) => ({ default: m.Campaigns })),
  Deliveries: () => import('./CRM').then((m) => ({ default: m.Deliveries })),
  CareContracts: () => import('./Care'),
  CarePlans: () => import('./Care').then((m) => ({ default: m.CarePlans })),
  CareContractDetail: () => import('./Care').then((m) => ({ default: m.CareContractDetail })),
  AccountingOverview: () => import('./Accounting'),
  Invoices: () => import('./Accounting').then((m) => ({ default: m.Invoices })),
  InvoiceDetail: () => import('./Accounting').then((m) => ({ default: m.InvoiceDetail })),
  InvoicePrint: () => import('./Accounting').then((m) => ({ default: m.InvoicePrint })),
  Receipts: () => import('./Accounting').then((m) => ({ default: m.Receipts })),
  ReceiptPrint: () => import('./Accounting').then((m) => ({ default: m.ReceiptPrint })),
  Vouchers: () => import('./Accounting').then((m) => ({ default: m.Vouchers })),
  Accounts: () => import('./Accounting').then((m) => ({ default: m.Accounts })),
  Employees: () => import('./HR'),
  EmployeeDetail: () => import('./HR').then((m) => ({ default: m.EmployeeDetail })),
  AttendanceReport: () => import('./HR').then((m) => ({ default: m.AttendanceReport })),
  Leaves: () => import('./HR').then((m) => ({ default: m.Leaves })),
  Payroll: () => import('./HR').then((m) => ({ default: m.Payroll })),
  PayrollDetail: () => import('./HR').then((m) => ({ default: m.PayrollDetail })),
  HrSettings: () => import('./HR').then((m) => ({ default: m.HrSettings })),
  MyHr: () => import('./HR').then((m) => ({ default: m.MyHr })),
  Projects: () => import('./Projects'),
  ProjectDetail: () => import('./Projects').then((m) => ({ default: m.ProjectDetail })),
  Equipment: () => import('./Assets'),
  EquipmentDetail: () => import('./Assets').then((m) => ({ default: m.EquipmentDetail })),
  Inventory: () => import('./Assets').then((m) => ({ default: m.Inventory })),
  MyCustody: () => import('./Assets').then((m) => ({ default: m.MyCustody })),
  ContentAdmin: () => import('./Content'),
  PropertyDetail: () => import('./PropertyDetail'),
  Properties: () => import('./Properties'),
  Settings: () => import('./Settings'),
  Logs: () => import('./Logs'),
  Newsletter: () => import('./Newsletter'),
  Vendors: () => import('./Vendors'),
  VendorDetail: () => import('./VendorDetail'),
  ContractDetail: () => import('./ContractDetail'),
  Tenders: () => import('./Tenders'),
  TenderDetail: () => import('./TenderDetail'),
  Delivery: () => import('./Delivery'),
  Reports: () => import('./Reports'),
  PlatformFees: () => import('./PlatformFees'),
  SupplierFinance: () => import('./SupplierFinance'),
  SupplierFinanceDetail: () => import('./SupplierFinanceDetail'),
  Users: () => import('./Users'),
  DeliveryOrderDetail: () => import('./DeliveryOrderDetail'),
  DeliveryOrderNew: () => import('./DeliveryOrderNew'),
  MarketOverview: () => import('./market/MarketOverview'),
  InsightsPerformance: () => import('./insights/Performance'),
  InsightsRecognition: () => import('./insights/Recognition'),
  InsightsRewards: () => import('./insights/Rewards'),
  InsightsArchive: () => import('./insights/Archive'),
  MarketSuppliers: () => import('./market/MarketSuppliers').then((m) => ({ default: m.MarketSuppliers })),
  MarketSupplierDetail: () => import('./market/MarketSuppliers').then((m) => ({ default: m.MarketSupplierDetail })),
  MarketRfqs: () => import('./market/MarketRfqs').then((m) => ({ default: m.MarketRfqs })),
  MarketRfqDetail: () => import('./market/MarketRfqs').then((m) => ({ default: m.MarketRfqDetail })),
  MarketPlans: () => import('./market/MarketConfig').then((m) => ({ default: m.MarketPlans })),
  MarketCommissions: () => import('./market/MarketConfig').then((m) => ({ default: m.MarketCommissions })),
  MarketAds: () => import('./market/MarketConfig').then((m) => ({ default: m.MarketAds })),
  MarketInvoices: () => import('./market/MarketConfig').then((m) => ({ default: m.MarketInvoices })),
  MarketReviews: () => import('./market/MarketConfig').then((m) => ({ default: m.MarketReviews })),
};

const Login = lazy(P.Login);
const Dashboard = lazy(P.Dashboard);
const Bookings = lazy(P.Bookings);
const BookingDetail = lazy(P.BookingDetail);
const Orders = lazy(P.Orders);
const OrderDetail = lazy(P.OrderDetail);
const Products = lazy(P.Products);
const ProductEditor = lazy(P.ProductEditor);
const Categories = lazy(P.Categories);
const Corporate = lazy(P.Corporate);
const CorporateDetail = lazy(P.CorporateDetail);
const Contracts = lazy(P.Contracts);
const Finance = lazy(P.Finance);
const PlatformFees = lazy(P.PlatformFees);
const SupplierFinance = lazy(P.SupplierFinance);
const SupplierFinanceDetail = lazy(P.SupplierFinanceDetail);
const Customers = lazy(P.Customers);
const CustomerDetail = lazy(P.CustomerDetail);
const Technicians = lazy(P.Technicians);
const ServiceRequests = lazy(P.ServiceRequests);
const ServiceRequestDetail = lazy(P.ServiceRequestDetail);
const ServiceRequestPrint = lazy(P.ServiceRequestPrint);
const SiteServices = lazy(P.SiteServices);
const PackagesAdmin = lazy(P.Packages);
const InspectionTemplatesPage = lazy(P.InspectionTemplates);
const InspectionPrintPage = lazy(P.InspectionPrint);
const InspectionReportPage = lazy(P.InspectionReport);
const FieldListPage = lazy(P.FieldList);
const FieldVisitPage = lazy(P.FieldVisit);
const InspectionQueuePage = lazy(P.InspectionQueue);
const MyReportsPage = lazy(P.MyReports);
const FieldCustomersPage = lazy(P.FieldCustomers);
const FieldCustomerPage = lazy(P.FieldCustomer);
const FieldPropertyPage = lazy(P.FieldProperty);
const SecurityPage = lazy(P.Security);
const AnalyticsBoardPage = lazy(P.AnalyticsBoard);
const ParetoReportPage = lazy(P.ParetoReport);
const LeadsPage = lazy(P.Leads);
const LeadDetailPage = lazy(P.LeadDetail);
const CrmStatsPage = lazy(P.CrmStats);
const CampaignsPage = lazy(P.Campaigns);
const DeliveriesPage = lazy(P.Deliveries);
const CareContractsPage = lazy(P.CareContracts);
const CarePlansPage = lazy(P.CarePlans);
const CareContractDetailPage = lazy(P.CareContractDetail);
const AccountingOverviewPage = lazy(P.AccountingOverview);
const InvoicesPage = lazy(P.Invoices);
const InvoiceDetailPage = lazy(P.InvoiceDetail);
const InvoicePrintPage = lazy(P.InvoicePrint);
const ReceiptsPage = lazy(P.Receipts);
const ReceiptPrintPage = lazy(P.ReceiptPrint);
const VouchersPage = lazy(P.Vouchers);
const AccountsPage = lazy(P.Accounts);
const EmployeesPage = lazy(P.Employees);
const EmployeeDetailPage = lazy(P.EmployeeDetail);
const AttendanceReportPage = lazy(P.AttendanceReport);
const LeavesPage = lazy(P.Leaves);
const PayrollPage = lazy(P.Payroll);
const PayrollDetailPage = lazy(P.PayrollDetail);
const HrSettingsPage = lazy(P.HrSettings);
const MyHrPage = lazy(P.MyHr);
const ProjectsPage = lazy(P.Projects);
const ProjectDetailPage = lazy(P.ProjectDetail);
const EquipmentPage = lazy(P.Equipment);
const EquipmentDetailPage = lazy(P.EquipmentDetail);
const InventoryPage = lazy(P.Inventory);
const MyCustodyPage = lazy(P.MyCustody);
const ContentAdminPage = lazy(P.ContentAdmin);
const PropertyDetailPage = lazy(P.PropertyDetail);
const PropertiesPage = lazy(P.Properties);
const Settings = lazy(P.Settings);
const Logs = lazy(P.Logs);
const Newsletter = lazy(P.Newsletter);
const Vendors = lazy(P.Vendors);
const VendorDetail = lazy(P.VendorDetail);
const ContractDetail = lazy(P.ContractDetail);
const Tenders = lazy(P.Tenders);
const TenderDetail = lazy(P.TenderDetail);
const Delivery = lazy(P.Delivery);
const Reports = lazy(P.Reports);
const Users = lazy(P.Users);
const DeliveryOrderDetail = lazy(P.DeliveryOrderDetail);
const DeliveryOrderNew = lazy(P.DeliveryOrderNew);
const MarketOverview = lazy(P.MarketOverview);
const InsightsPerformance = lazy(P.InsightsPerformance);
const InsightsRecognition = lazy(P.InsightsRecognition);
const InsightsRewards = lazy(P.InsightsRewards);
const InsightsArchive = lazy(P.InsightsArchive);
const MarketSuppliers = lazy(P.MarketSuppliers);
const MarketSupplierDetail = lazy(P.MarketSupplierDetail);
const MarketRfqs = lazy(P.MarketRfqs);
const MarketRfqDetail = lazy(P.MarketRfqDetail);
const MarketPlans = lazy(P.MarketPlans);
const MarketCommissions = lazy(P.MarketCommissions);
const MarketAds = lazy(P.MarketAds);
const MarketInvoices = lazy(P.MarketInvoices);
const MarketReviews = lazy(P.MarketReviews);

/** هيكل تحميل بشكل لوحة التحكم (أثناء التحقق من الجلسة) */
function ShellSkeleton() {
  return (
    <div className="min-h-screen bg-bg" role="status" aria-label="جاري التحميل">
      <div className="fixed inset-y-0 start-0 hidden w-64 border-e border-line bg-surface p-5 lg:block">
        <Skeleton className="mb-8 h-9 w-32" />
        {Array.from({ length: 9 }).map((_, i) => (
          <Skeleton key={i} className="mb-3 h-8 w-full" />
        ))}
      </div>
      <div className="lg:ps-64">
        <div className="h-16 border-b border-line bg-surface" />
        <div className="p-6">
          <Skeleton className="mb-6 h-8 w-48" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-24 rounded-2xl" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function PageFallback() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8" role="status" aria-label="جاري التحميل">
      <Skeleton className="mb-6 h-8 w-48" />
      <Skeleton className="mb-4 h-16 rounded-2xl" />
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  );
}

function WarmAdmin() {
  usePrefetchRoutes(ADMIN_PREFETCH);
  return null;
}

function Protected() {
  const { admin, loading } = useAdmin();
  const { user } = useAuth();
  const location = useLocation();
  if (loading) return <ShellSkeleton />;
  // موظف التوصيل له لوحته الخاصة
  if (isDriverUser(user)) return <Navigate to="/driver" replace />;
  if (!admin) return <Navigate to="/admin/login" replace state={{ from: location.pathname + location.search }} />;
  return (
    <>
      <WarmAdmin />
      <AdminLayout />
    </>
  );
}

function NotFound() {
  return (
    <AdminPage title="الصفحة غير موجودة">
      <EmptyState title="لم نجد هذه الصفحة" description="ربما تغيّر الرابط." action={<ButtonLink to="/admin">العودة للوحة التحكم</ButtonLink>} />
    </AdminPage>
  );
}

const s = (el: JSX.Element) => <Suspense fallback={<PageFallback />}>{el}</Suspense>;

/** الصفحة الأولى: لوحة التحكم لمن يملك صلاحيتها، وإلا لوحة التوصيل */
function Home() {
  const { admin } = useAdmin();
  if (!hasPerm(admin, 'dashboard.view')) {
    // الصفحة الأولى حسب الدور: الفني لزياراته، المحاسب للمالية، وهكذا
    const home = hasPerm(admin, 'reports.fill') ? '/admin/field' : hasPerm(admin, 'projects.view') ? '/admin/projects' : hasPerm(admin, 'finance.view') ? '/admin/finance' : '/admin/delivery';
    return <Navigate to={home} replace />;
  }
  return s(<Dashboard />);
}

/** تحميل مسبق لصفحات اللوحة (عند المرور على الروابط، وصفحات القوائم بعد الدخول) */
const ADMIN_PREFETCH: [RegExp, () => Promise<unknown>, boolean][] = [
  [/^\/admin\/bookings\/?$/, P.Bookings, true],
  [/^\/admin\/bookings\/[^/]+\/?$/, P.BookingDetail, false],
  [/^\/admin\/orders\/?$/, P.Orders, true],
  [/^\/admin\/orders\/[^/]+\/?$/, P.OrderDetail, false],
  [/^\/admin\/products\/?$/, P.Products, true],
  [/^\/admin\/products\/new\/?$/, P.ProductEditor, false],
  [/^\/admin\/products\/[^/]+\/?$/, P.ProductEditor, false],
  [/^\/admin\/categories\/?$/, P.Categories, true],
  [/^\/admin\/corporate\/?$/, P.Corporate, true],
  [/^\/admin\/corporate\/[^/]+\/?$/, P.CorporateDetail, false],
  [/^\/admin\/contracts\/?$/, P.Contracts, true],
  [/^\/admin\/contracts\/[^/]+\/?$/, P.ContractDetail, false],
  [/^\/admin\/tenders\/?$/, P.Tenders, true],
  [/^\/admin\/tenders\/[^/]+\/?$/, P.TenderDetail, false],
  [/^\/admin\/delivery\/?$/, P.Delivery, true],
  [/^\/admin\/delivery\/new\/?$/, P.DeliveryOrderNew, false],
  [/^\/admin\/delivery\/orders\/[^/]+\/?$/, P.DeliveryOrderDetail, false],
  [/^\/admin\/users\/?$/, P.Users, true],
  [/^\/admin\/reports\/?$/, P.Reports, true],
  [/^\/admin\/finance\/?$/, P.Finance, true],
  [/^\/admin\/fees\/?$/, P.PlatformFees, true],
  [/^\/admin\/supplier-finance\/?$/, P.SupplierFinance, true],
  [/^\/admin\/supplier-finance\/[^/]+\/?$/, P.SupplierFinanceDetail, false],
  [/^\/admin\/customers\/?$/, P.Customers, true],
  [/^\/admin\/customers\/[^/]+\/?$/, P.CustomerDetail, false],
  [/^\/admin\/technicians\/?$/, P.Technicians, true],
  [/^\/admin\/service-requests\/?$/, P.ServiceRequests, true],
  [/^\/admin\/service-requests\/[^/]+$/, P.ServiceRequestDetail, false],
  [/^\/admin\/site-services/, P.SiteServices, false],
    [/^\/admin\/packages/, P.Packages, false],
  [/^\/admin\/inspection-templates\/?$/, P.InspectionTemplates, false],
  [/^\/admin\/inspection\/[^\/]+\/print\/?$/, P.InspectionPrint, false],
  [/^\/admin\/inspection\/[^\/]+\/?$/, P.InspectionReport, false],
  [/^\/admin\/security\/?$/, P.Security, false],
  [/^\/admin\/analytics\/?$/, P.AnalyticsBoard, false],
  [/^\/admin\/analytics\/[^\/]+\/?$/, P.AnalyticsBoard, false],
  [/^\/admin\/analytics-pareto\/?$/, P.ParetoReport, false],
  [/^\/admin\/crm\/?$/, P.Leads, false],
  [/^\/admin\/crm\/leads\/[^\/]+\/?$/, P.LeadDetail, false],
  [/^\/admin\/crm\/stats\/?$/, P.CrmStats, false],
  [/^\/admin\/crm\/campaigns\/?$/, P.Campaigns, false],
  [/^\/admin\/crm\/deliveries\/?$/, P.Deliveries, false],
  [/^\/admin\/care\/?$/, P.CareContracts, false],
  [/^\/admin\/care\/plans\/?$/, P.CarePlans, false],
  [/^\/admin\/care\/contracts\/[^\/]+\/?$/, P.CareContractDetail, false],
  [/^\/admin\/accounting\/?$/, P.AccountingOverview, false],
  [/^\/admin\/accounting\/invoices\/?$/, P.Invoices, false],
  [/^\/admin\/accounting\/invoices\/[^\/]+\/?$/, P.InvoiceDetail, false],
  [/^\/admin\/accounting\/invoices\/[^\/]+\/print\/?$/, P.InvoicePrint, false],
  [/^\/admin\/accounting\/receipts\/?$/, P.Receipts, false],
  [/^\/admin\/accounting\/receipts\/[^\/]+\/print\/?$/, P.ReceiptPrint, false],
  [/^\/admin\/accounting\/vouchers\/?$/, P.Vouchers, false],
  [/^\/admin\/accounting\/accounts\/?$/, P.Accounts, false],
  [/^\/admin\/hr\/?$/, P.Employees, false],
  [/^\/admin\/hr\/employees\/[^\/]+\/?$/, P.EmployeeDetail, false],
  [/^\/admin\/hr\/attendance\/?$/, P.AttendanceReport, false],
  [/^\/admin\/hr\/leaves\/?$/, P.Leaves, false],
  [/^\/admin\/hr\/payroll\/?$/, P.Payroll, false],
  [/^\/admin\/hr\/payroll\/[^\/]+\/?$/, P.PayrollDetail, false],
  [/^\/admin\/hr\/settings\/?$/, P.HrSettings, false],
  [/^\/admin\/my-hr\/?$/, P.MyHr, false],
  [/^\/admin\/projects\/?$/, P.Projects, false],
  [/^\/admin\/projects\/[^\/]+\/?$/, P.ProjectDetail, false],
  [/^\/admin\/equipment\/?$/, P.Equipment, false],
  [/^\/admin\/equipment\/[^\/]+\/?$/, P.EquipmentDetail, false],
  [/^\/admin\/inventory\/?$/, P.Inventory, false],
  [/^\/admin\/my-custody\/?$/, P.MyCustody, false],
  [/^\/admin\/content\/?$/, P.ContentAdmin, false],
  [/^\/admin\/properties\/[^\/]+\/?$/, P.PropertyDetail, false],
  [/^\/admin\/properties\/?$/, P.Properties, false],
  [/^\/admin\/settings\/?$/, P.Settings, true],
  [/^\/admin\/logs\/?$/, P.Logs, true],
  [/^\/admin\/newsletter\/?$/, P.Newsletter, false],
  [/^\/admin\/vendors\/?$/, P.Vendors, true],
  [/^\/admin\/vendors\/[^/]+\/?$/, P.VendorDetail, false],
  [/^\/admin\/market\/?$/, P.MarketOverview, true],
  [/^\/admin\/insights\/?$/, P.InsightsPerformance, true],
  [/^\/admin\/insights\/recognition\/?$/, P.InsightsRecognition, true],
  [/^\/admin\/insights\/rewards\/?$/, P.InsightsRewards, true],
  [/^\/admin\/insights\/archive\/?$/, P.InsightsArchive, false],
  [/^\/admin\/market\/suppliers\/?$/, P.MarketSuppliers, true],
  [/^\/admin\/market\/suppliers\/[^/]+\/?$/, P.MarketSupplierDetail, false],
  [/^\/admin\/market\/rfqs\/?$/, P.MarketRfqs, true],
  [/^\/admin\/market\/rfqs\/[^/]+\/?$/, P.MarketRfqDetail, false],
  [/^\/admin\/market\/plans\/?$/, P.MarketPlans, true],
  [/^\/admin\/market\/commissions\/?$/, P.MarketCommissions, true],
  [/^\/admin\/market\/ads\/?$/, P.MarketAds, true],
  [/^\/admin\/market\/invoices\/?$/, P.MarketInvoices, true],
  [/^\/admin\/market\/reviews\/?$/, P.MarketReviews, true],
];

export default function AdminApp() {
  return (
    <AdminAuthProvider>
      <Routes>
        <Route
          path="login"
          element={
            <Suspense fallback={<ShellSkeleton />}>
              <Login />
            </Suspense>
          }
        />
        <Route element={<Protected />}>
          <Route index element={<Home />} />
          <Route path="bookings" element={s(<Bookings />)} />
          <Route path="bookings/:id" element={s(<BookingDetail />)} />
          <Route path="service-requests" element={s(<ServiceRequests />)} />
          <Route path="service-requests/:id" element={s(<ServiceRequestDetail />)} />
          <Route path="service-requests/:id/print" element={s(<ServiceRequestPrint />)} />
          <Route path="site-services" element={s(<SiteServices />)} />
          <Route path="packages" element={s(<PackagesAdmin />)} />
          <Route path="inspection-templates" element={s(<InspectionTemplatesPage />)} />
          <Route path="inspection/:id/print" element={s(<InspectionPrintPage />)} />
          <Route path="inspection/:id" element={s(<InspectionReportPage />)} />
          <Route path="field" element={s(<FieldListPage />)} />
          <Route path="field/customers" element={s(<FieldCustomersPage />)} />
          <Route path="field/customers/:id" element={s(<FieldCustomerPage />)} />
          <Route path="field/properties/:id" element={s(<FieldPropertyPage />)} />
          <Route path="field/reports" element={s(<MyReportsPage />)} />
          <Route path="field/:id" element={s(<FieldVisitPage />)} />
          <Route path="inspection" element={s(<InspectionQueuePage />)} />
          <Route path="security" element={s(<SecurityPage />)} />
          <Route path="analytics" element={s(<AnalyticsBoardPage />)} />
          <Route path="analytics/:key" element={s(<AnalyticsBoardPage />)} />
          <Route path="analytics-pareto" element={s(<ParetoReportPage />)} />
          <Route path="crm" element={s(<LeadsPage />)} />
          <Route path="crm/leads/:id" element={s(<LeadDetailPage />)} />
          <Route path="crm/stats" element={s(<CrmStatsPage />)} />
          <Route path="crm/campaigns" element={s(<CampaignsPage />)} />
          <Route path="crm/deliveries" element={s(<DeliveriesPage />)} />
          <Route path="care" element={s(<CareContractsPage />)} />
          <Route path="care/plans" element={s(<CarePlansPage />)} />
          <Route path="care/contracts/:id" element={s(<CareContractDetailPage />)} />
          <Route path="accounting" element={s(<AccountingOverviewPage />)} />
          <Route path="accounting/invoices" element={s(<InvoicesPage />)} />
          <Route path="accounting/invoices/:id" element={s(<InvoiceDetailPage />)} />
          <Route path="accounting/invoices/:id/print" element={s(<InvoicePrintPage />)} />
          <Route path="accounting/receipts" element={s(<ReceiptsPage />)} />
          <Route path="accounting/receipts/:id/print" element={s(<ReceiptPrintPage />)} />
          <Route path="accounting/vouchers" element={s(<VouchersPage />)} />
          <Route path="accounting/accounts" element={s(<AccountsPage />)} />
          <Route path="hr" element={s(<EmployeesPage />)} />
          <Route path="hr/employees/:id" element={s(<EmployeeDetailPage />)} />
          <Route path="hr/attendance" element={s(<AttendanceReportPage />)} />
          <Route path="hr/leaves" element={s(<LeavesPage />)} />
          <Route path="hr/payroll" element={s(<PayrollPage />)} />
          <Route path="hr/payroll/:id" element={s(<PayrollDetailPage />)} />
          <Route path="hr/settings" element={s(<HrSettingsPage />)} />
          <Route path="my-hr" element={s(<MyHrPage />)} />
          <Route path="projects" element={s(<ProjectsPage />)} />
          <Route path="projects/:id" element={s(<ProjectDetailPage />)} />
          <Route path="equipment" element={s(<EquipmentPage />)} />
          <Route path="equipment/:id" element={s(<EquipmentDetailPage />)} />
          <Route path="inventory" element={s(<InventoryPage />)} />
          <Route path="my-custody" element={s(<MyCustodyPage />)} />
          <Route path="content" element={s(<ContentAdminPage />)} />
          <Route path="properties/:id" element={s(<PropertyDetailPage />)} />
          <Route path="properties" element={s(<PropertiesPage />)} />
          <Route path="orders" element={s(<Orders />)} />
          <Route path="orders/:id" element={s(<OrderDetail />)} />
          <Route path="products" element={s(<Products />)} />
          <Route path="products/new" element={s(<ProductEditor />)} />
          <Route path="products/:id" element={s(<ProductEditor />)} />
          <Route path="categories" element={s(<Categories />)} />
          <Route path="corporate" element={s(<Corporate />)} />
          <Route path="corporate/:id" element={s(<CorporateDetail />)} />
          <Route path="contracts" element={s(<Contracts />)} />
          <Route path="contracts/:id" element={s(<ContractDetail />)} />
          <Route path="tenders" element={s(<Tenders />)} />
          <Route path="tenders/:id" element={s(<TenderDetail />)} />
          <Route path="delivery" element={s(<Delivery />)} />
          <Route path="delivery/new" element={s(<DeliveryOrderNew />)} />
          <Route path="delivery/orders/:id" element={s(<DeliveryOrderDetail />)} />
          <Route path="users" element={s(<Users />)} />
          <Route path="reports" element={s(<Reports />)} />
          <Route path="finance" element={s(<Finance />)} />
          <Route path="fees" element={s(<PlatformFees />)} />
          <Route path="supplier-finance" element={s(<SupplierFinance />)} />
          <Route path="supplier-finance/:id" element={s(<SupplierFinanceDetail />)} />
          <Route path="customers" element={s(<Customers />)} />
          <Route path="customers/:id" element={s(<CustomerDetail />)} />
          <Route path="technicians" element={s(<Technicians />)} />
          <Route path="settings" element={s(<Settings />)} />
          <Route path="logs" element={s(<Logs />)} />
          <Route path="newsletter" element={s(<Newsletter />)} />
          <Route path="vendors" element={s(<Vendors />)} />
          <Route path="vendors/:id" element={s(<VendorDetail />)} />
          <Route path="market" element={s(<MarketOverview />)} />
          <Route path="insights" element={s(<InsightsPerformance />)} />
          <Route path="insights/recognition" element={s(<InsightsRecognition />)} />
          <Route path="insights/rewards" element={s(<InsightsRewards />)} />
          <Route path="insights/archive" element={s(<InsightsArchive />)} />
          <Route path="market/suppliers" element={s(<MarketSuppliers />)} />
          <Route path="market/suppliers/:id" element={s(<MarketSupplierDetail />)} />
          <Route path="market/rfqs" element={s(<MarketRfqs />)} />
          <Route path="market/rfqs/:id" element={s(<MarketRfqDetail />)} />
          <Route path="market/plans" element={s(<MarketPlans />)} />
          <Route path="market/commissions" element={s(<MarketCommissions />)} />
          <Route path="market/ads" element={s(<MarketAds />)} />
          <Route path="market/invoices" element={s(<MarketInvoices />)} />
          <Route path="market/reviews" element={s(<MarketReviews />)} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AdminAuthProvider>
  );
}
