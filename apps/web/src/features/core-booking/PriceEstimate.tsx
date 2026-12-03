import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import ExcelJS from "exceljs";
import { useState } from "react";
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

  return (
      <section className="card panel-card procurement-card">
        <div className="card-header procurement-card-header">
          <div><span className="pricing-eyebrow">KALKULASI & KELUARAN</span><h3>Kalkulator harga jaringan</h3><p>Masukkan jumlah core, panjang kabel dalam kilometer, atau kuantitas material; biaya dihitung dari tarif tersimpan.</p></div>
          <button className="btn btn-outline-primary atlas-secondary-action" disabled={!procurementLines.some((line) => line.quantity > 0) || pricesQuery.isPending || pricesQuery.isError || (allowBookingLink && bookingsQuery.isPending)} onClick={() => void exportProcurement()} type="button"><i aria-hidden="true" className="bi bi-file-earmark-spreadsheet atlas-secondary-action-icon" />Unduh XLSX</button>
        </div>
        <div className="card-body procurement-card-body">
          {hasChanges && <div className="alert alert-warning py-2">Simpan perubahan harga terlebih dahulu. Kalkulasi memakai tarif yang sudah tersimpan.</div>}
          <div className="row g-3 mb-4">
            <div className="col-md-6"><label className="form-label" htmlFor="procurement-reference">Referensi procurement</label><input className="form-control" id="procurement-reference" maxLength={100} onChange={(event) => setProcurementReference(event.target.value)} placeholder="Nama proyek atau nomor dokumen" value={procurementReference} /></div>
          {allowBookingLink && <div className="col-md-6"><label className="form-label" htmlFor="procurement-booking">Tautkan booking core (opsional)</label><select className="form-select" id="procurement-booking" onChange={(event) => setProcurementBookingId(event.target.value)} value={procurementBookingId}><option value="">Isi kuantitas core manual</option>{bookingsQuery.data?.filter((booking) => !["Rejected", "Released", "Expired"].includes(booking.status)).map((booking) => <option key={booking.id} value={booking.id}>{booking.id}, {booking.customer}, {bookingCoreAllocationCount(booking)} alokasi core, {booking.status}</option>)}</select><div className="form-text">Jika dipilih, kuantitas tarif bersatuan core mengikuti total alokasi core pada booking.</div></div>}
          </div>
          {allowBookingLink && bookingsQuery.isError && <p role="status">Daftar booking gagal dimuat. Kuantitas tetap bisa diisi manual.</p>}
          {pricesQuery.isPending ? <p role="status">Memuat tarif…</p> : pricesQuery.isError ? <div className="alert alert-danger">Tarif gagal dimuat.</div> : <div className="table-responsive procurement-table-wrap"><table className="table align-middle procurement-table"><thead><tr><th>Item</th><th>Kuantitas</th><th>Satuan</th><th>Harga satuan</th><th>Spesifikasi / beamwidth</th><th>Status harga</th><th>Subtotal</th></tr></thead><tbody>{procurementLines.map((line) => <tr key={`${line.index}-${line.item.name}`}><td><strong>{line.item.name}</strong></td><td>{line.linkedCoreQuantity !== undefined ? <span className="procurement-linked-quantity">{line.quantity.toLocaleString("id-ID")} <i className="bi bi-link-45deg" title="Dari booking core" /></span> : <input aria-label={`Kuantitas ${line.item.name}`} className="form-control procurement-quantity" min="0" onChange={(event) => setProcurementQuantities((current) => ({ ...current, [line.index]: event.target.value }))} step={line.item.unit.trim().toLowerCase() === "km" ? "0.001" : "0.01"} type="number" value={procurementQuantities[line.index] ?? ""} />}</td><td><span className="pricing-unit-badge">{line.item.unit}</span></td><td className="text-nowrap">{formatRupiah(Math.round(line.item.price * 100))}</td><td><input aria-label={`Spesifikasi ${line.item.name}`} className="form-control procurement-specification" maxLength={120} onChange={(event) => setProcurementSpecifications((current) => ({ ...current, [line.index]: event.target.value }))} placeholder={/beamwidth/iu.test(line.item.name) ? "Contoh: 18 GHz, beamwidth 3°" : "Catatan opsional"} value={line.specification} /></td><td>{line.item.price > 0 ? <span className="procurement-price-status is-set">Tersedia</span> : <span className="procurement-price-status">Belum diatur</span>}</td><td className="text-nowrap fw-semibold">{formatRupiah(line.subtotalCents)}</td></tr>)}{!procurementLines.length && <tr><td className="text-muted py-4 text-center" colSpan={7}>Belum ada tarif di Manajemen Harga.</td></tr>}</tbody><tfoot><tr><th colSpan={6} className="text-end">Total estimasi</th><th className="text-nowrap">{formatRupiah(totalProcurementCents)}</th></tr></tfoot></table></div>}
          {procurementLines.some((line) => line.quantity > 0 && line.item.price <= 0) && <div className="alert alert-warning mt-3 mb-0 py-2">Ada item berkuantitas yang harganya belum diatur. Total sementara belum mencakup biaya item tersebut.</div>}
          <div className="procurement-note"><i className="bi bi-info-circle" /><span>{allowBookingLink && "Kuantitas core dapat diambil dari booking. "}Gunakan satuan yang tertera untuk tiap item.</span></div>
        </div>
      </section>
  );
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
