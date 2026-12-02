import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { defaultTubeColors, coreReference, type TubeConfig } from "../../lib/core-reference";

export function GlobalTubeTemplate({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["global-tube-template"], queryFn: () => api<TubeConfig>("/settings/tube-template") });
  const [count, setCount] = useState(12);
  const [colors, setColors] = useState(defaultTubeColors.join(", "));
  const [confirmed, setConfirmed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const config = query.data ?? { coresPerTube: 12, colors: defaultTubeColors, confirmed: false };
  const values = colors.split(",").map(color => color.trim()).filter(Boolean);
  const valid = Number.isInteger(count) && count > 0 && count <= 144 && values.length > 0 && new Set(values.map(value => value.toLowerCase())).size === values.length;
  useEffect(() => {
    if (query.data && !dirty) {
      setCount(query.data.coresPerTube);
      setColors(query.data.colors.join(", "));
    }
  }, [query.data, dirty]);
  const save = useMutation({
    meta: { successNotice: "Template tube global berhasil disimpan.", errorNotice: "Template tube global gagal disimpan." },
    mutationFn: () => api<TubeConfig>("/settings/tube-template", { method: "PATCH", data: { coresPerTube: count, colors: values, confirmed } }),
    onSuccess: async saved => {
      await Promise.all(["global-tube-template", "cable-inventory", "core-trace", "bookings"]
        .map(key => client.invalidateQueries({ queryKey: [key] })));
      setCount(saved.coresPerTube);
      setColors(saved.colors.join(", "));
      setConfirmed(false);
      setDirty(false);
    },
  });
  if (query.isPending) return <p className="small" role="status">Memuat template susunan tube global…</p>;
  if (query.isError) return <div className="alert alert-warning">Template global gagal dimuat. <button className="btn btn-sm btn-outline-primary" type="button" onClick={() => void query.refetch()}>Coba lagi</button></div>;
  return <section className="global-tube-template" aria-labelledby="global-tube-template-title">
    <header className="global-tube-template-header">
      <div>
        <h3 className="h6 mb-1" id="global-tube-template-title">Template susunan tube global</h3>
        <p className="small text-body-secondary mb-0">Dipakai sebagai acuan untuk kabel yang belum punya susunan tube.</p>
      </div>
      <span className={`badge ${config.confirmed ? "text-bg-success" : "text-bg-warning"}`}>{config.confirmed ? "Template aktif" : "Template awal"}</span>
    </header>
    {admin ? <>
      <div className="global-tube-template-fields">
        <label className="form-label mb-0">Core per tube
          <input className="form-control form-control-sm" type="number" min={1} max={144} value={count} onChange={event => { setCount(Number(event.target.value)); setConfirmed(false); setDirty(true); }} />
        </label>
        <label className="form-label mb-0">Urutan warna <span className="text-body-secondary">(pisahkan dengan koma)</span>
          <textarea className="form-control form-control-sm" rows={2} value={colors} onChange={event => { setColors(event.target.value); setConfirmed(false); setDirty(true); }} />
        </label>
      </div>
      <div className="global-tube-template-footer">
        <div>
          <p className="small text-body-secondary mb-2">Contoh: core 13 → {coreReference(13, { coresPerTube: count || 12, colors: values.length ? values : defaultTubeColors, confirmed: true }).label}.</p>
          <label className="small d-flex align-items-center gap-2 mb-0">
            <input className="form-check-input mt-0" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            Saya sudah meninjau perubahan template.
          </label>
        </div>
        <button className="btn btn-outline-primary btn-sm" type="button" disabled={!valid || !confirmed || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Menyimpan…" : "Simpan template"}</button>
      </div>
      {save.isError && <p className="small text-danger mb-0" role="alert">{save.error.message}</p>}
    </> : <p className="small text-body-secondary mt-3 mb-0">{config.coresPerTube} core per tube, {config.colors.join(", ")}</p>}
  </section>;
}
