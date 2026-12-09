import { AtlasTable } from "../../components/AtlasTable";
import { reloadWithNotice } from "../../components/Snackbar";
import { Alert, Button, Card, Input, Select, Space, Spin, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { TablePagination } from "../../components/TablePagination";
import { ApiError, api } from "../../lib/api";

type User = { role: string };
type AuditEntry = {
  id: number;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
};

const actionLabels: Record<string, string> = {
  WAITING_LIST_ALLOCATED: "Waiting list dialokasikan",
  ASSET_RELATIONS_UPDATED: "Relasi aset diperbarui",
  ASSET_UPDATED: "Aset diperbarui",
  BOOKING_CREATED: "Booking dibuat",
  BOOKING_RELEASED: "Booking dilepas",
  BOOKING_EXPIRED: "Booking kedaluwarsa",
  BOOKING_DURATION_UPDATED: "Durasi booking diubah",
  CABLE_NAME_PATTERN_UPDATED: "Aturan nama kabel diubah",
  CORE_STATUS_CHANGED: "Status core diubah",
  NETWORK_IMPORTED: "Jaringan diimpor",
  USER_CREATED: "Akun dibuat",
  FTTH_ASSET_CREATED: "Aset FTTH dibuat",
  FTTH_DESIGN_CREATED: "Draft FTTH disimpan",
  NOTIFICATION_READ: "Notifikasi dibaca",
  ADDRESS_ANALYSIS_COMPLETED: "Analisis alamat dijalankan",
  BULK_ANALYSIS_COMPLETED: "Analisis massal dijalankan",
  BULK_ANALYSIS_QUEUED: "Analisis massal dimulai",
  BULK_ANALYSIS_ROW_COMPLETED: "Baris analisis massal selesai",
  ANALYSIS_HISTORY_DELETED: "Riwayat analisis dihapus",
  ROUTE_PREVIEW_COMPLETED: "Pratinjau rute dijalankan",
  FTTH_ROUTE_PREVIEW_COMPLETED: "Pratinjau rute FTTH dijalankan",
  LOGIN_SUCCEEDED: "Login berhasil",
  LOGIN_FAILED: "Login gagal",
  LOGOUT_SUCCEEDED: "Logout",
  API_REQUEST: "Aktivitas aplikasi",
  API_REQUEST_FAILED: "Permintaan gagal",
};

const entityLabels: Record<string, string> = {
  ANALYSIS_BULK_JOB: "Pekerjaan analisis massal",
  ANALYSIS_HISTORY: "Riwayat analisis",
  FTTH_DESIGN: "Desain FTTH",
};

function AuditDetails({ entry }: { entry: AuditEntry }) {
  const details = entry.details ?? {};
  const endpointAlreadyShown =
    typeof details.method === "string" &&
    typeof details.path === "string" &&
    entry.entityId === `${details.method} ${details.path}`;
  const fields = Object.entries(details).filter(
    ([key]) =>
      key !== "statusCode" &&
      !(endpointAlreadyShown && (key === "method" || key === "path"))
  );
  if (!fields.length) return <span className="text-body-secondary">—</span>;

  return (
    <dl className="d-grid gap-1 mb-0">
      {fields.map(([key, value]) => (
        <div className="d-flex flex-wrap column-gap-2" key={key}>
          <dt className="fw-semibold text-body-secondary text-break">
            {key === "durationMs"
              ? "Durasi respons"
              : key === "method"
                ? "Metode"
                : key === "path"
                  ? "Path"
                  : key === "authMethod"
                    ? "Autentikasi"
                    : key}
          </dt>
          <dd className="mb-0 text-break">
            {key === "durationMs" && typeof value === "number"
              ? `${value.toLocaleString("id-ID")} ms`
              : key === "authMethod" && value === "api_key"
                ? "Open API (X-API-Key)"
                : key === "authMethod" && value === "session"
                  ? "Sesi pengguna"
                  : key === "authMethod" && value === "anonymous"
                    ? "Tanpa sesi/API key"
                    : typeof value === "string" ? value : JSON.stringify(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function httpStatus(details: AuditEntry["details"]) {
  const value = Number(details?.statusCode);
  if (!Number.isInteger(value) || value < 100 || value > 599) {
    return null;
  }
  return {
    code: value,
    label:
      value >= 500 ? "Kesalahan server" : value >= 400 ? "Gagal" : "Berhasil",
    color:
      value >= 500
        ? "error"
        : value >= 400
          ? "warning"
          : "success",
  };
}

export function AuditTrailsPage() {
  const [search, setSearch] = useState("");
  const [activityType, setActivityType] = useState("all");
  const [page, setPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(5);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<User>("/me") });
  const audit = useQuery({
    queryKey: ["audit-trails", search, activityType],
    queryFn: () =>
      api<AuditEntry[]>(
        `/audit-trails?limit=250&kind=${activityType}${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ""}`
      ),
    enabled: me.data?.role === "ADMIN",
    refetchInterval: 30_000,
  });
  const entries = (audit.data ?? []).filter((entry) => {
    const technical =
      entry.entityType === "API" ||
      entry.action.startsWith("HTTP") ||
      Boolean(entry.details?.method && entry.details?.path);
    return (
      activityType === "all" ||
      activityType === "open_api" ||
      (activityType === "technical" ? technical : !technical)
    );
  });
  const pageCount = Math.max(1, Math.ceil(entries.length / auditPageSize));
  const visibleEntries = entries.slice(
    (page - 1) * auditPageSize,
    page * auditPageSize
  );
  useEffect(() => {
    if (page > pageCount) {
      setPage(pageCount);
    }
  }, [page, pageCount]);
  const error =
    audit.error instanceof ApiError
      ? audit.error.message
      : "Audit trail tidak dapat dimuat.";

  return (
    <>
      <PageHeader
        subtitle="Riwayat aktivitas penggunaan, analisis, jaringan, booking, dan akun."
        title="Audit Trails"
      />
      {me.isLoading ? (
        <Card className="panel-card"><Spin tip="Memeriksa akses…" /></Card>
      ) : me.data?.role === "ADMIN" ? (
        <Card className="panel-card" title={<>
          <Typography.Title level={4}>Riwayat aktivitas</Typography.Title>
          <Typography.Paragraph type="secondary">Aktivitas penting dicatat server beserta waktu dan pengguna yang menjalankannya.</Typography.Paragraph>
        </>} extra={<Button
              loading={audit.isFetching}
              onClick={() => void reloadWithNotice(audit.refetch, "Data aktivitas berhasil dimuat ulang.")}
            >Muat ulang</Button>}>
          <Space className="audit-filters" wrap>
              <Input.Search
                aria-label="Cari aktivitas"
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="Cari aksi, objek, atau pengguna"
                value={search}
                allowClear
              />
              <Select
              aria-label="Jenis aktivitas"
              id="audit-kind"
              value={activityType}
              onChange={(value) => {
                setActivityType(value);
                setPage(1);
              }}
              options={[{ value: "all", label: "Semua aktivitas" }, { value: "business", label: "Aktivitas bisnis" }, { value: "technical", label: "Permintaan API / teknis" }, { value: "open_api", label: "Open API (X-API-Key)" }]}
            />
          </Space>
          {audit.isPending ? (
            <div className="audit-loading"><Spin tip="Memuat riwayat…" /></div>
          ) : audit.isError ? (
            <Alert className="my-3" type="error" showIcon message={error} />
          ) : entries.length ? (
            <AtlasTable size="small" rowKey="id" dataSource={visibleEntries} pagination={false} scroll={{ x: 1050 }}
              columns={[
                { key: "time", title: "Waktu", width: 170, render: (_, entry) => new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.createdAt)) },
                { key: "actor", title: "Pengguna", width: 190, render: (_, entry) => <><strong>{entry.actorName ?? "Sistem"}</strong><Typography.Text className="d-block" type="secondary">{entry.actorEmail ?? "Proses otomatis"}</Typography.Text></> },
                { key: "action", title: "Aktivitas", width: 220, render: (_, entry) => { const status = httpStatus(entry.details); return <Space direction="vertical" size={4}><Tag>{actionLabels[entry.action] ?? entry.action}</Tag>{status && <Tag color={status.color}>HTTP {status.code}, {status.label}</Tag>}</Space>; } },
                { key: "entity", title: "Objek", width: 200, render: (_, entry) => <><strong>{entityLabels[entry.entityType] ?? entry.entityType}</strong><Typography.Text className="d-block" type="secondary" style={{ overflowWrap: "anywhere" }}>{entry.entityId ?? "—"}</Typography.Text></> },
                { key: "details", title: "Rincian", width: 350, render: (_, entry) => <AuditDetails entry={entry} /> },
              ]} />
          ) : (
            <div className="audit-empty"><Typography.Title level={5}>Belum ada aktivitas tercatat</Typography.Title><Typography.Paragraph type="secondary">Audit Trails mencatat aktivitas penggunaan aplikasi, analisis, perubahan jaringan, booking, dan akun. Aktivitas sebelum pencatatan diaktifkan tidak tersedia di sini.</Typography.Paragraph></div>
          )}
          <TablePagination
            label="aktivitas"
            onPageChange={setPage}
            onPageSizeChange={(size) => { setAuditPageSize(size); setPage(1); }}
            page={page}
            pageSize={auditPageSize}
            total={entries.length}
          />
          <Typography.Text type="secondary">Menampilkan maksimum 250 aktivitas terbaru sesuai jenis dan pencarian.</Typography.Text>
        </Card>
      ) : (
        <Alert type="warning" showIcon message="Halaman ini hanya tersedia untuk ADMIN." />
      )}
    </>
  );
}
