import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
} from "@tanstack/react-router";
import { AppShell } from "./AppShell";

const rootRoute = createRootRoute({
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: lazyRouteComponent(
    () => import("../features/dashboard/DashboardPage"),
    "DashboardPage"
  ),
});
const mapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/peta-jaringan",
  component: lazyRouteComponent(
    () => import("../features/map/MapPage"),
    "MapPage"
  ),
});
const addressRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analisis-alamat",
  component: lazyRouteComponent(
    () => import("../features/analysis/AddressAnalysisPage"),
    "AddressAnalysisPage"
  ),
});
const bulkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analisis-massal",
  component: lazyRouteComponent(
    () => import("../features/analysis/BulkAnalysisPage"),
    "BulkAnalysisPage"
  ),
});
const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/riwayat-analisis",
  component: lazyRouteComponent(
    () => import("../features/analysis/AnalysisHistoryPage"),
    "AnalysisHistoryPage"
  ),
});
const surveysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/survei-verifikasi",
  component: lazyRouteComponent(
    () => import("../features/analysis/SurveysPage"),
    "SurveysPage"
  ),
});
const bookingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/booking-core",
  validateSearch: (
    search: Record<string, unknown>
  ): { bookingId?: string } => ({
    bookingId:
      typeof search.bookingId === "string" ? search.bookingId : undefined,
  }),
  component: lazyRouteComponent(
    () => import("../features/core-booking/CoreBookingPage"),
    "CoreBookingPage"
  ),
});
const bookingPricesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/harga-jaringan",
  component: lazyRouteComponent(
    () => import("../features/core-booking/BookingPricesPage"),
    "BookingPricesPage"
  ),
});
const priceEstimateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/estimasi-harga",
  component: lazyRouteComponent(
    () => import("../features/core-booking/PriceEstimate"),
    "PriceEstimatePage"
  ),
});
const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit-trails",
  component: lazyRouteComponent(
    () => import("../features/audit/AuditTrailsPage"),
    "AuditTrailsPage"
  ),
});
const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/profil",
  component: lazyRouteComponent(
    () => import("../features/profile/ProfilePage"),
    "ProfilePage"
  ),
});
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pengaturan",
  component: lazyRouteComponent(
    () => import("../features/settings/SettingsPage"),
    "SettingsPage"
  ),
});

const routeTree = rootRoute.addChildren([
  dashboardRoute,
  mapRoute,
  addressRoute,
  bulkRoute,
  historyRoute,
  surveysRoute,
  bookingRoute,
  bookingPricesRoute,
  priceEstimateRoute,
  auditRoute,
  profileRoute,
  settingsRoute,
]);
export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
