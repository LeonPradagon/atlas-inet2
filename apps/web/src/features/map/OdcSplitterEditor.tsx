import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { coreReference, type TubeConfig } from "../../lib/core-reference";

type Output = { port: number; cableId: string; core: number; odpId: string };
type Splitter = { number: number; ratio: number; feederCore: number; outputs: Output[] };
type Target = { id: string; name: string; total: number; odpId: string; odpName: string; line: string | null; config: TubeConfig };
type Data = { revision: number; config: TubeConfig; splitters: Splitter[]; available: number[]; distribution: Target[] };
const ratios = [2, 4, 8, 16, 32, 64];

function chooseFeederCores(available: number[], count: number, perTube: number) {
  if (!count) return [];
  const groups = new Map<number, number[]>();
  const free = new Set(available);
  for (const core of available) {
    if (count > perTube) {
      if ((core - 1) % perTube !== 0) continue;
      const block = Array.from({ length: count }, (_, index) => core + index);
      if (block.every(number => free.has(number))) return block;
    } else {
      const tube = Math.floor((core - 1) / perTube);
      const group = groups.get(tube) ?? [];
      group.push(core);
      if (group.length === count) return group;
      groups.set(tube, group);
    }
  }
  return [];
}

function SplitterForm({ data, save, saving, error, onDirty }: {
  data: Data; save: (value: Splitter[], replace: boolean) => void;
  saving: boolean; error?: string; onDirty: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(data.splitters);
  const [replace, setReplace] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.splitters);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  const retainInputs = draft.length === data.splitters.length && draft.every(item => item.feederCore > 0);
  const inputs = retainInputs ? draft.map(item => item.feederCore)
    : chooseFeederCores(data.available, draft.length, data.config.coresPerTube);
  const cableById = new Map(data.distribution.map(target => [target.id,target]));
  const change = (index: number, value: Splitter) => {
    setDraft(previous => previous.map((entry, i) => i === index ? value : entry));
    setReplace(false);
  };
  const lines = (splitter: Splitter) => new Set(splitter.outputs.flatMap(output => {
    if (!output.odpId) return [];
    return [data.distribution.find(target => target.id === output.cableId && target.odpId === output.odpId)?.line ?? null];
  }));
  const fibers = new Set<string>();
  const odps = new Set<string>();
  const numbers = new Set<number>();
  let invalid = inputs.length !== draft.length;
  for (const splitter of draft) {
    if (!splitter.number || numbers.has(splitter.number)) invalid = true;
    numbers.add(splitter.number);
    const selectedLines = lines(splitter);
    if (splitter.ratio === 4 && (selectedLines.size > 1 || selectedLines.has(null))) invalid = true;
    for (const output of splitter.outputs) {
      const fiber = JSON.stringify([output.cableId,output.core]);
      if (!output.core || !output.cableId || !output.odpId || fibers.has(fiber) || odps.has(output.odpId)) invalid = true;
      fibers.add(fiber);
      odps.add(output.odpId);
    }
  }
  return <fieldset disabled={saving}>
    {draft.map((splitter, index) => <details className="border rounded p-2 mb-2" key={index} open={draft.length === 1 ? true : undefined}>
      <summary>
        <strong>Splitter {splitter.number} · 1:{splitter.ratio}</strong>
        {" · "}{inputs[index] ? coreReference(inputs[index],data.config).label : "Core feeder belum cukup"}
        {" · "}{splitter.outputs.filter(output => output.core && output.odpId).length}/{splitter.ratio} port terisi
      </summary>
      {splitter.feederCore > 0 && inputs[index] && splitter.feederCore !== inputs[index] && (
        <p className="small text-body-secondary mt-2 mb-0">
          Core feeder sebelumnya {coreReference(splitter.feederCore,data.config).label}.
        </p>
      )}
      <div className="d-flex flex-wrap gap-2 align-items-end mt-2">
        <label className="form-label mb-0">Nomor splitter
          <input type="number" min={1} max={4096} className="form-control form-control-sm" value={splitter.number || ""}
            onChange={event => change(index,{ ...splitter,number:event.target.valueAsNumber || 0 })} />
        </label>
        <label className="form-label mb-0">Rasio
          <select className="form-select form-select-sm" value={splitter.ratio} onChange={event => {
            const ratio = Number(event.target.value);
            change(index,{ ...splitter,ratio });
          }}>
            {ratios.map(ratio => <option key={ratio} value={ratio} disabled={splitter.outputs.some(output => output.port > ratio)}>1:{ratio}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => {
          setDraft(current => current.filter((_, i) => i !== index)); setReplace(false);
        }}>Hapus splitter {splitter.number}</button>
      </div>
      <div className="table-responsive mt-2">
        <table className="table table-sm align-middle mb-0">
          <thead><tr><th scope="col">Port</th><th scope="col">Kabel distribusi</th><th scope="col">Core</th><th scope="col">ODP tujuan</th></tr></thead>
          <tbody>{Array.from({length:splitter.ratio}, (_, i) => {
            const port = i + 1;
            const output = splitter.outputs.find(row => row.port === port);
            const prefix = `Splitter ${splitter.number}, port ${port}`;
            const selectedLine = [...lines(splitter)].find(Boolean);
            const update = (row?: Output) => change(index, {
              ...splitter, outputs: [...splitter.outputs.filter(item => item.port !== port), ...(row ? [row] : [])].sort((a,b) => a.port-b.port),
            });
            return <tr key={port}><th scope="row">{port}</th>
              <td><select aria-label={`${prefix}, kabel distribusi`} className="form-select form-select-sm" value={output?.cableId ?? ""}
                onChange={event => update(event.target.value ? { port,cableId:event.target.value,core:0,odpId:"" } : undefined)}>
                <option value="">Port kosong</option>
                {[...cableById.values()].map(cable => <option key={cable.id} value={cable.id}>{cable.name}</option>)}
              </select></td>
              <td>{output && <select aria-label={`${prefix}, core`} className="form-select form-select-sm" value={output.core}
                onChange={event => update({ ...output,core:Number(event.target.value) })}>
                <option value={0}>Pilih core</option>
                {Array.from({length:cableById.get(output.cableId)?.total ?? 0},(_, coreIndex) => {
                  const core = coreIndex + 1;
                  return <option key={core} value={core} disabled={core !== output.core && fibers.has(JSON.stringify([output.cableId,core]))}>
                    {coreReference(core,cableById.get(output.cableId)?.config).label}
                  </option>;
                })}
              </select>}</td>
              <td>{output && <select aria-label={`${prefix}, ODP tujuan`} className="form-select form-select-sm" value={output.odpId}
                onChange={event => update({ ...output,odpId:event.target.value })}>
                <option value="">Pilih ODP</option>
                {data.distribution.filter(target => target.id === output.cableId).map(target => (
                  <option key={target.odpId} value={target.odpId} disabled={target.odpId !== output.odpId &&
                    (odps.has(target.odpId) || (splitter.ratio === 4 && (!target.line || Boolean(selectedLine && target.line !== selectedLine))))}>
                    {target.odpName}
                  </option>
                ))}
              </select>}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </details>)}
    <button className="btn btn-sm btn-outline-primary" type="button" disabled={draft.length >= 288} onClick={() => {
      setDraft(previous => [...previous,{number:Math.max(0,...previous.map(item => item.number))+1,ratio:4,feederCore:0,outputs:[]}]);
      setReplace(false);
    }}>Tambah splitter</button>
    {dirty && data.splitters.length > 0 && <label className="form-check-label d-block my-2">
      <input className="form-check-input me-2" type="checkbox" checked={replace} onChange={event => setReplace(event.target.checked)} />
      Ganti konfigurasi splitter untuk feeder ini
    </label>}
    {inputs.length !== draft.length && <p className="small text-danger">Core feeder belum cukup sesuai aturan tube.</p>}
    {error && <p className="small text-danger" role="alert">{error}</p>}
    <button className="btn btn-primary d-block mt-2" type="button"
      disabled={!dirty || invalid || (data.splitters.length > 0 && !replace)}
      onClick={() => save(draft.map((splitter,index) => ({ ...splitter,feederCore:inputs[index] })), replace)}>
      {saving ? "Menyimpan…" : "Simpan splitter ODC"}
    </button>
  </fieldset>;
}

export function OdcSplitterEditor({ feederId, odcId, odcName, onDirty }: {
  feederId: string; odcId: string; odcName: string; onDirty: (dirty: boolean) => void;
}) {
  const path = `/assets/${encodeURIComponent(feederId)}/cores/odc-splitters/${encodeURIComponent(odcId)}`;
  const query = useQuery({ queryKey:["odc-splitters",feederId,odcId], queryFn:({ signal }) => api<Data>(path,{ signal }) });
  const [saved,setSaved] = useState<Data>();
  const data = saved ?? query.data;
  const mutation = useMutation({
    mutationFn: ({ splitters,replace }: { splitters: Splitter[]; replace: boolean }) =>
      api<Data>(path,{ method:"PUT",data:{revision:data?.revision,splitters,replace} }),
    onSuccess: value => setSaved(value),
  });
  return <section className="map-core-review" aria-label="Splitter ODC">
    <h5 className="h6">Splitter ODC · {odcName}</h5>
    <p className="small">Core feeder → splitter → port keluar → core distribusi → ODP.</p>
    {query.isPending && <p role="status">Memuat splitter dan tujuan ODP…</p>}
    {query.isError && <p role="alert">{query.error.message}{" "}
      <button type="button" className="btn btn-sm btn-link" onClick={() => void query.refetch()}>Coba lagi</button>
    </p>}
    {mutation.isSuccess && <p className="small text-success" role="status">Konfigurasi splitter tersimpan.</p>}
    {data && <SplitterForm key={data.revision} data={data} saving={mutation.isPending} error={mutation.error?.message}
      save={(splitters,replace) => mutation.mutate({ splitters,replace })} onDirty={onDirty} />}
  </section>;
}
