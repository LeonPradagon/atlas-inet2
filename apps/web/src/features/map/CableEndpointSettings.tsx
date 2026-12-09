import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Input, Select, Space, Typography } from "antd";
import { api } from "../../lib/api";
import { coreReference, readableAssetName, readableCoreReference } from "../../lib/core-reference";
import type { CableInventory } from "./cableInventoryTypes";

const statusLabel = { Available: "Tersedia", Booked: "Dibooking", Used: "Terpakai" };

export function CableEndpointSettings({ data: initialData, onSaved, onCancel, onDirtyChange }: {
  data: CableInventory; onSaved: () => Promise<void>; onCancel?: () => void; onDirtyChange?: (dirty: boolean) => void;
}) {
  const [data, setData] = useState(initialData);
  const [dirty, setDirty] = useState(false);
  const [ends, setEnds] = useState<Record<"A" | "B", string>>({
    A: initialData.endpoints.find(entry => entry.side === "A")?.nodeAssetId ?? "",
    B: initialData.endpoints.find(entry => entry.side === "B")?.nodeAssetId ?? "",
  });
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => {
    if (dirty) return;
    setData(initialData);
    setEnds({ A: initialData.endpoints.find(entry => entry.side === "A")?.nodeAssetId ?? "",
      B: initialData.endpoints.find(entry => entry.side === "B")?.nodeAssetId ?? "" });
  }, [initialData, dirty]);
  useEffect(() => { onDirtyChange?.(dirty || note.trim().length > 0 || reviewed); }, [dirty, note, reviewed, onDirtyChange]);
  const a = useQuery({ queryKey: ["endpoint-search", data.id, "A"],
    queryFn: () => api<{ id: string; name: string; distance: number }[]>(`/assets/${data.id}/cores/endpoint-assets?side=A`) });
  const b = useQuery({ queryKey: ["endpoint-search", data.id, "B"],
    queryFn: () => api<{ id: string; name: string; distance: number }[]>(`/assets/${data.id}/cores/endpoint-assets?side=B`) });
  const changedSides = (["A", "B"] as const).filter(side => ends[side] !== (data.endpoints.find(entry => entry.side === side)?.nodeAssetId ?? ""));
  const affected = data.cores.filter(core => core.connections.some(connection => changedSides.includes(connection.side as "A" | "B")));
  const save = useMutation({
    meta: { successNotice: "Aset ujung kabel berhasil disimpan.", errorNotice: "Aset ujung gagal disimpan." },
    mutationFn: () => api(`/assets/${data.id}/cores/connections`, { method: "POST", data: {
      expectedRevision: data.revision, source: "Data operasional", note, reviewedEndpoints: reviewed,
      segmentEndpoints: Object.fromEntries(changedSides.map(side => [side, ends[side] || null])),
    } }), onSuccess: async () => { await onSaved(); setDirty(false); },
  });
  return <section className="cable-inventory-section core-trace-endpoint-editor">
    <div className="core-trace-section-heading"><div><Typography.Title level={5}>Tentukan lokasi ujung kabel</Typography.Title>
      <Typography.Paragraph type="secondary">Pilih aset yang benar sesuai survei. Kandidat dibatasi 25 m dari ujung kabel.</Typography.Paragraph></div>
      {onCancel && <Button onClick={onCancel}>Kembali ke sambungan</Button>}</div>
    <div className="cable-inventory-columns my-3">
      {(["A", "B"] as const).map(side => {
        const query = side === "A" ? a : b;
        const saved = data.endpoints.find(entry => entry.side === side);
        const coordinate = data.geometry?.coordinates.at(side === "A" ? 0 : -1);
        const options = [
          { value: "", label: "Belum ditentukan" },
          ...(saved && !query.data?.some(entry => entry.id === saved.nodeAssetId)
            ? [{ value: saved.nodeAssetId, label: `${readableAssetName(saved.name)} (Tersimpan)` }]
            : []),
          ...(query.data ?? []).map(entry => ({ value: entry.id, label: `${readableAssetName(entry.name)} (${entry.distance} m dari ujung kabel)` })),
        ];
        return <div className="border rounded-3 bg-body-tertiary p-3" key={side}>
          <label className="form-label d-block mb-2" htmlFor={`cable-endpoint-${side}`}>Pilih aset Ujung {side}</label>
          <Select aria-label={`Aset Ujung ${side}`} id={`cable-endpoint-${side}`} className="w-100" showSearch optionFilterProp="label"
            value={ends[side]} loading={query.isPending} options={options}
            onChange={value => { setEnds(current => ({ ...current, [side]: value })); setReviewed(false); setDirty(true); }} />
          {coordinate && <Typography.Text className="d-block mt-2" type="secondary">{Number(coordinate[1]).toFixed(6)}, {Number(coordinate[0]).toFixed(6)}</Typography.Text>}
          {query.isSuccess && !query.data.length && <Typography.Text className="d-block mt-2" type="secondary">Aset belum ditemukan. Periksa posisi atau tambahkan aset jaringan sesuai survei.</Typography.Text>}
          {query.isError && <Button className="mt-2" size="small" onClick={() => void query.refetch()}>Muat ulang aset</Button>}
        </div>;
      })}
    </div>
    {affected.length > 0 && <Alert className="my-3" type="warning" showIcon message="Sambungan yang terdampak"
      description={<><p>Perubahan ini melepas sambungan lama. Tinjau tiap core yang terdaftar dan catat kembali sisi baru.</p>
      <ul>{affected.map(core => <li key={core.id}><strong>{coreReference(core.coreNumber, data.config).label}</strong>. Status {statusLabel[core.status]}.
        {core.connections.filter(entry => changedSides.includes(entry.side as "A" | "B")).map(entry => entry.peerSegmentName
          ? ` Sambungan dari ${readableAssetName(entry.nodeAssetName)} menuju ${readableAssetName(entry.peerSegmentName)}, ${readableCoreReference(entry.peerReference ?? "Core belum tercatat")}.`
          : ` ${readableAssetName(entry.nodeAssetName)} menjadi titik akhir kabel.`)}
        {[...core.allocations, ...core.legacyBookings].length > 0 && <> Booking terkait: {[...core.allocations, ...core.legacyBookings]
          .map(entry => `${entry.customer}, ID ${entry.bookingId}`).join("; ")}.</>}</li>)}</ul></>} />}
    <label className="form-label d-block mt-4 mb-2" htmlFor="cable-endpoint-change-note">Alasan perubahan</label>
    <Input id="cable-endpoint-change-note" maxLength={500} value={note} onChange={event => { setNote(event.target.value); setDirty(true); }} />
    <Checkbox className="d-block my-3" checked={reviewed} onChange={event => { setReviewed(event.target.checked); setDirty(true); }}>
      Saya meninjau sambungan dan booking yang terdampak.
    </Checkbox>
    <Space wrap><Button type="primary" disabled={!changedSides.length || !reviewed || !note.trim() || save.isPending} loading={save.isPending} onClick={() => save.mutate()}>
      Simpan lokasi ujung</Button>
      {onCancel && <Button onClick={onCancel} disabled={save.isPending}>Batal</Button>}</Space>
    {save.isError && <Alert className="mt-3" type="error" showIcon message={save.error.message} />}
  </section>;
}
