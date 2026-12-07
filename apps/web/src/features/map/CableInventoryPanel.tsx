import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, networkQueryKeys } from "../../lib/api";
import { coreReference, readableAssetName, tubeSwatch } from "../../lib/core-reference";
import { CableEndpointSettings } from "./CableEndpointSettings";
import { CoreSegmentMap } from "./CoreSegmentMap";
import type { CableInventory, CoreConnection } from "./cableInventoryTypes";

const statuses = { Available: "Tersedia", Booked: "Dibooking", Used: "Terpakai" };
const badgeClass = { Available: "text-bg-success", Booked: "text-bg-warning", Used: "text-bg-primary" };

function ConnectionSummary({ connections, lengthMeters }: {
  connections: CoreConnection[];
  lengthMeters: number;
}) {
  if (!connections.length) return <span className="text-body-secondary">Belum tercatat</span>;

  const locations = new Map<string, { name?: string; meters: number }>();
  const peersByDirection = new Map<string, Set<string>>();
  for (const connection of connections) {
    const meters = connection.side === "A" ? 0
      : connection.side === "B" ? lengthMeters : connection.routeMeasureM;
    locations.set(connection.nodeAssetId, {
      name: connection.nodeAssetName,
      meters: meters ?? Number.NaN,
    });
    if (connection.connectionType !== "splice" || !connection.peerSegmentId || !connection.peerCoreNumber) continue;
    const direction = JSON.stringify([connection.nodeAssetId, connection.side, connection.routePhysicalSide]);
    const peers = peersByDirection.get(direction) ?? new Set<string>();
    peers.add(JSON.stringify([connection.peerSegmentId, connection.peerCoreNumber, connection.peerSide,
      connection.peerRouteMeasureM, connection.peerRoutePhysicalSide]));
    peersByDirection.set(direction, peers);
  }

  const branches = [...peersByDirection.values()].reduce((count, peers) => count + (peers.size > 1 ? peers.size : 0), 0);
  const ordered = [...locations.values()].sort((a, b) => a.meters - b.meters);
  const first = ordered[0];
  const last = ordered.at(-1);
  const hasRange = !branches && first?.name && last?.name &&
    ordered.every(point => Number.isFinite(point.meters)) && first.meters < last.meters;

  return <div className="cable-core-connection-summary">
    <strong>{locations.size} titik sambung{branches > 0 && ` · ${branches} cabang`}</strong>
    {hasRange && <small className="d-block text-body-secondary">
      {readableAssetName(first.name)} → {readableAssetName(last.name)}
    </small>}
  </div>;
}

export function CableInventoryPanel({ assetId, tab, admin, initialCore }: {
  assetId: string; tab: "tube" | "details"; admin: boolean;
  initialCore?: number;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["cable-inventory", assetId], queryFn: () => api<CableInventory>(`/assets/${assetId}/cores/inventory`) });
  const [mapCore, setMapCore] = useState<{ number: number; edit: boolean }>();
  const [status, setStatus] = useState("all");
  const [tube, setTube] = useState(1);
  const endpointHeading = useRef<HTMLDivElement>(null);
  const openedInitialCore = useRef(false);
  useEffect(() => {
    const data = query.data;
    if (!admin || tab !== "tube" || !data || !initialCore || openedInitialCore.current) return;
    const core = data.cores.find((item) => item.coreNumber === initialCore);
    if (!core) return;
    openedInitialCore.current = true;
    setTube(core.tube);
    setMapCore({ number: core.coreNumber, edit: true });
  }, [admin, initialCore, query.data, tab]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["cable-inventory"] }),
      ...networkQueryKeys.map(key => client.invalidateQueries({ queryKey: [key] })),
      client.invalidateQueries({ queryKey: ["core-endpoints"] }),
    ]);
  };
  if (query.isPending) return <p className="small" role="status">Memuat tube dan core…</p>;
  if (query.isError) return <div role="alert"><p>Data tube dan core gagal dimuat.</p><button className="btn btn-outline-primary" type="button" onClick={() => void query.refetch()}>Muat ulang</button></div>;
  const data = query.data;
  const groups = [...new Set(data.cores.map(core => core.tube))];
  const activeTube = groups.includes(tube) ? tube : groups[0];
  const visible = data.cores.filter(core => core.tube === activeTube && (status === "all" || core.status === status));
  return (
    <>
      <div hidden={tab !== "tube"} role="tabpanel" id="map-cable-panel-tube" aria-labelledby="map-cable-tab-tube">
        {!data.config.confirmed && <p className="small text-body-secondary">Susunan tube belum dikonfirmasi. Label mengikuti template sementara.</p>}
        <div className="cable-inventory-toolbar">
          <label className="form-label">Tube
            <select className="form-select form-select-sm" value={activeTube ?? ""} onChange={event => setTube(Number(event.target.value))}>
              {groups.map(number => {
                const core = data.cores.find(entry => entry.tube === number)!;
                return <option key={number} value={number}>{coreReference(core.coreNumber, data.config).tubeName}</option>;
              })}
            </select>
          </label>
          <label className="form-label">Pemakaian
            <select className="form-select form-select-sm" value={status} onChange={event => setStatus(event.target.value)}>
              <option value="all">Semua status</option>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="table-responsive">
          <table className="table table-hover align-middle cable-core-table">
            <colgroup>
              <col className="cable-core-col-name" />
              <col className="cable-core-col-status" />
              <col className="cable-core-col-connection" />
              <col className="cable-core-col-actions" />
            </colgroup>
            <thead><tr><th>Core</th><th>Pemakaian</th><th>Hubungan core</th><th>Aksi</th></tr></thead>
            <tbody>{visible.map(core => <tr key={core.id}>
              <th scope="row"><span className="tube-color-swatch" style={{ backgroundColor: tubeSwatch(core.tubeColor) }} />{coreReference(core.coreNumber, data.config).label}</th>
              <td><span className={`badge ${badgeClass[core.status]}`}>{statuses[core.status]}</span></td>
              <td><ConnectionSummary connections={core.connections} lengthMeters={data.lengthMeters} /></td>
              <td><div className="cable-core-actions">
                <button className="btn btn-sm btn-outline-primary" type="button" onClick={() => setMapCore({
                  number: core.coreNumber, edit: admin || core.status === "Available",
                })}>{admin || core.status === "Available" ? "Atur sambungan di peta" : "Lihat di peta"}</button>
                {(admin || core.status === "Available") && (
                  <button className="btn btn-sm btn-outline-secondary" type="button"
                    onClick={() => setMapCore({ number: core.coreNumber, edit: false })}>Lihat di peta</button>
                )}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
        {!visible.length && <p className="small" role="status">Tidak ada core sesuai pilihan.</p>}
      </div>
      <div hidden={tab !== "details"} role="tabpanel" id="map-cable-panel-details" aria-labelledby="map-cable-tab-details">
        <p className="small text-body-secondary">Susunan mengikuti template global{data.config.confirmed ? "" : " (template awal)"}. Kabel ini dapat memiliki pengaturan khusus.</p>
        <div ref={endpointHeading} className="cable-endpoint-settings">
          {admin ? <CableEndpointSettings data={data} onSaved={async () => { await refresh(); }} /> :
            <section className="cable-inventory-section"><h4 className="h6">Aset ujung kabel</h4>
              {(["A", "B"] as const).map(side => <p className="small" key={side}>Ujung {side}: {readableAssetName(data.endpoints.find(entry => entry.side === side)?.name)}</p>)}
              <small>Hubungi admin untuk mengatur aset ujung kabel.</small></section>}
        </div>
      </div>
      <div className="d-flex justify-content-end my-3">
        <button
          aria-label="Muat ulang data core"
          title="Muat ulang data core"
          type="button"
          className="btn btn-sm btn-outline-secondary"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          {query.isFetching ? (
            <span className="spinner-border spinner-border-sm" aria-hidden="true" />
          ) : (
            <i className="bi bi-arrow-clockwise" aria-hidden="true" />
          )}
        </button>
      </div>
      {mapCore && <CoreSegmentMap assetId={assetId} initialCore={mapCore.number} startInEditMode={mapCore.edit}
        admin={admin} onClose={() => setMapCore(undefined)} />}
    </>
  );
}
