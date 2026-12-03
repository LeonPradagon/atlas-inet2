import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PriceEstimate, pricePerKilometer, type BookingPrice } from "./PriceEstimate";
import { PageHeader } from "../../components/PageHeader";
import { api } from "../../lib/api";

const defaultPrices: BookingPrice[] = [
  { name: "Kabel fiber optik", unit: "km", price: 0 },
  { name: "Tiang", unit: "unit", price: 0 },
];

export function BookingPricesPage() {
  const client = useQueryClient();
  const [estimateVersion, setEstimateVersion] = useState(0);
  const [prices, setPrices] = useState(defaultPrices);
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ role: string }>("/me"),
  });
  const pricesQuery = useQuery({
    queryKey: ["booking-prices"],
    queryFn: () => api<{ items: BookingPrice[] }>("/settings/booking-prices"),
  });
  const save = useMutation({
    meta: {
      successNotice: "Daftar harga berhasil disimpan.",
      errorNotice: "Harga tidak dapat disimpan.",
    },
    mutationFn: (items: BookingPrice[]) => api<{ items: BookingPrice[] }>("/settings/booking-prices", { method: "PATCH", data: { items } }),
    onSuccess: async ({ items }) => {
      setPrices(items.map(pricePerKilometer));
      client.setQueryData(["booking-prices"], { items });
      setEstimateVersion((version) => version + 1);
      await client.invalidateQueries({ queryKey: ["booking-prices"] });
    },
  });
  useEffect(() => {
    if (pricesQuery.data) setPrices(pricesQuery.data.items.map(pricePerKilometer));
  }, [pricesQuery.data]);
  const savedPrices = pricesQuery.data?.items.map(pricePerKilometer) ?? defaultPrices;
  const hasChanges = JSON.stringify(prices) !== JSON.stringify(savedPrices);
  const completedPrices = prices.filter((item) => item.price > 0).length;
  const canSave = prices.length > 0 && prices.length <= 50 && prices.every((item) =>
    (item.cableCores === undefined || (Number.isInteger(item.cableCores) && item.cableCores >= 1 && item.cableCores <= 4096)) &&
    item.name.trim() && item.unit.trim() && Number.isFinite(item.price) && item.price >= 0 && item.price <= Number.MAX_SAFE_INTEGER && Math.round(item.price * 100) / 100 === item.price
  );
  return (
    <div className="pricing-page">
      <PageHeader subtitle="Kelola referensi harga satuan untuk kabel, kapasitas core, dan material jaringan." title="Manajemen Harga" />
      <div className="row g-3 mb-4 pricing-summary">
        <div className="col-md-4"><div className="metric-card"><span className="metric-icon blue"><i className="bi bi-list-check" /></span><div><span className="metric-label">Item harga</span><strong>{prices.length}</strong><small>Jenis material terdaftar</small></div></div></div>
        <div className="col-md-4"><div className="metric-card"><span className="metric-icon green"><i className="bi bi-currency-exchange" /></span><div><span className="metric-label">Harga terisi</span><strong>{completedPrices}<span className="pricing-count-total"> / {prices.length}</span></strong><small>Item memiliki nilai di atas Rp0</small></div></div></div>
        <div className="col-md-4"><div className="metric-card"><span className={`metric-icon ${hasChanges ? "orange" : "purple"}`}><i className={`bi ${hasChanges ? "bi-pencil-square" : "bi-check2-circle"}`} /></span><div><span className="metric-label">Status perubahan</span><strong className="pricing-state-value">{hasChanges ? "Belum disimpan" : "Tersimpan"}</strong><small>{user?.role === "ADMIN" ? "Hanya ADMIN dapat mengubah harga" : "Mode lihat saja"}</small></div></div></div>
      </div>
      <section className="card panel-card pricing-card">
        <div className="card-header pricing-card-header">
          <div>
            <span className="pricing-eyebrow">REFERENSI PENGADAAN</span>
            <h3>Daftar harga satuan</h3>
            <p>Untuk item kabel, isi jumlah core bawaan (misalnya 48) dan tarif per kilometer, lalu simpan. Biarkan kapasitas kosong untuk item seperti tiang.</p>
          </div>
          {user?.role === "ADMIN" && <button className="btn btn-outline-primary atlas-secondary-action pricing-add-top" disabled={pricesQuery.isPending || pricesQuery.isError || prices.length >= 50} onClick={() => setPrices((current) => [...current, { name: "", unit: "unit", price: 0 }])} type="button"><i aria-hidden="true" className="bi bi-plus-lg atlas-secondary-action-icon" />Tambah item</button>}
        </div>
        <div className="card-body pricing-card-body">
          {pricesQuery.isPending ? <div className="pricing-loading" role="status"><span className="spinner-border spinner-border-sm" /> Memuat daftar harga...</div> : pricesQuery.isError ? <div className="alert alert-danger mb-0">Daftar harga gagal dimuat. Muat ulang halaman untuk mencoba lagi.</div> : <>
            <div className="pricing-table-wrap">
              <div className="table-responsive">
                <table className="table align-middle pricing-table">
                  <thead><tr><th className="pricing-number">#</th><th>Nama item</th><th>Satuan</th><th>Kapasitas kabel</th><th>Harga satuan</th>{user?.role === "ADMIN" && <th aria-label="Aksi" />}</tr></thead>
                  <tbody>
                    {prices.map((item, index) => (
                      <tr key={item.id ?? index}>
                        <td className="pricing-number">{String(index + 1).padStart(2, "0")}</td>
                        <td>{user?.role === "ADMIN" ? <input aria-label={`Nama item harga ${index + 1}`} className="form-control pricing-item-input" maxLength={80} onChange={(event) => setPrices((current) => current.map((row, i) => i === index ? { ...row, name: event.target.value } : row))} placeholder="Contoh: Kabel fiber optik" value={item.name} /> : <span className="pricing-item-name">{item.name}</span>}</td>
                        <td>{user?.role === "ADMIN" ? <input aria-label={`Satuan item harga ${index + 1}`} className="form-control pricing-unit-input" readOnly={item.cableCores !== undefined} maxLength={24} onChange={(event) => setPrices((current) => current.map((row, i) => i === index ? { ...row, unit: event.target.value } : row))} placeholder="km" value={item.unit} /> : <span className="pricing-unit-badge">/{item.unit}</span>}</td>
                        <td>{user?.role === "ADMIN" ? (
                          <input aria-label={`Kapasitas kabel dalam core untuk item ${index + 1}`} className="form-control" type="number" min={1} max={4096} placeholder="—" value={item.cableCores ?? ""} onChange={(event) => {
                            const cableCores = event.target.value ? Number(event.target.value) : undefined;
                            setPrices((current) => current.map((row, i) => i === index ? { ...row, cableCores, unit: cableCores === undefined ? row.unit : "km" } : row));
                          }} />
                        ) : item.cableCores ? `${item.cableCores} core` : "—"}</td>
                        <td>{user?.role === "ADMIN" ? <div className="input-group pricing-price-input"><span className="input-group-text">Rp</span><input aria-label={`Harga item ${index + 1}`} className="form-control" min="0" onChange={(event) => setPrices((current) => current.map((row, i) => i === index ? { ...row, price: Number(event.target.value) } : row))} type="number" step="0.01" value={item.price} /></div> : <span className="pricing-price-value">Rp{item.price.toLocaleString("id-ID", { maximumFractionDigits: 2 })}</span>}</td>
                        {user?.role === "ADMIN" && <td className="pricing-action-cell"><button aria-label={`Hapus ${item.name || "item harga"}`} className="btn btn-sm btn-outline-danger pricing-remove" onClick={() => setPrices((current) => current.filter((_, i) => i !== index))} type="button"><i aria-hidden="true" className="bi bi-trash3" /><span className="visually-hidden">Hapus</span></button></td>}
                      </tr>
                    ))}
                    {!prices.length && <tr><td className="pricing-empty" colSpan={user?.role === "ADMIN" ? 6 : 5}><i className="bi bi-inboxes" /><strong>Belum ada item harga</strong><span>Tambahkan item untuk mulai mengelola referensi harga.</span></td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="pricing-card-footer">
              <div className="pricing-footer-note"><i className="bi bi-info-circle" /><span>Harga Rp0 menandakan nilai belum ditetapkan. Satuan dapat disesuaikan dengan kebutuhan, misalnya km, core, atau unit.</span></div>
              {user?.role === "ADMIN" ? <div className="pricing-actions">
                <button className="btn btn-outline-primary atlas-secondary-action" disabled={pricesQuery.isPending || pricesQuery.isError || save.isPending || !hasChanges || !canSave} onClick={() => save.mutate(prices)} type="button"><i aria-hidden="true" className="bi bi-check2-circle atlas-secondary-action-icon" />{save.isPending ? "Menyimpan..." : "Simpan perubahan"}</button>
              </div> : <span className="pricing-readonly"><i className="bi bi-lock-fill" /> Mode lihat saja, perubahan hanya oleh ADMIN</span>}
            </div>
          </>}
        </div>
      </section>
      <PriceEstimate allowBookingLink key={estimateVersion} pricesQuery={pricesQuery} hasChanges={hasChanges} />
    </div>
  );
}
