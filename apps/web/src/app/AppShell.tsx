import { Badge, Button, Dropdown, Layout, Menu } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { MouseEventHandler, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { AntDisclosure } from "../components/AntDisclosure";
import { AccountMenu } from "../components/AccountMenu";
import { AuthGate } from "../components/AuthGate";
import { ThemeToggle } from "../components/ThemeToggle";
import { api } from "../lib/api";

type User = { id: string; name: string; email: string; role: string };
type Notification = {
  id: number;
  title: string;
  message: string;
  readAt: string | null;
  bookingId: string | null;
};

const navSections = [
  {
    label: "UTAMA",
    items: [{ to: "/", label: "Dashboard", icon: "bi-grid-1x2-fill" }],
  },
  {
    label: "JARINGAN",
    items: [{ to: "/peta-jaringan", label: "Peta Jaringan", icon: "bi-map" }],
  },
  {
    label: "ANALISIS",
    items: [
      { to: "/analisis-alamat", label: "Analisis Alamat", icon: "bi-geo-alt" },
      {
        to: "/analisis-massal",
        label: "Analisis Massal",
        icon: "bi-file-earmark-spreadsheet",
      },
      {
        to: "/riwayat-analisis",
        label: "Riwayat Analisis",
        icon: "bi-clock-history",
      },
      {
        to: "/survei-verifikasi",
        label: "Survei & Verifikasi",
        icon: "bi-clipboard-check",
      },
    ],
  },
  {
    label: "KAPASITAS",
    items: [
      { to: "/booking-core", label: "Booking Core", icon: "bi-diagram-3" },
      { to: "/harga-jaringan", label: "Manajemen Harga", icon: "bi-currency-exchange" },
    ],
  },
] as const;

function desktopMenuItem({ to, label, icon }: { to: string; label: string; icon: string }) {
  return {
    key: to,
    icon: <i className={`bi ${icon}`} aria-hidden="true" />,
    label: <Link to={to} aria-label={label}>{label}</Link>,
    title: label,
  };
}

const navLink = (
  item: { to: string; label: string; icon: string },
  pathname: string,
  onClick?: MouseEventHandler<HTMLAnchorElement>
) => (
  <Link
    aria-label={item.label}
    className={`nav-link ${pathname === item.to ? "active" : ""}`}
    key={item.to}
    onClick={onClick}
    to={item.to}
    title={item.label}
  >
    <i className={`nav-icon bi ${item.icon}`} />
    <span>{item.label}</span>
  </Link>
);

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <AuthGate>
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </AuthGate>
  );
}

function AuthenticatedShell({ children }: { children: ReactNode }) {
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [sidebarKeyboardFocus, setSidebarKeyboardFocus] = useState(false);
  const sidebarCollapsed = window.matchMedia("(hover: hover)").matches &&
    !sidebarHovered && !sidebarKeyboardFocus;
  const [desktopOpenKeys, setDesktopOpenKeys] = useState<string[]>([]);
  const [analysisMenuOpen, setAnalysisMenuOpen] = useState(false);
  const [capacityMenuOpen, setCapacityMenuOpen] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const previousPathname = useRef(pathname);
  const analysisPath =
    pathname.startsWith("/analisis") ||
    pathname === "/riwayat-analisis" ||
    pathname === "/survei-verifikasi";
  const capacityPath = pathname === "/booking-core" || pathname === "/harga-jaringan" || pathname === "/estimasi-harga";
  useEffect(() => {
    if (
      previousPathname.current === "/analisis-massal" &&
      pathname !== "/analisis-massal"
    ) {
      localStorage.removeItem("atlas-bulk-job");
    }
    previousPathname.current = pathname;
    setAnalysisMenuOpen(false);
    setCapacityMenuOpen(false);
  }, [pathname]);
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: () => api<User>("/me"),
  });
  const isAdmin = user?.role === "ADMIN";
  const { data: notifications = [] } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api<Notification[]>("/notifications"),
    refetchInterval: 60_000,
  });
  const markRead = useMutation({
    mutationFn: (id: number) =>
      api(`/notifications/${id}/read`, { method: "PATCH" }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["notifications"] }),
  });
  const openNotification = (item: Notification) => {
    if (!item.readAt) {
      markRead.mutate(item.id);
    }
    void navigate({
      to: "/booking-core",
      search: { bookingId: item.bookingId ?? undefined },
    });
  };
  const unread = notifications.filter((item) => !item.readAt);
  const notificationItems = notifications.length
    ? notifications.slice(0, 8).map((item) => ({
        key: String(item.id),
        label: <span className={`notification-item ${item.readAt ? "" : "unread"}`}><strong>{item.title}</strong><span>{item.message}</span></span>,
        onClick: () => openNotification(item),
      }))
    : [{ key: "empty", disabled: true, label: "Belum ada notifikasi." }];
  return (
    <Layout className={`app-wrapper atlas-layout ${sidebarCollapsed ? "atlas-sidebar-collapsed" : ""}`}>
      <Layout.Header className="app-header navbar navbar-expand border-bottom bg-white">
        <div className="container-fluid px-4">
          <Link
            className="navbar-brand header-brand d-flex align-items-center mb-0 gap-2"
            to="/"
          >
            <span className="header-corporate-logo">
              <img
                alt="Sinergy Networks"
                className="corporate-logo"
                height="42"
                src="/sinergy-networks-brd.png"
                width="160"
              />
              <img
                alt=""
                aria-hidden="true"
                className="header-logo-wordmark"
                height="42"
                src="/sinergy-networks-brd.png"
                width="160"
              />
            </span>
            <span className="header-product-name">
              ATLAS <small>Asset Tracking, Location Analytics &amp; Sales Intelligence Tools</small>
            </span>
          </Link>
          <div className="d-flex align-items-center gap-3">
            <ThemeToggle />
            <Dropdown
              trigger={["click"]}
              placement="bottomRight"
              menu={{ items: notificationItems, selectable: false }}
              popupRender={(menu) => <div className="notification-popover"><b>Notifikasi</b>{menu}</div>}
            >
              <Badge count={unread.length} size="small" overflowCount={99}>
                <Button aria-label="Notifikasi" shape="circle" icon={<i className="bi bi-bell" />} />
              </Badge>
            </Dropdown>
            <AccountMenu user={user} />
          </div>
        </div>
      </Layout.Header>
      <aside
        className="app-sidebar atlas-sidebar-rail"
        id="atlas-sidebar"
        onMouseEnter={() => setSidebarHovered(true)}
        onMouseLeave={() => setSidebarHovered(false)}
        onFocusCapture={(event) => {
          if (event.target.matches(":focus-visible")) setSidebarKeyboardFocus(true);
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSidebarKeyboardFocus(false);
        }}
      >
        <Link className="atlas-sidebar-brand" to="/">
          <span className="sidebar-corporate-logo">
            <img
              alt="Sinergy Networks — Borderless Connectivity"
              className="corporate-logo"
              height="42"
              src="/sinergy-networks-brd.png"
              width="160"
            />
            <img
              alt=""
              aria-hidden="true"
              className="atlas-sidebar-white-wordmark"
              height="42"
              src="/sinergy-networks-brd.png"
              width="160"
            />
          </span>
        </Link>
        <nav aria-label="Navigasi utama" className="atlas-desktop-nav">
          <Menu
            mode="inline"
            inlineCollapsed={sidebarCollapsed}
            inlineIndent={16}
            openKeys={desktopOpenKeys}
            onOpenChange={(keys) => setDesktopOpenKeys(keys.slice(-1))}
            onClick={({ keyPath }) => setDesktopOpenKeys(keyPath.slice(1, 2))}
            theme="dark"
            triggerSubMenuAction="click"
            selectedKeys={[pathname]}
            items={[
              ...navSections.slice(0, 2).flatMap(({ items }) => items.map(desktopMenuItem)),
              {
                key: "analysis",
                icon: <i className="bi bi-graph-up-arrow" aria-hidden="true" />,
                label: "Analisis",
                children: navSections[2].items.map(desktopMenuItem),
              },
              {
                key: "capacity",
                icon: <i className="bi bi-diagram-3" aria-hidden="true" />,
                label: "Kapasitas",
                children: navSections[3].items.map(desktopMenuItem),
              },
              ...(isAdmin ? [
                desktopMenuItem({ to: "/audit-trails", label: "Audit Trails", icon: "bi-journal-text" }),
                desktopMenuItem({ to: "/pengaturan", label: "Pengaturan", icon: "bi-gear" }),
              ] : []),
            ]}
          />
        </nav>
        <nav aria-label="Navigasi utama" className="mobile-nav">
          <ul className="nav-sidebar">
            <li>{navLink(navSections[0].items[0], pathname)}</li>
            <li>{navLink(navSections[1].items[0], pathname)}</li>
            <li className="mobile-analysis-menu">
              <AntDisclosure className="sidebar-menu-disclosure" open={analysisMenuOpen} onOpenChange={(open) => { setAnalysisMenuOpen(open); if (open) setCapacityMenuOpen(false); }} title={<span className={`nav-link ${analysisPath ? "active" : ""}`}>
                  <i className="nav-icon bi bi-graph-up-arrow" />
                  <span>Analisis</span>
                  <i className="bi bi-chevron-down mobile-menu-chevron" />
                </span>}>
                <div className="mobile-analysis-popover">
                  {navSections[2].items.map((item) =>
                    navLink(item, pathname)
                  )}
                </div>
              </AntDisclosure>
            </li>
            <li className="mobile-analysis-menu">
              <AntDisclosure className="sidebar-menu-disclosure" open={capacityMenuOpen} onOpenChange={(open) => { setCapacityMenuOpen(open); if (open) setAnalysisMenuOpen(false); }} title={<span className={`nav-link ${capacityPath ? "active" : ""}`}>
                  <i className="nav-icon bi bi-diagram-3" />
                  <span>Kapasitas</span>
                  <i className="bi bi-chevron-down mobile-menu-chevron" />
                </span>}>
                <div className="mobile-analysis-popover">
                  {navSections[3].items.map((item) =>
                    navLink(item, pathname)
                  )}
                </div>
              </AntDisclosure>
            </li>
            {isAdmin && (
              <li>
                {navLink(
                  {
                    to: "/audit-trails",
                    label: "Audit Trails",
                    icon: "bi-journal-text",
                  },
                  pathname
                )}
              </li>
            )}
            {isAdmin && (
              <li>
                {navLink(
                  { to: "/pengaturan", label: "Pengaturan", icon: "bi-gear" },
                  pathname
                )}
              </li>
            )}
          </ul>
        </nav>
      </aside>
      <Layout.Content className="app-main" role="main">
        <div className="content-wrapper">
          <div className="content px-4 py-4">{children}</div>
        </div>
      </Layout.Content>
    </Layout>
  );
}
