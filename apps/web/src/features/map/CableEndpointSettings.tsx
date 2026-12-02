import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { coreReference, readableAssetName, readableCoreReference } from "../../lib/core-reference";
import type { CableInventory } from "./cableInventoryTypes";

const statusLabel = { Available: "Tersedia", Booked: "Dibooking", Used: "Terpakai" };

export function CableEndpointSettings({ data: initialData, onSaved, onCancel, onDirtyChange }: {
  data: CableInventory; onSaved: () => Promise<void>; onCancel?: () => void; onDirtyChange?: (dirty: boolean) => void;
}) {
  const [data, setData] = useState(initialData);
  const [dirty, setDirty] = useState(false);
  const [search, setSearch] = useState({ A: "", B: "" });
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
  const a = useQuery({ queryKey: ["endpoint-search", data.id, "A", search.A],
    queryFn: () => api<{ id: string; name: string; distance: number }[]>(`/assets/${data.id}/cores/endpoint-assets?side=A&search=${encodeURIComponent(search.A)}`) });
  const b = useQuery({ queryKey: ["endpoint-search", data.id, "B", search.B],
    queryFn: () => api<{ id: string; name: string; distance: number }[]>(`/assets/${data.id}/cores/endpoint-assets?side=B&search=${encodeURIComponent(search.B)}`) });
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
    <div className="core-trace-section-heading"><div><h4 className="h6 mb-1">Tentukan lokasi ujung kabel</h4>
      <p className="small text-body-secondary mb-0">Pilih aset yang benar sesuai survei. Kandidat dibatasi 25 m dari ujung kabel.</p></div>
      {onCancel && <button className="btn btn-sm btn-outline-secondary" type="button" onClick={onCancel}>Kembali ke sambungan</button>}</div>
    <div className="cable-inventory-columns my-3">
      {(["A", "B"] as const).map(side => {
        const query = side === "A" ? a : b;
        const saved = data.endpoints.find(entry => entry.side === side);
        const coordinate = data.geometry?.coordinates.at(side === "A" ? 0 : -1);
        return <div className="border rounded-3 bg-body-tertiary p-3" key={side}>
          <label className="form-label d-block mb-2">Cari aset Ujung {side}
            <input className="form-control form-control-sm mt-1" value={search[side]} placeholder="Nama atau ID aset"
              onChange={event => setSearch(current => ({ ...current, [side]: event.target.value }))} />
          </label>
          <select aria-label={`Aset Ujung ${side}`} className="form-select form-select-sm" value={ends[side]}
            onChange={event => { setEnds(current => ({ ...current, [side]: event.target.value })); setReviewed(false); setDirty(true); }}>
            <option value="">Belum ditentukan</option>
            {saved && !query.data?.some(entry => entry.id === saved.nodeAssetId) && <option value={saved.nodeAssetId}>{readableAssetName(saved.name)} (Tersimpan)</option>}
            {query.data?.map(entry => <option value={entry.id} key={entry.id}>{readableAssetName(entry.name)} ({entry.distance} m dari ujung kabel)</option>)}
          </select>
          {coordinate && <small className="d-block text-body-secondary mt-2">{Number(coordinate[1]).toFixed(6)}, {Number(coordinate[0]).toFixed(6)}</small>}
          {query.isSuccess && !query.data.length && <small className="d-block">Aset belum ditemukan. Periksa posisi atau tambahkan aset jaringan sesuai survei.</small>}
          {query.isError && <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => void query.refetch()}>Muat ulang aset</button>}
        </div>;
      })}
    </div>
    {affected.length > 0 && <div className="small my-2" role="status"><strong>Sambungan yang terdampak</strong>
      <p>Perubahan ini melepas sambungan lama. Tinjau tiap core yang terdaftar dan catat kembali sisi baru.</p>
      <ul>{affected.map(core => <li key={core.id}><strong>{coreReference(core.coreNumber, data.config).label}</strong>. Status {statusLabel[core.status]}.
        {core.connections.filter(entry => changedSides.includes(entry.side as "A" | "B")).map(entry => entry.peerSegmentName
          ? ` Sambungan dari ${readableAssetName(entry.nodeAssetName)} menuju ${readableAssetName(entry.peerSegmentName)}, ${readableCoreReference(entry.peerReference ?? "Core belum tercatat")}.`
          : ` ${readableAssetName(entry.nodeAssetName)} menjadi titik akhir kabel.`)}
        {[...core.allocations, ...core.legacyBookings].length > 0 && <> Booking terkait: {[...core.allocations, ...core.legacyBookings]
          .map(entry => `${entry.customer}, ID ${entry.bookingId}`).join("; ")}.</>}</li>)}</ul>
    </div>}
    <label className="form-label d-block mt-4 mb-3">Alasan perubahan
      <input className="form-control form-control-sm mt-1" maxLength={500} value={note} onChange={event => { setNote(event.target.value); setDirty(true); }} />
    </label>
    <label className="small d-block my-2"><input type="checkbox" className="form-check-input me-2" checked={reviewed}
      onChange={event => { setReviewed(event.target.checked); setDirty(true); }} />Saya meninjau sambungan dan booking yang terdampak.</label>
    <div className="d-flex flex-wrap gap-2"><button className="btn btn-outline-primary" type="button"
      disabled={!changedSides.length || !reviewed || !note.trim() || save.isPending} onClick={() => save.mutate()}>
      Simpan lokasi ujung</button>
      {onCancel && <button className="btn btn-outline-secondary" type="button" onClick={onCancel} disabled={save.isPending}>Batal</button>}</div>
    {save.isError && <p className="small text-danger mt-2" role="alert">{save.error.message}</p>}
  </section>;
}
