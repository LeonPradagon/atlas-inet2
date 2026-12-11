import { Alert, Button, Empty, Input, Modal, Spin } from "antd";
import { AntDisclosure } from "../../components/AntDisclosure";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";

export type CircuitTrack = { assetId: string; coreNumber: number; startSide: "A" | "B"; segment: string; segments: string[] };
type Circuit = { id: string; operators: string[]; services: string[]; nodesA: string[]; nodesB: string[];
  statuses: string[]; remarks: string[]; segments: string[]; tracks: CircuitTrack[] };

export function WholesaleCircuitList({ onClose, onTrace }: {
  onClose: () => void; onTrace: (id: string, track: CircuitTrack) => void;
}) {
  const [search, setSearch] = useState("");
  const query = useQuery({ queryKey: ["wholesale-circuits"], queryFn: () => api<Circuit[]>("/wholesale/circuits"), staleTime: 0 });
  const circuits = query.data?.filter(item => [item.id, ...item.operators, ...item.nodesA, ...item.nodesB, ...item.segments]
    .some(value => value.toLowerCase().includes(search.trim().toLowerCase())));
  return <Modal open centered width={760} zIndex={1100}
    className="core-segment-map-dialog"
    title="Daftar Sirkuit Wholesale" onCancel={onClose}
    footer={<Button onClick={onClose}>Tutup</Button>}>
    <div className="d-grid gap-3">
      <div>
        <label className="form-label" htmlFor="wholesale-circuit-search">Cari sirkuit</label>
        <Input id="wholesale-circuit-search" allowClear value={search}
          prefix={<i className="bi bi-search" aria-hidden="true" />}
          onChange={event => setSearch(event.target.value)}
          placeholder="ID sirkuit, operator, node, atau segmen" />
      </div>
      {query.isPending && <div role="status" className="text-center py-3"><Spin size="small" /> Memuat sirkuit…</div>}
      {query.isError && <Alert type="error" showIcon message={query.error.message}
        action={<Button type="link" onClick={() => void query.refetch()}>Coba lagi</Button>} />}
      {query.isSuccess && circuits?.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={search.trim() ? "Tidak ada sirkuit yang cocok." : "Belum ada sirkuit wholesale tercatat."} />}
      {Boolean(circuits?.length) && (
        <div className="wholesale-circuit-results" role="region" aria-label="Hasil pencarian sirkuit" tabIndex={0}>
        {circuits?.map(item => <AntDisclosure key={item.id} className="border rounded" title={<span className="text-break">
          <strong>{item.id}</strong>
          <small className="d-block text-body-secondary">
            {[...item.operators, ...item.services, `${item.tracks.length} jalur core`].join(" · ")}
          </small>
        </span>}>
        {(item.nodesA.length > 0 || item.nodesB.length > 0) && <p className="mb-1">{item.nodesA.join(", ") || "—"} → {item.nodesB.join(", ") || "—"}</p>}
        {item.statuses.length > 0 && <p className="small mb-1">Status Mancore {item.statuses.join(", ")}</p>}
        {item.remarks.map(remark => <p className="small mb-1" key={remark}>{remark}</p>)}
        <ul className="list-unstyled mb-0">{item.tracks.map(track => <li key={`${track.assetId}:${track.coreNumber}`}>
          <Button className="px-0" type="link" size="small" onClick={() => onTrace(item.id,track)}>
            Telusuri Core {track.coreNumber} · {track.segment}
          </Button>
          {track.segments.length > 1 && <small className="d-block text-body-secondary">{track.segments.join(" · ")}</small>}
        </li>)}</ul>
        </AntDisclosure>)}
        </div>
      )}
    </div>
  </Modal>;
}
