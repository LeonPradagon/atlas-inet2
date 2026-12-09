import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";

export type OltUplink = {
  olt: string; pon: string; splitter: string; ratio: number; output: number;
  otbName: string; otbPort: string; side: "A" | "B"; revision: number;
  branches: { assetId: string | null; side: "A" | "B"; splitter: string; ratio: number; output: number;
    otbName: string; otbPort: string; coreNumber: number }[];
};
type Result = { link: OltUplink | null; reference?: { olt?: string; pon?: string; ratio?: string; otbPort?: string } };
const fields = [
  ["olt","ID OLT"], ["pon","Port PON"], ["splitter","ID splitter"], ["ratio","Rasio 1:N"],
  ["output","Port keluar splitter"], ["otbPort","Port OTB"],
] as const;
type Draft = Record<typeof fields[number][0] | "capacity", string>;

export function OltUplinkEditor({ cableId, coreNumber, point, onDirty }: {
  cableId: string; coreNumber: number; point: { id: string; key: string; name: string; portDevice: { capacity: number | null; kind: string } };
  onDirty: (dirty: boolean) => void;
}) {
  const client = useQueryClient();
  const path = `/assets/${encodeURIComponent(cableId)}/cores/${coreNumber}/olt-uplink`;
  const key = ["olt-uplink", cableId, coreNumber];
  const query = useQuery({ queryKey: key, queryFn: () => api<Result>(path) });
  const [draft, setDraft] = useState<Draft>();
  const [confirmed, setConfirmed] = useState(false);
  const [revision, setRevision] = useState<number>();
  const current = query.data?.link;
  const source = current ?? query.data?.reference;
  const values = draft ?? {
    olt: source?.olt ?? "", pon: source?.pon ?? "", splitter: current?.splitter ?? "",
    ratio: String(typeof source?.ratio === "string" ? source.ratio.split(":")[1] ?? "" : source?.ratio ?? ""),
    output: String(current?.output ?? ""), otbPort: current && current.side !== point.key[0] ? "" : source?.otbPort ?? "", capacity: "",
  };
  const save = useMutation({
    mutationFn: () => api<Result>(path, { method: "PUT", data: {
      ...values, ratio: Number(values.ratio), output: Number(values.output), capacity: Number(values.capacity),
      otbId: point.id, pointKey: point.key, expectedRevision: revision ?? current?.revision ?? 0, confirmReplace: confirmed,
    } }),
    onSuccess: async (data) => {
      client.setQueryData(key, data);
      setDraft(undefined);
      setRevision(undefined);
      setConfirmed(false);
      onDirty(false);
      await client.invalidateQueries({ queryKey: ["core-trace"] });
    },
  });
  if (query.isPending) return <p role="status">Memuat jalur hulu…</p>;
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  const controls = point.portDevice.capacity == null ? [...fields, ["capacity","Kapasitas port OTB"] as const] : fields;
  return <form className="map-core-review" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
    <h5 className="h6">Jalur hulu FTTH · Core {coreNumber}</h5>
    <p className="small">{point.name} · Ujung {point.key[0]}</p>
    <fieldset disabled={save.isPending}>
      <div className="row g-2">{controls.map(([field, label]) => <label key={field} className="col-6 col-lg-4 form-label">
        {label}<input required className="form-control form-control-sm"
          placeholder={field === "otbPort" && point.portDevice.kind === "POP" ? "OTB-1:5" : undefined}
          type={["ratio","output","capacity"].includes(field) ? "number" : "text"}
          min={field === "ratio" ? 2 : 1} max={field === "output" ? Number(values.ratio) || undefined : field === "ratio" ? 128 : undefined}
          value={values[field]} onChange={event => {
            setRevision(revision ?? current?.revision ?? 0);
            setDraft({ ...values, [field]: event.target.value });
            setConfirmed(false);
            onDirty(true);
          }} />
      </label>)}</div>
      <p className="small mt-2">{values.olt || "OLT"} / PON {values.pon || "—"} → {values.splitter || "Splitter"} / Out {values.output || "—"} → Port OTB {values.otbPort || "—"} → Core {coreNumber}</p>
      {current && <label className="d-block mb-2"><input type="checkbox" className="form-check-input me-2" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)} />
        Ganti jalur {current.olt} / PON {current.pon} → {current.splitter} / Out {current.output} → {current.otbName} / {current.otbPort}
      </label>}
      <button className="btn btn-sm btn-primary" disabled={Boolean(current && !confirmed)} type="submit">Simpan jalur hulu</button>
    </fieldset>
    {save.isError && <p className="small text-danger mt-2" role="alert">{save.error.message}</p>}
    {save.isSuccess && !draft && <p className="small mt-2" role="status">Jalur hulu tersimpan.</p>}
  </form>;
}
