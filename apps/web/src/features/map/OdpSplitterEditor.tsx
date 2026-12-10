import { ConfigProvider, Button, Checkbox, Input, Select } from "antd";
import { AntDisclosure } from "../../components/AntDisclosure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { coreReference, readableAssetName, type TubeConfig } from "../../lib/core-reference";

type Port = {
  port: number; dropAssetId: string; dropReference: string; customerId: string;
  usage: "Used" | "Idle"; connectivity: string; remark: string;
};
type Splitter = { number: number; ratio: number; inputCore: number; inputRemark: string; ports: Port[] };
type Data = {
  revision: number; config: TubeConfig; inputCable: string; splitters: Splitter[];
  inputs: { number: number; available: boolean; source: string | null }[];
  drops: { id: string; name: string }[]; takenNumbers: number[];
};
const ratios = [2, 4, 8, 16, 32, 64];
const statuses = ["Disconnected", "Connected", "Spliced", "Pass-through", "Terminated", "Pending Splice"];

function OdpForm({ data, save, saving, error, onDirty }: {
  data: Data; save: (splitters: Splitter[], replace: boolean) => void; saving: boolean;
  error?: string; onDirty: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(data.splitters);
  const [replace, setReplace] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.splitters);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty,onDirty]);
  const edit = (index: number, item: Splitter) => {
    setDraft(previous => previous.map((entry,i) => i === index ? item : entry));
    setReplace(false);
  };
  const replacements = data.splitters.flatMap(old => {
    const current = draft.find(item => item.number === old.number);
    if (!current || current.inputCore !== old.inputCore || current.ratio !== old.ratio) return [`Splitter ${old.number}`];
    return old.ports.flatMap(port => {
      const next = current.ports.find(row => row.port === port.port);
      return !next || port.dropAssetId !== next.dropAssetId || port.dropReference !== next.dropReference ||
        port.customerId !== next.customerId ? [`Splitter ${old.number} · Port ${port.port}`] : [];
    });
  });
  const inputNumbers = new Set<number>();
  const splitterNumbers = new Set(data.takenNumbers);
  let invalid = false;
  for (const splitter of draft) {
    if (!Number.isSafeInteger(splitter.number) || splitter.number < 1 || splitter.number > 4096 ||
      splitterNumbers.has(splitter.number) || inputNumbers.has(splitter.inputCore) ||
      !data.inputs.some(input => input.number === splitter.inputCore && input.available)) invalid = true;
    splitterNumbers.add(splitter.number);
    inputNumbers.add(splitter.inputCore);
    if (splitter.ports.some(port => (port.usage === "Used" || port.connectivity === "Connected") &&
      (!(port.dropAssetId || port.dropReference.trim()) || !port.customerId.trim()))) invalid = true;
  }
  return <ConfigProvider componentDisabled={saving}><fieldset disabled={saving}>
    {draft.map((splitter,index) => <AntDisclosure className="border rounded p-2 mb-2" key={index} defaultOpen={draft.length === 1} title={<span>
        <strong>Splitter {splitter.number} · 1:{splitter.ratio}</strong>
        {" · "}{splitter.inputCore ? coreReference(splitter.inputCore,data.config).label : "Pilih core input"}
        {" · "}{splitter.ports.filter(port => port.dropAssetId || port.dropReference || port.customerId).length}/{splitter.ratio} port terisi
      </span>}>
      <div className="d-flex flex-wrap align-items-end gap-2 mt-2">
        <label className="form-label mb-0">Nomor splitter
          <Input type="number" min={1} max={4096} size="small" value={splitter.number || ""}
            onChange={event => edit(index,{ ...splitter,number:event.target.valueAsNumber || 0 })} />
        </label>
        <label className="form-label mb-0">Rasio
          <Select size="small" className="w-100" value={splitter.ratio}
            onChange={selection => edit(index,{ ...splitter,ratio:Number(selection) })}>
            {ratios.map(ratio => <Select.Option key={ratio} value={ratio} disabled={splitter.ports.some(port => port.port > ratio)}>1:{ratio}</Select.Option>)}
          </Select>
        </label>
        <label className="form-label mb-0">Core input
          <Select size="small" className="w-100" value={splitter.inputCore}
            onChange={selection => edit(index,{ ...splitter,inputCore:Number(selection) })}>
            <Select.Option value={0}>Pilih core input</Select.Option>
            {data.inputs.map(input => <Select.Option key={input.number} value={input.number} disabled={!input.available ||
              (input.number !== splitter.inputCore && inputNumbers.has(input.number))}>
              {coreReference(input.number,data.config).label}{input.source ? ` · dari ${readableAssetName(input.source)}` : ""}
            </Select.Option>)}
          </Select>
        </label>
        <Button size="small" danger onClick={() => {
          setDraft(previous => previous.filter((_,i) => i !== index)); setReplace(false);
        }}>Hapus splitter {splitter.number}</Button>
      </div>
      <label className="form-label d-block mt-2">Catatan input atau asal tap
        <Input size="small" maxLength={500} value={splitter.inputRemark}
          onChange={event => edit(index,{ ...splitter,inputRemark:event.target.value })} />
      </label>
      <ul className="list-unstyled mb-0">
        {Array.from({ length:splitter.ratio },(_,portIndex) => {
          const port = portIndex+1;
          const row = splitter.ports.find(item => item.port === port);
          const write = (value?: Port) => edit(index,{
            ...splitter,ports:[...splitter.ports.filter(item => item.port !== port),...(value ? [value] : [])].sort((a,b) => a.port-b.port),
          });
          return <li className="border-top py-2" key={port}>
            <div className="d-flex justify-content-between align-items-center gap-2">
              <span><strong>Port {port}</strong>{" · "}{row ? `${row.usage} + ${row.connectivity}` : "Kosong · Idle + Disconnected"}</span>
              <Button size="small" aria-label={`${row ? "Kosongkan" : "Isi"} port ${port} splitter ${splitter.number}`}
                onClick={() => write(row ? undefined : {port,dropAssetId:"",dropReference:"",customerId:"",usage:"Idle",connectivity:"Disconnected",remark:""})}>
                {row ? "Kosongkan" : "Isi port"}
              </Button>
            </div>
            {row && <div className="d-flex flex-wrap gap-2 mt-2">
              {data.drops.length > 0 && <label className="form-label mb-0">Aset drop
                <Select size="small" className="w-100" value={row.dropAssetId} onChange={selection => {
                  const asset = data.drops.find(drop => drop.id === selection);
                  write({ ...row,dropAssetId:asset?.id ?? "",dropReference:asset?.name ?? "" });
                }}>
                  <Select.Option value="">Isi nama atau ID drop</Select.Option>
                  {row.dropAssetId && !data.drops.some(drop => drop.id === row.dropAssetId) &&
                    <Select.Option value={row.dropAssetId}>{row.dropReference}</Select.Option>}
                  {data.drops.map(drop => <Select.Option key={drop.id} value={drop.id}>{readableAssetName(drop.name)}</Select.Option>)}
                </Select>
              </label>}
              {!row.dropAssetId && <label className="form-label mb-0">Nama atau ID drop
                <Input size="small" maxLength={120} value={row.dropReference}
                  onChange={event => write({ ...row,dropReference:event.target.value })} />
              </label>}
              <label className="form-label mb-0">Customer ID
                <Input size="small" maxLength={120} value={row.customerId}
                  onChange={event => write({ ...row,customerId:event.target.value })} />
              </label>
              <label className="form-label mb-0">Pemakaian
                <Select size="small" className="w-100" value={row.usage}
                  onChange={selection => write({ ...row,usage:selection === "Used" ? "Used" : "Idle" })}>
                  <Select.Option value="Idle">Idle</Select.Option><Select.Option value="Used">Used</Select.Option>
                </Select>
              </label>
              <label className="form-label mb-0">Konektivitas
                <Select size="small" className="w-100" value={row.connectivity}
                  onChange={selection => write({ ...row,connectivity:selection })}>
                  {statuses.map(status => <Select.Option key={status} value={status}>{status}</Select.Option>)}
                </Select>
              </label>
              <label className="form-label mb-0">Remark
                <Input size="small" maxLength={500} value={row.remark}
                  onChange={event => write({ ...row,remark:event.target.value })} />
              </label>
            </div>}
          </li>;
        })}
      </ul>
    </AntDisclosure>)}
    <Button size="small" disabled={draft.length >= 288}
      onClick={() => {
        setDraft(previous => [...previous,{
          number:Math.max(0,...data.takenNumbers,...previous.map(entry => entry.number))+1,ratio:8,inputCore:0,inputRemark:"",ports:[],
        }]); setReplace(false);
      }}>Tambah splitter ODP</Button>
    {replacements.length > 0 && <label className="form-check-label d-block my-2">
      <Checkbox className="me-2" checked={replace} onChange={event => setReplace(event.target.checked)} />
      Konfirmasi penggantian {replacements.join(", ")}.
    </label>}
    {invalid && <p className="small text-danger mt-2 mb-0">Periksa nomor splitter dan core input. Untuk port Used atau Connected, lengkapi drop dan Customer ID.</p>}
    {error && <p className="small text-danger" role="alert">{error}</p>}
    <Button className="d-block mt-2" type="primary" disabled={!dirty || invalid || (replacements.length > 0 && !replace)}
      onClick={() => save(draft,replace)}>{saving ? "Menyimpan…" : "Simpan splitter ODP"}</Button>
  </fieldset></ConfigProvider>;
}

export function OdpSplitterEditor({ cableId, odpId, odpName, onDirty }: {
  cableId: string; odpId: string; odpName: string; onDirty: (dirty: boolean) => void;
}) {
  const client = useQueryClient();
  const key = ["odp-splitters",cableId,odpId];
  const path = `/assets/${encodeURIComponent(cableId)}/cores/odp-splitters/${encodeURIComponent(odpId)}`;
  const query = useQuery({ queryKey:key, queryFn:({ signal }) => api<Data>(path,{ signal }),refetchOnWindowFocus:false });
  const mutation = useMutation({
    mutationFn: ({ splitters,replace }: { splitters: Splitter[]; replace: boolean }) =>
      api<Data>(path,{ method:"PUT",data:{revision:query.data?.revision,splitters,replace} }),
    onSuccess: value => {
      client.setQueryData(key,value);
      void client.invalidateQueries({queryKey:["odc-splitters"]});
    },
  });
  const data = query.data;
  return <section className="map-core-review" aria-label="Splitter ODP">
    <h5 className="h6">Splitter ODP · {odpName}</h5>
    {query.isPending && <p role="status">Memuat splitter dan kabel drop…</p>}
    {query.isError && <p role="alert">{query.error.message}{" "}
      <Button type="link" size="small" onClick={() => void query.refetch()}>Coba lagi</Button>
    </p>}
    {mutation.isSuccess && <p className="small text-success" role="status">Konfigurasi splitter ODP tersimpan.</p>}
    {data && <>
      <p className="small">Kabel input {readableAssetName(data.inputCable)} → port ODP → kabel drop → pelanggan.</p>
      <OdpForm key={data.revision} data={data} saving={mutation.isPending} error={mutation.error?.message}
        save={(splitters,replace) => mutation.mutate({splitters,replace})} onDirty={onDirty} />
    </>}
  </section>;
}
