import { AtlasTable } from "../../components/AtlasTable";
import { Alert, Button, Card, Col, Progress, Row, Select, Spin, Statistic, Typography } from "antd";
import { BookingStatusBadge } from "../core-booking/BookingStatusBadge";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { PageHeader } from "../../components/PageHeader";
import { TablePagination } from "../../components/TablePagination";
import {
  type AssetRelation,
  api,
  type Booking,
} from "../../lib/api";

const DashboardNetworkMap = lazy(() =>
  import("./DashboardNetworkMap").then(({ DashboardNetworkMap }) => ({ default: DashboardNetworkMap }))
);

type CompanyOption = {
  value: string;
  name: string;
  segmentCount: number;
  lengthMeters: number;
};
type CompanySummary = {
  segmentCount: number;
  lengthMeters: number;
  provinceCount: number;
  areaCount: number;
  totalCores: number;
  verifiedCores: number;
  unverifiedCores: number;
  usedCores: number;
  bookedCores: number;
  idleCores: number;
};
type DashboardRegion = {
  area: string;
  province: string;
  segmentCount: number;
  lengthMeters: number;
};
type DashboardSegment = {
  id: string;
  name: string;
  area: string;
  province: string;
  installation: string;
  lengthMeters: number;
  totalCores: number;
  usedCores: number;
  bookedCores: number;
  idleCores: number;
};

type Summary = {
  recentBookings: Pick<Booking, "id" | "customer" | "cores" | "status" | "requestedAt">[];
  companyCount: number;
  companies: CompanyOption[];
  companySummary: CompanySummary;
  regions: DashboardRegion[];
  provinces: string[];
  installations: string[];
  segmentTotal: number;
};
type UsageRow = {
  relatedAssets: AssetRelation[];
  id: string;
  name: string;
  area: string;
  cableType: string;
  totalCores: number;
  usedCores: number;
  availableCores: number;
  bookedCores: number;
  waitingList: number;
  installation: string;
  side: string;
  pole: string;
  poleHeight: string | null;
  odc: string;
  odp: string;
};

async function downloadUsageReport(rows: UsageRow[]) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Utilisasi Jaringan");
  sheet.addRows([
    [
      "ID",
      "Nama Segmen",
      "Area",
      "Tipe Kabel",
      "Total Core",
      "Used",
      "Available",
      "Booked",
      "Waiting List",
      "Metode Instalasi",
      "Sisi Jalan",
      "Nomor Tiang",
      "Tinggi Tiang",
      "ODC",
      "ODP",
      "Tiang Terkait (Tinggi)",
      "ODC Terkait",
      "ODP Terkait",
    ],
    ...rows.map((row) => [
      row.id,
      row.name,
      row.area,
      row.cableType,
      row.totalCores,
      row.usedCores,
      row.availableCores,
      row.bookedCores,
      row.waitingList,
      row.installation,
      row.side,
      row.pole,
      row.poleHeight ?? "",
      row.odc,
      row.odp,
      ...(["POLE", "ODC", "ODP"] as const).map((kind) =>
        (row.relatedAssets ?? [])
          .filter((asset) => asset.kind === kind)
          .map((asset) =>
            kind === "POLE"
              ? `${asset.name} (${asset.poleHeight ?? "Belum diketahui"})`
              : asset.name
          )
          .join("; ")
      ),
    ]),
  ]);
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF3454D1" },
  };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: "A1", to: "R1" };
  sheet.columns.forEach((column) => {
    column.width = 18;
  });
  sheet.getColumn(2).width = 38;
  sheet.getColumn(3).width = 24;
  sheet.getColumn(4).width = 22;
  void workbook.xlsx.writeBuffer().then((buffer) => {
    const url = URL.createObjectURL(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "ATLAS-laporan-utilisasi-jaringan.xlsx";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

export function DashboardPage() {
  const [selectedCompany, setSelectedCompany] = useState("");
  const [province, setProvince] = useState("");
  const [installation, setInstallation] = useState("");
  const [segmentPage, setSegmentPage] = useState(1);
  const [segmentPageSize, setSegmentPageSize] = useState(5);
  const [regionPage, setRegionPage] = useState(1);
  const [regionPageSize, setRegionPageSize] = useState(5);
  const filters = new URLSearchParams({ company: selectedCompany, province, installation });
  const summary = useQuery<Summary>({
    placeholderData: (previous) => previous,
    queryKey: ["dashboard", "summary", selectedCompany, province, installation],
    queryFn: ({ signal }) => api<Summary>(`/dashboard/summary?${filters}`, { signal }),
    refetchInterval: 30_000,
  });
  const segments = useQuery<{ segmentItems: DashboardSegment[] }>({
    placeholderData: (previous) => previous,
    queryKey: ["dashboard", "segments", selectedCompany, province, installation, segmentPage, segmentPageSize],
    queryFn: ({ signal }) => api<{ segmentItems: DashboardSegment[] }>(
      `/dashboard/segments?${filters}&page=${segmentPage}&pageSize=${segmentPageSize}`,
      { signal }
    ),
    refetchInterval: 30_000,
  });
  const exportReport = useMutation({
    meta: { successNotice: "Laporan berhasil diunduh.", errorNotice: "Tindakan gagal diproses." },

    mutationFn: () => api<UsageRow[]>("/reports/network-usage"),
    onSuccess: downloadUsageReport,
  });
  const value = summary.data;
  const companySummary = value?.companySummary;
  const visibleRegions = (value?.regions ?? []).slice(
    (regionPage - 1) * regionPageSize,
    regionPage * regionPageSize
  );
  return (
    <>
      <PageHeader
        action={
          <div className="d-flex flex-wrap gap-2">
            <Button
              loading={exportReport.isPending}
              onClick={() => exportReport.mutate()}
            >
              <i aria-hidden="true" className="bi bi-file-earmark-excel" />
              {exportReport.isPending ? "Menyiapkan..." : "Ekspor laporan"}
            </Button>
            <Button type="primary" href="/peta-jaringan">
              <i aria-hidden="true" className="bi bi-map" />
              Buka peta jaringan
            </Button>
          </div>
        }
        subtitle="Lihat sebaran perusahaan, segmen, panjang kabel, dan kapasitas jaringan."
        title="Dashboard jaringan"
      />
      {exportReport.error && (
        <Alert type="error" showIcon message={exportReport.error instanceof Error
            ? exportReport.error.message
            : "Laporan tidak dapat diekspor."} />
      )}
      {summary.isError ? (
        <Alert type="error" showIcon message="Data ATLAS tidak dapat dimuat. Periksa koneksi backend atau sesi Anda." />
      ) : null}
      {summary.isPending ? (
        <div className="bulk-empty">
          <Spin size="small" /> Memuat data...
        </div>
      ) : (
        <>
          <Card className="panel-card dashboard-company-panel mb-4">
            <div className="dashboard-company-overview">
              <div className="dashboard-company-count">
                <span className="metric-icon blue"><i className="bi bi-buildings" /></span>
                <div>
                  <span className="metric-label">Perusahaan dengan segmen</span>
                  <strong>{Number(value?.companyCount ?? 0).toLocaleString("id-ID")}</strong>
                </div>
              </div>
              <div className="dashboard-company-picker">
                <label className="form-label" htmlFor="dashboard-company" id="dashboard-company-label">Pilih perusahaan</label>
                <Select
                  aria-labelledby="dashboard-company-label"
                  className="w-100"
                  virtual={false}
                  id="dashboard-company"
                  value={selectedCompany}
                  options={[{ value: "", label: "Semua perusahaan" }, ...(value?.companies.map((company) => ({ value: company.value, label: `${company.name}, ${company.segmentCount} segmen` })) ?? [])]}
                  onChange={(next) => {
                    setSelectedCompany(next);
                    setInstallation("");
                    setSegmentPage(1);
                    setRegionPage(1);
                  }}
                />
              </div>
              <div className="dashboard-company-picker">
                <label className="form-label" htmlFor="dashboard-province" id="dashboard-province-label">Provinsi</label>
                <Select
                  aria-labelledby="dashboard-province-label"
                  className="w-100"
                  virtual={false}
                  id="dashboard-province"
                  value={province}
                  options={[{ value: "", label: "Semua provinsi" }, ...(value?.provinces?.map((name) => ({ value: name, label: name })) ?? [])]}
                  onChange={(next) => {
                    setProvince(next);
                    setInstallation("");
                    setSegmentPage(1);
                    setRegionPage(1);
                  }}
                />
              </div>
              <div className="dashboard-company-picker">
                <label className="form-label" htmlFor="dashboard-installation" id="dashboard-installation-label">Metode instalasi</label>
                <Select
                  aria-labelledby="dashboard-installation-label"
                  className="w-100"
                  virtual={false}
                  id="dashboard-installation"
                  value={installation}
                  options={[{ value: "", label: "Semua metode instalasi" }, ...(value?.installations?.map((name) => ({ value: name, label: name })) ?? [])]}
                  onChange={(next) => {
                    setInstallation(next);
                    setSegmentPage(1);
                    setRegionPage(1);
                  }}
                />
              </div>
            </div>
          </Card>

          <Row gutter={[16, 16]} className="mb-4">
            <Metric color="blue" detail="pada pilihan ini" icon="bi-bezier2" label="Segmen kabel" value={Number(companySummary?.segmentCount ?? 0).toLocaleString("id-ID")} />
            <Metric color="purple" detail="panjang berdasarkan geometri" icon="bi-rulers" label="Total panjang kabel" value={formatCableLength(companySummary?.lengthMeters ?? 0)} />
            <Metric color="green" detail={`${companySummary?.areaCount ?? 0} wilayah`} icon="bi-geo-alt" label="Cakupan provinsi" value={Number(companySummary?.provinceCount ?? 0).toLocaleString("id-ID")} />
            <Metric color="orange" detail={`${companySummary?.verifiedCores ?? 0} terverifikasi, ${companySummary?.unverifiedCores ?? 0} belum diverifikasi, ${companySummary?.usedCores ?? 0} dipakai, ${companySummary?.bookedCores ?? 0} dibooking`} icon="bi-cpu" label="Core terpasang" value={Number(companySummary?.totalCores ?? 0).toLocaleString("id-ID")} />
          </Row>

          <Card className="panel-card mb-4" title={<>
                <Typography.Title level={4}>Peta jaringan fiber optik</Typography.Title>
                <Typography.Paragraph type="secondary">{selectedCompany ? `Jalur milik ${value?.companies.find((company) => company.value === selectedCompany)?.name ?? "perusahaan terpilih"}` : "Jalur dari seluruh perusahaan"}</Typography.Paragraph>
              </>} extra={<Button href="/peta-jaringan">Buka peta jaringan</Button>}>
            <div className="dashboard-map-content">
              <Suspense fallback={<div className="dashboard-network-map-wrap" aria-busy="true" />}>
                <DashboardNetworkMap company={selectedCompany} province={province} installation={installation} />
              </Suspense>
              <div className="dashboard-map-legend">
                <span><i className="dashboard-map-legend-line backbone" /> Backbone</span>
                <span><i className="dashboard-map-legend-line feeder" /> Feeder</span>
                <span><i className="dashboard-map-legend-line distribution" /> Distribusi</span>
                <span><i className="dashboard-map-legend-line drop" /> Drop</span>
                <span><i className="dashboard-map-legend-line submarine" /> Submarine</span>
                <span><i className="dashboard-map-legend-line other" /> Lainnya / belum diklasifikasi</span>
              </div>
            </div>
          </Card>

          <Card className="panel-card mb-4" title={<>
                <Typography.Title level={4}>Daftar segmen kabel</Typography.Title>
                <Typography.Paragraph type="secondary">Wilayah, provinsi, panjang kabel, dan utilisasi core</Typography.Paragraph>
              </>} extra={<Button href="/peta-jaringan">Buka peta jaringan</Button>}>
              <AtlasTable<DashboardSegment>
                columns={[
                  { key: "segment", title: "Segmen", width: 220, render: (_, segment) => <>
                    <Link className="cable-name" to="/peta-jaringan">{segment.name}</Link>
                    <small className="d-block text-body-secondary">{segment.installation}</small>
                  </> },
                  { dataIndex: "area", title: "Wilayah", width: 120 },
                  { dataIndex: "province", title: "Provinsi", width: 120 },
                  { dataIndex: "lengthMeters", title: "Panjang", width: 90, render: formatCableLength },
                  { key: "cores", title: "Core", width: 185, render: (_, segment) => <>
                    <b>{segment.totalCores}</b>
                    <small className="d-block text-body-secondary">{segment.usedCores} dipakai, {segment.bookedCores} dibooking, {segment.idleCores} tersedia</small>
                  </> },
                  { key: "usage", title: "Utilisasi", width: 160, render: (_, segment) => <Progress size="small"
                    percent={segment.totalCores ? Math.round((segment.usedCores + segment.bookedCores) / segment.totalCores * 100) : 0} /> },
                ]}
                dataSource={segments.data?.segmentItems ?? []}
                loading={segments.isFetching}

                locale={{ emptyText: segments.isError ? "Daftar segmen gagal dimuat." : "Belum ada segmen untuk pilihan ini." }}
                pagination={false}
                rowKey="id"
                scroll={{ x: 895 }}
                size="middle"
              />
              <TablePagination label="segmen" onPageChange={setSegmentPage} onPageSizeChange={(size) => { setSegmentPageSize(size); setSegmentPage(1); }} page={segmentPage} pageSize={segmentPageSize} total={value?.segmentTotal ?? 0} />
          </Card>

          <Row gutter={[16, 16]}>
            <Col xs={24} xl={14}>
              <Card className="panel-card h-100" title={<>
                  <Typography.Title level={4}>Sebaran wilayah</Typography.Title>
                  <Typography.Paragraph type="secondary">Area kosong ditampilkan pada tingkat provinsi yang terpetakan.</Typography.Paragraph>
                </>}>
                  {value?.regions.length ? (
                    <>
                      <AtlasTable<DashboardRegion>
                        columns={[
                          { dataIndex: "area", title: "Wilayah", width: 130 },
                          { dataIndex: "province", title: "Provinsi", width: 130 },
                          { dataIndex: "segmentCount", title: "Segmen", align: "right", width: 80, render: (count: number) => count.toLocaleString("id-ID") },
                          { dataIndex: "lengthMeters", title: "Panjang kabel", align: "right", width: 120, render: formatCableLength },
                        ]}
                        dataSource={visibleRegions}
                        pagination={false}
                        rowKey={(region) => `${region.province}:${region.area}`}
                        scroll={{ x: 460 }}
                        size="middle"
                      />
                      <TablePagination label="wilayah" onPageChange={setRegionPage} onPageSizeChange={(size) => { setRegionPageSize(size); setRegionPage(1); }} page={regionPage} pageSize={regionPageSize} total={value.regions.length} />
                    </>
                  ) : <div className="bulk-empty"><b>Belum ada sebaran wilayah</b></div>}
              </Card>
            </Col>
            <Col xs={24} xl={10}>
              <Card className="panel-card h-100" title={<>
                  <Typography.Title level={4}>Aktivitas booking</Typography.Title>
                  <Typography.Paragraph type="secondary">Permintaan terbaru</Typography.Paragraph>
                </>} extra={<Button aria-label="Kelola booking core" href="/booking-core">Kelola</Button>}>
                  {value?.recentBookings.map((booking) => (
                    <div className="activity-row" key={booking.id}>
                      <div className="booking-activity-info">
                        <b>{booking.customer}</b>
                        <small className="d-flex flex-wrap column-gap-3">
                          <span>{booking.cores} core</span>
                          <time dateTime={booking.requestedAt}>{new Date(booking.requestedAt).toLocaleDateString("id-ID")}</time>
                        </small>
                      </div>
                      <BookingStatusBadge status={booking.status} />
                    </div>
                  ))}
                  {!value?.recentBookings.length && <div className="bulk-empty dashboard-activity-empty"><b>Belum ada permintaan</b><span>Booking baru akan muncul di sini.</span></div>}
              </Card>
            </Col>
          </Row>
        </>
      )}
    </>
  );
}

function Metric({
  icon,
  label,
  value,
  color,
  detail,
}: {
  icon: string;
  label: string;
  value: string;
  color: string;
  detail: string;
}) {
  return (
    <Col xs={24} sm={12} xl={6}>
      <Card variant="borderless" className="dashboard-metric-card">
        <Statistic title={label} value={value} prefix={<span className={`metric-icon ${color}`}><i className={`bi ${icon}`} /></span>} />
        <Typography.Text type="secondary">{detail}</Typography.Text>
      </Card>
    </Col>
  );
}

function formatCableLength(meters: number) {
  if (!Number.isFinite(meters)) return "—";
  return meters >= 1000
    ? `${(meters / 1000).toLocaleString("id-ID", { maximumFractionDigits: 2 })} km`
    : `${Math.round(meters).toLocaleString("id-ID")} m`;
}
