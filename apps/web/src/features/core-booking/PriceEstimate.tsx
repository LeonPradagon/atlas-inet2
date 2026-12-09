import { AtlasTable } from "../../components/AtlasTable";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import ExcelJS from "exceljs";
import { useState } from "react";
import { Alert, Button, Card, Col, Input, InputNumber, Row, Select, Spin, Tag, Typography } from "antd";
import { notify } from "../../components/Snackbar";
import { PageHeader } from "../../components/PageHeader";
import { api, type Booking } from "../../lib/api";

export type BookingPrice = { id?: string; name: string; unit: string; price: number; cableCores?: number };

export function pricePerKilometer(item: BookingPrice): BookingPrice {
  const unit = item.unit.trim().toLowerCase();
  return unit === "meter" || unit === "m"
    ? { ...item, unit: "km", price: Math.round(item.price * 100) * 10 }
    : unit === "km" && item.unit !== "km" ? { ...item, unit } : item;
}

function formatRupiah(cents: number) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}

function bookingCoreAllocationCount(booking: Booking) {
  const route = booking.pathRequest;
  if (!route) return booking.cores;
  return route.priceSnapshot?.allocationCount ||
    (route.spanCoreCounts?.length
      ? route.spanCoreCounts.reduce((sum, count) => sum + count, 0)
      : route.requestedCores * route.cableIds.length);
}

export function PriceEstimate({ pricesQuery, allowBookingLink = false, hasChanges = false }: {
  pricesQuery: UseQueryResult<{ items: BookingPrice[] }>;
  allowBookingLink?: boolean;
  hasChanges?: boolean;
}) {
  const [procurementQuantities, setProcurementQuantities] = useState<Record<number, string>>({});
  const [procurementSpecifications, setProcurementSpecifications] = useState<Record<number, string>>({});
  const [procurementReference, setProcurementReference] = useState("");
  const [procurementBookingId, setProcurementBookingId] = useState("");
  const bookingsQuery = useQuery({
    enabled: allowBookingLink,
    queryKey: ["bookings"],
    queryFn: () => api<Booking[]>("/bookings"),
  });
  const savedPrices = pricesQuery.data?.items ?? [];
  const selectedBooking = bookingsQuery.data?.find((booking) => booking.id === procurementBookingId);
  const selectedBookingCoreQuantity = selectedBooking ? bookingCoreAllocationCount(selectedBooking) : undefined;
  const procurementLines = savedPrices.map((savedItem, index) => {
    const item = pricePerKilometer(savedItem);
    const savedUnit = savedItem.unit.trim().toLowerCase();
    const linkedCoreQuantity = selectedBooking && savedUnit === "core"
      ? selectedBookingCoreQuantity
      : undefined;
    const quantity = linkedCoreQuantity ?? Number(procurementQuantities[index] ?? 0);
    return { item, index, quantity, linkedCoreQuantity, specification: procurementSpecifications[index] ?? "", subtotalCents: Math.round(quantity * item.price * 100) };
  });
  const totalProcurementCents = procurementLines.reduce((sum, line) => sum + line.subtotalCents, 0);
  const exportProcurement = async () => {
    const lines = procurementLines.filter((line) => line.quantity > 0);
    if (!lines.length) return;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "ATLAS";
    workbook.created = new Date();
    const sheet = workbook.addWorksheet("Estimasi Procurement");
    sheet.addRow(["ESTIMASI PROCUREMENT"]);
    sheet.addRow(["Referensi", procurementReference || "—"]);
    sheet.addRow(["Booking", selectedBooking ? `${selectedBooking.id}, ${selectedBooking.customer}` : "Tidak ditautkan"]);
    sheet.addRow(["Jumlah alokasi core booking", selectedBookingCoreQuantity ?? "—"]);
    sheet.addRow([]);
    sheet.addRow(["Item", "Spesifikasi / Beamwidth", "Kuantitas", "Satuan", "Harga satuan (Rp)", "Status harga", "Subtotal (Rp)"]);
    const firstLineRow = sheet.rowCount + 1;
    for (const line of lines) {
      const rowNumber = sheet.rowCount + 1;
      const row = sheet.addRow([line.item.name, line.specification, line.quantity, line.item.unit, line.item.price, line.item.price > 0 ? "Tersedia" : "Belum ditetapkan", { formula: `ROUND(C${rowNumber}*E${rowNumber},2)`, result: line.subtotalCents / 100 }]);
      row.getCell(5).numFmt = "#,##0.00";
      row.getCell(7).numFmt = "#,##0.00";
    }
    const totalRow = sheet.addRow(["TOTAL", "", "", "", "", "", lines.length ? { formula: `SUM(G${firstLineRow}:G${sheet.rowCount})`, result: totalProcurementCents / 100 } : 0]);
    totalRow.font = { bold: true };
    totalRow.getCell(7).numFmt = '"Rp" #,##0.00';
    sheet.getRow(1).font = { bold: true, size: 14 };
    sheet.getRow(6).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(6).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF3454D1" } };
    sheet.views = [{ state: "frozen", ySplit: 6 }];
    sheet.columns = [{ width: 30 }, { width: 34 }, { width: 14 }, { width: 14 }, { width: 22 }, { width: 20 }, { width: 22 }];
    sheet.autoFilter = { from: "A6", to: `G${sheet.rowCount - 1}` };
    try {
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `ATLAS-estimasi-procurement${procurementReference ? `-${procurementReference.trim().replace(/[^a-z0-9_-]+/giu, "-")}` : ""}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify("Estimasi procurement berhasil diunduh.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "File estimasi procurement gagal dibuat.", "error");
    }
  };

  return <Card className="panel-card procurement-card" title={<>
    <Typography.Text type="secondary">KALKULASI & KELUARAN</Typography.Text>
    <Typography.Title level={4}>Kalkulator harga jaringan</Typography.Title>
    <Typography.Paragraph type="secondary">Masukkan jumlah core, panjang kabel dalam kilometer, atau kuantitas material; biaya dihitung dari tarif tersimpan.</Typography.Paragraph>
  </>} extra={<Button disabled={!procurementLines.some(line => line.quantity > 0) || pricesQuery.isPending || pricesQuery.isError || (allowBookingLink && bookingsQuery.isPending)} onClick={() => void exportProcurement()}>Unduh XLSX</Button>}>
    {hasChanges && <Alert className="mb-3" type="warning" showIcon message="Simpan perubahan harga terlebih dahulu. Kalkulasi memakai tarif yang sudah tersimpan." />}
    <Row gutter={[16, 12]} className="mb-3">
      <Col xs={24} md={allowBookingLink ? 12 : 24}>
        <label className="form-label" htmlFor="procurement-reference">Referensi procurement</label>
        <Input id="procurement-reference" maxLength={100} onChange={event => setProcurementReference(event.target.value)} placeholder="Nama proyek atau nomor dokumen" value={procurementReference} />
      </Col>
      {allowBookingLink && <Col xs={24} md={12}>
        <label className="form-label" htmlFor="procurement-booking">Tautkan booking core (opsional)</label>
        <Select id="procurement-booking" className="w-100" value={procurementBookingId || undefined} placeholder="Isi kuantitas core manual" onChange={setProcurementBookingId} allowClear
          options={bookingsQuery.data?.filter(booking => !["Rejected", "Released", "Expired"].includes(booking.status)).map(booking => ({
            value: booking.id, label: `${booking.id}, ${booking.customer}, ${bookingCoreAllocationCount(booking)} alokasi core, ${booking.status}`,
          }))} />
        <Typography.Text type="secondary">Jika dipilih, kuantitas tarif bersatuan core mengikuti total alokasi core pada booking.</Typography.Text>
      </Col>}
    </Row>
    {allowBookingLink && bookingsQuery.isError && <Alert className="mb-3" type="warning" showIcon message="Daftar booking gagal dimuat. Kuantitas tetap bisa diisi manual." />}
    {pricesQuery.isPending ? <div className="pricing-loading"><Spin tip="Memuat tarif…" /></div> : pricesQuery.isError ? <Alert type="error" showIcon message="Tarif gagal dimuat." /> : <>
      <Typography.Text className="d-md-none" type="secondary">Geser tabel untuk melihat spesifikasi dan subtotal.</Typography.Text>
      <AtlasTable className="procurement-table" size="small" rowKey={line => `${line.index}-${line.item.id ?? line.item.name}`} dataSource={procurementLines} pagination={false} scroll={{ x: 950 }}
        locale={{ emptyText: "Belum ada tarif di Manajemen Harga." }} columns={[
          { key: "item", title: "Item", width: 170, render: (_, line) => <strong>{line.item.name}</strong> },
          { key: "quantity", title: "Kuantitas", width: 145, render: (_, line) => line.linkedCoreQuantity !== undefined ? <Tag color="blue">{line.quantity.toLocaleString("id-ID")} · dari booking</Tag> :
            <InputNumber aria-label={`Kuantitas ${line.item.name}`} className="w-100" min={0} step={line.item.unit.trim().toLowerCase() === "km" ? 0.001 : 0.01} value={procurementQuantities[line.index] == null || procurementQuantities[line.index] === "" ? undefined : Number(procurementQuantities[line.index])} onChange={value => setProcurementQuantities(current => ({ ...current, [line.index]: value == null ? "" : String(value) }))} /> },
          { key: "unit", title: "Satuan", width: 90, render: (_, line) => line.item.unit },
          { key: "unit-price", title: "Harga satuan", width: 150, render: (_, line) => <Typography.Text>{formatRupiah(Math.round(line.item.price * 100))}</Typography.Text> },
          { key: "specification", title: "Spesifikasi / beamwidth", width: 210, render: (_, line) => <Input aria-label={`Spesifikasi ${line.item.name}`} maxLength={120} onChange={event => setProcurementSpecifications(current => ({ ...current, [line.index]: event.target.value }))} placeholder={/beamwidth/iu.test(line.item.name) ? "Contoh: 18 GHz, beamwidth 3°" : "Catatan opsional"} value={line.specification} /> },
          { key: "price-status", title: "Status harga", width: 125, render: (_, line) => <Tag color={line.item.price > 0 ? "success" : "default"}>{line.item.price > 0 ? "Tersedia" : "Belum diatur"}</Tag> },
          { key: "subtotal", title: "Subtotal", width: 160, render: (_, line) => <Typography.Text strong>{formatRupiah(line.subtotalCents)}</Typography.Text> },
        ]} summary={() => <AtlasTable.Summary fixed><AtlasTable.Summary.Row><AtlasTable.Summary.Cell index={0} colSpan={6} align="right"><strong>Total estimasi</strong></AtlasTable.Summary.Cell><AtlasTable.Summary.Cell index={6}><strong>{formatRupiah(totalProcurementCents)}</strong></AtlasTable.Summary.Cell></AtlasTable.Summary.Row></AtlasTable.Summary>} />
    </>}
    {procurementLines.some(line => line.quantity > 0 && line.item.price <= 0) && <Alert className="mt-3" type="warning" showIcon message="Ada item berkuantitas yang harganya belum diatur. Total sementara belum mencakup biaya item tersebut." />}
    <Typography.Paragraph className="mt-3 mb-0" type="secondary">{allowBookingLink && "Kuantitas core dapat diambil dari booking. "}Gunakan satuan yang tertera untuk tiap item.</Typography.Paragraph>
  </Card>;
}

export function PriceEstimatePage() {
  const pricesQuery = useQuery({
    queryKey: ["booking-prices"],
    queryFn: () => api<{ items: BookingPrice[] }>("/settings/booking-prices"),
  });

  return (
    <div className="pricing-page">
      <PageHeader title="Estimasi Harga" subtitle="Hitung perkiraan biaya jaringan sebelum membuat booking." />
      <PriceEstimate pricesQuery={pricesQuery} />
    </div>
  );
}
