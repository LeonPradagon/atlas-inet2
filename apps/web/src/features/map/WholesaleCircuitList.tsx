import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ModalDialog } from "../../components/ModalDialog";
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
  return <ModalDialog className="core-segment-map-dialog" labelledBy="wholesale-circuit-title" onClose={onClose}>
    <div className="modal-heading">
      <h3 id="wholesale-circuit-title">Circuit List Wholesale</h3>
      <button type="button" className="btn-close" aria-label="Tutup" onClick={onClose} />
    </div>
    <div className="core-trace-body">
      <label className="form-label d-block">Cari circuit
        <input className="form-control" value={search} onChange={event => setSearch(event.target.value)}
          placeholder="Circuit ID, operator, node, atau segmen" />
      </label>
      {query.isPending && <p role="status">Memuat circuit…</p>}
      {query.isError && <p role="alert">{query.error.message} <button type="button" className="btn btn-link" onClick={() => void query.refetch()}>Coba lagi</button></p>}
      {circuits?.length === 0 && <p>Tidak ada circuit yang cocok.</p>}
      {circuits?.map(item => <details key={item.id} className="border rounded p-2 mb-2">
        <summary>
          <strong>{item.id}</strong> · {item.tracks.length} jalur core tercatat
          {item.operators.length > 0 && ` · ${item.operators.join(", ")}`}
          {item.services.length > 0 && ` · ${item.services.join(", ")}`}
        </summary>
        {(item.nodesA.length > 0 || item.nodesB.length > 0) && <p className="mb-1">{item.nodesA.join(", ") || "—"} → {item.nodesB.join(", ") || "—"}</p>}
        {item.statuses.length > 0 && <p className="small mb-1">Status Mancore {item.statuses.join(", ")}</p>}
        {item.remarks.map(remark => <p className="small mb-1" key={remark}>{remark}</p>)}
        <ul className="list-unstyled mb-0">{item.tracks.map(track => <li key={`${track.assetId}:${track.coreNumber}`}>
          <button type="button" className="btn btn-link btn-sm px-0" onClick={() => onTrace(item.id,track)}>
            Telusuri Core {track.coreNumber} · {track.segment}
          </button>
          {track.segments.length > 1 && <small className="d-block text-body-secondary">{track.segments.join(" · ")}</small>}
        </li>)}</ul>
      </details>)}
    </div>
    <div className="modal-actions"><button className="btn btn-outline-secondary" type="button" onClick={onClose}>Tutup</button></div>
  </ModalDialog>;
}
