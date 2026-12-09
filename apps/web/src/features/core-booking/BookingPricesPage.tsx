import { AtlasTable } from "../../components/AtlasTable";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, Button, Card, Col, Input, InputNumber, Row, Spin, Statistic, Typography } from "antd";
import { PageHeader } from "../../components/PageHeader";
import { PriceEstimate, pricePerKilometer, type BookingPrice } from "./PriceEstimate";
import { api } from "../../lib/api";

const defaultPrices: BookingPrice[] = [
  { name: "Kabel fiber optik", unit: "km", price: 0 },
  { name: "Tiang", unit: "unit", price: 0 },
];

export function BookingPricesPage() {
  const client = useQueryClient();
  const [estimateVersion, setEstimateVersion] = useState(0);
  const [prices, setPrices] = useState(defaultPrices);
  const { data: user } = useQuery({ queryKey: ["me"], queryFn: () => api<{ role: string }>("/me") });
  const pricesQuery = useQuery({ queryKey: ["booking-prices"], queryFn: () => api<{ items: BookingPrice[] }>("/settings/booking-prices") });
  const save = useMutation({
    meta: { successNotice: "Daftar harga berhasil disimpan.", errorNotice: "Harga tidak dapat disimpan." },
    mutationFn: (items: BookingPrice[]) => api<{ items: BookingPrice[] }>("/settings/booking-prices", { method: "PATCH", data: { items } }),
    onSuccess: async ({ items }) => {
      setPrices(items.map(pricePerKilometer));
      client.setQueryData(["booking-prices"], { items });
      setEstimateVersion(version => version + 1);
      await client.invalidateQueries({ queryKey: ["booking-prices"] });
    },
  });
  useEffect(() => { if (pricesQuery.data) setPrices(pricesQuery.data.items.map(pricePerKilometer)); }, [pricesQuery.data]);
  const savedPrices = pricesQuery.data?.items.map(pricePerKilometer) ?? defaultPrices;
  const hasChanges = JSON.stringify(prices) !== JSON.stringify(savedPrices);
  const completedPrices = prices.filter(item => item.price > 0).length;
  const canSave = prices.length > 0 && prices.length <= 50 && prices.every(item =>
    (item.cableCores === undefined || (Number.isInteger(item.cableCores) && item.cableCores >= 1 && item.cableCores <= 4096)) &&
    item.name.trim() && item.unit.trim() && Number.isFinite(item.price) && item.price >= 0 && item.price <= Number.MAX_SAFE_INTEGER && Math.round(item.price * 100) / 100 === item.price
  );
  const update = (index: number, patch: Partial<BookingPrice>) => setPrices(current => current.map((item, i) => i === index ? { ...item, ...patch } : item));
  const isAdmin = user?.role === "ADMIN";
  const data = prices.map((item, index) => ({ ...item, key: item.id ?? `item-${index}`, index }));

  return <div className="pricing-page">
    <PageHeader subtitle="Kelola referensi harga satuan untuk kabel, kapasitas core, dan material jaringan." title="Manajemen Harga" />
    <Row gutter={[16, 16]} className="pricing-summary">
      <Col xs={24} md={8}><Card className="panel-card"><Statistic title="Item harga" value={prices.length} suffix={<Typography.Text type="secondary">jenis material</Typography.Text>} /></Card></Col>
      <Col xs={24} md={8}><Card className="panel-card"><Statistic title="Harga terisi" value={completedPrices} suffix={`/ ${prices.length}`} /></Card></Col>
      <Col xs={24} md={8}><Card className="panel-card"><Statistic title="Status perubahan" value={hasChanges ? "Belum disimpan" : "Tersimpan"} valueStyle={{ fontSize: 20, color: hasChanges ? "#d48806" : "#16845b" }} /></Card></Col>
    </Row>
    <Card className="panel-card pricing-card" title={<><Typography.Text type="secondary">REFERENSI PENGADAAN</Typography.Text><Typography.Title level={4}>Daftar harga satuan</Typography.Title><Typography.Paragraph type="secondary">Untuk item kabel, isi jumlah core bawaan dan tarif per kilometer. Biarkan kapasitas kosong untuk item seperti tiang.</Typography.Paragraph></>}
      extra={isAdmin && <Button disabled={pricesQuery.isPending || pricesQuery.isError || prices.length >= 50} onClick={() => setPrices(current => [...current, { name: "", unit: "unit", price: 0 }])}>Tambah item</Button>}>
      {pricesQuery.isPending ? <div className="pricing-loading"><Spin /> Memuat daftar harga…</div> : pricesQuery.isError ?
        <Alert type="error" showIcon message="Daftar harga gagal dimuat. Muat ulang halaman untuk mencoba lagi." /> : <>
          <AtlasTable  size="small" dataSource={data} pagination={false} scroll={{ x: 820 }} locale={{ emptyText: <div className="pricing-empty"><strong>Belum ada item harga</strong><span>Tambahkan item untuk mulai mengelola referensi harga.</span></div> }}
            columns={[
              { key: "number", title: "#", width: 56, render: (_, item) => String(item.index + 1).padStart(2, "0") },
              { key: "name", title: "Nama item", width: 220, render: (_, item) => isAdmin ? <Input aria-label={`Nama item harga ${item.index + 1}`} maxLength={80} placeholder="Contoh: Kabel fiber optik" value={item.name} onChange={event => update(item.index, { name: event.target.value })} /> : item.name },
              { key: "unit", title: "Satuan", width: 120, render: (_, item) => isAdmin ? <Input aria-label={`Satuan item harga ${item.index + 1}`} readOnly={item.cableCores !== undefined} maxLength={24} placeholder="km" value={item.unit} onChange={event => update(item.index, { unit: event.target.value })} /> : `/${item.unit}` },
              { key: "cores", title: "Kapasitas kabel", width: 150, render: (_, item) => isAdmin ? <InputNumber aria-label={`Kapasitas kabel dalam core untuk item ${item.index + 1}`} min={1} max={4096} precision={0} placeholder="—" className="w-100" value={item.cableCores} onChange={value => update(item.index, { cableCores: value == null ? undefined : Number(value), unit: value == null ? item.unit : "km" })} /> : item.cableCores ? `${item.cableCores} core` : "—" },
              { key: "price", title: "Harga satuan", width: 180, render: (_, item) => isAdmin ? <InputNumber aria-label={`Harga item ${item.index + 1}`} min={0} max={Number.MAX_SAFE_INTEGER} precision={2} prefix="Rp" className="w-100" value={item.price} onChange={value => update(item.index, { price: Number(value ?? 0) })} /> : `Rp${item.price.toLocaleString("id-ID", { maximumFractionDigits: 2 })}` },
              ...(isAdmin ? [{ key: "actions", title: "Aksi", width: 72, render: (_: unknown, item: (typeof data)[number]) => <Button aria-label={`Hapus ${item.name || "item harga"}`} danger type="text" onClick={() => setPrices(current => current.filter((_, i) => i !== item.index))}>Hapus</Button> }] : []),
            ]} />
          <div className="pricing-card-footer">
            <Typography.Text type="secondary">Harga Rp0 menandakan nilai belum ditetapkan. Gunakan satuan konsisten seperti km, core, atau unit.</Typography.Text>
            {isAdmin ? <Button type="primary" disabled={pricesQuery.isPending || pricesQuery.isError || save.isPending || !hasChanges || !canSave} loading={save.isPending} onClick={() => save.mutate(prices)}>Simpan perubahan</Button> : <Typography.Text type="secondary">Mode lihat saja, perubahan hanya oleh ADMIN</Typography.Text>}
          </div>
        </>}
    </Card>
    <PriceEstimate allowBookingLink key={estimateVersion} pricesQuery={pricesQuery} hasChanges={hasChanges} />
  </div>;
}
