import { MancoreFiber } from "./MancoreFiber";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ModalDialog } from "../../components/ModalDialog";
import { api, type NetworkAsset } from "../../lib/api";
import type { CableInventory } from "./cableInventoryTypes";
import { inventoryCore } from "./mancore-core";
import { CoreSegmentMap } from "./CoreSegmentMap";
import { MancoreSplitterEvidence, type SplitterEvidence, type MapAppearance } from "./MancoreSplitterEvidence";

export type MancoreFilter = "all" | "idle";
type MancoreTable = {
  kind: "ftth" | "wholesale" | "closure" | "inventory";
  headers: string[];
  rows: string[][];
  statusColumn: number;
  total: number;
  idle: number;
};
type UsageStatus = "Used" | "Idle";
type ClosureRecord = {
  id: string; action: keyof typeof closureRecordLabels;
  cable: string; core: number; side: string; direction: string | null;
  peerCable: string | null; peerCore: number | null;
};
const closureRecordLabels = {
  splice: "Splice", "pass-through": "Pass-through", cut: "Idle · Disconnected",
  divert: "Cut + alihkan", repair: "Perbaikan FO Cut",
  tap: "Tap FTTH", "tap-cut": "Tap FTTH + cut hilir", jumper: "Jumper FO Cut Wholesale",
};
export type TapEvidence =
  | { state: "ambiguous" | "incomplete"; candidates: string[] }
  | { state: "matched"; parent: string; parentTube: number; parentCore: number; splitter: string; port: number;
      geometry?: GeoJSON.LineString; appearance?: MapAppearance; tap?: [number, number]; positionAmbiguous: boolean;
      odp?: string; odpCoordinates?: [number, number]; odpAppearance?: MapAppearance; odpAmbiguous: boolean;
      odc?: { code: string; coordinates: [number, number]; appearance: MapAppearance } };

export type MancoreUsage = {
  span?: string | null;
  locationHint?: string;
  tapEvidence?: TapEvidence;
  splitterEvidence?: SplitterEvidence;
  section?: string;
  startMeters?: number;
  endMeters?: number;
  disconnected?: boolean;
  canEdit?: boolean;
  remarks?: string[];
  index: number;
  tube: string;
  core: string;
  reviewRequired: boolean;
  initialStatus: UsageStatus;
  kmzStatus: UsageStatus;
  atlasStatus: UsageStatus | null;
};

const connectivityLabels: Record<string, string> = {
  connected: "Terhubung",
  spliced: "Disambung",
  "pass-through": "Lewat tanpa dipotong",
  terminated: "Terminasi",
  disconnected: "Tidak terhubung",
};



type OpenCore = (number: number, edit: boolean) => void;

function MancoreRows({ table, filter, usage, saving, onSave, tubeFilter, inventory, admin, onOpenCore, matches }: {
  table: MancoreTable;
  filter: MancoreFilter;
  usage: MancoreUsage[];
  saving: boolean;
  onSave: (entry: MancoreUsage, status: UsageStatus) => void;
  tubeFilter: string;
  inventory?: CableInventory;
  admin?: boolean;
  onOpenCore?: OpenCore;
  matches?: Record<number,{ state: string; span?: string }>;
}) {
  const [pendingUsage, setPendingUsage] = useState<{ row: string | number; from: UsageStatus; to: UsageStatus }>();
  const headers = table.headers.map(header => header.trim().toLowerCase());
  const index = (header: string) => headers.indexOf(header);
  const shown = (value?: string) => {
    const trimmed = value?.trim();
    return trimmed && trimmed !== "-" ? trimmed : undefined;
  };
  const rows = table.rows.flatMap((cells, rowIndex) => {
    const parts = usage.filter(entry => entry.index === rowIndex);
    return (parts.length ? parts : [undefined]).map(tracked => ({ cells,rowIndex,tracked }));
  }).filter(({ cells, tracked }) =>
    (!tubeFilter || cells[index("tube")] === tubeFilter) &&
    (filter === "all" || (table.kind === "closure" || table.kind === "inventory" ? cells[table.statusColumn]?.toLowerCase() === "idle"
      : tracked?.atlasStatus === "Idle")));
  if (!rows.length) return <p className="small text-body-secondary">Tidak ada core yang sesuai filter.</p>;
  const closure = table.kind === "closure";
  const wholesale = table.kind === "wholesale";
  const ftth = table.kind === "ftth";
  const odpFields = ["odp 1", "odp 2", "odp 3", "odp 4"];
  const ftthPathFields = ["olt", "port", "otb type", "otb port", "odc", "odc id", "tube", "core", ...odpFields];
  const closureSideFields = ["incoming segment", "incoming cable", "outgoing segment", "outgoing cable", "capacity cable", "tube", "core"];
  const wholesaleSideFields = ["node a", "node b", "otb a port", "otb b port", "tube", "core"];
  const hasBothOtbTypes = headers.includes("otb a type") && headers.includes("otb b type");
  if (hasBothOtbTypes) wholesaleSideFields.push("otb a type", "otb b type");
  return (
    <div className="mancore-rows">
      <div className="mancore-row mancore-row-heading" aria-hidden="true">
        <span>{closure ? "Core masuk → keluar" : "Tube & Core"}</span>
        <span>Pemakaian</span>
        <span>{closure ? "Segmen masuk → keluar" : wholesale ? "Circuit & operator" : ftth ? "Tujuan ODC / ODP" : "Ruas"}</span>
        <span>{table.kind === "inventory" ? "Konektivitas ATLAS" : "Konektivitas Mancore"}</span>
        <span />
      </div>
      {rows.map(({ cells, rowIndex, tracked }) => {
        const matched = matches?.[rowIndex];
        const rowKey = tracked?.section ?? rowIndex;
        const get = (header: string) => shown(cells[index(header)]);
        const tube = get("tube");
        const core = get("core");
        const physical = table.kind === "inventory" ? inventory?.cores[rowIndex] : inventoryCore(inventory?.cores ?? [],tube,core);
        const outgoing = (header: string) => {
          const last = headers.lastIndexOf(header);
          return closure && last !== index(header) ? shown(cells[last]) : undefined;
        };
        const outgoingTube = outgoing("tube");
        const outgoingCore = outgoing("core");
        const status = closure || table.kind === "inventory" ? cells[table.statusColumn] : tracked?.atlasStatus;
        const idle = status?.toLowerCase() === "idle";
        const connectivity = tracked?.disconnected ? "Disconnected" : get("connectivity");
        const circuitId = get("circuit id");
        const odps = odpFields.flatMap(field => {
          const value = get(field);
          return value ? [{ field, value }] : [];
        });
        const primary = closure ? get("incoming segment") ?? get("incoming cable")
          : wholesale ? get("circuit id") : get("odc") ?? get("odc id");
        const secondary = closure ? get("outgoing segment") ?? get("outgoing cable")
          : wholesale ? get("customer / operator") : odps.map(({ value }) => value).join(", ");
        return (
          <details key={rowKey} className="mancore-record" onToggle={event => {
            if (!event.currentTarget.open) setPendingUsage(current => current?.row === rowKey ? undefined : current);
          }}>
            <summary className="mancore-row">
              <span>
                {tube || core ? <strong className="mancore-fiber-pair">
                  <MancoreFiber label="Tube" value={tube} /><MancoreFiber label="Core" value={core} />
                </strong> : <strong>Baris {rowIndex + 1}</strong>}
                {(outgoingTube || outgoingCore) && <small className="mancore-fiber-pair">
                  <span aria-hidden="true">→</span>
                  <MancoreFiber label="Tube" value={outgoingTube} /><MancoreFiber label="Core" value={outgoingCore} />
                </small>}
              </span>
              <span>
                <span className="visually-hidden">Pemakaian: </span>
                {status && <span className={`badge ${idle ? "text-bg-success" : status === "Booked" ? "text-bg-warning" : "text-bg-primary"}`}>
                  {idle ? "Idle" : status === "Booked" ? "Dibooking" : status}</span>}
                {matched?.state === "ambiguous" && <small>Beberapa kandidat cocok</small>}
                {tracked?.span && <small>{tracked.span}</small>}
                {closure && matched && matched.state !== "ambiguous" && <small>{
                  matched.state === "matched" ? "Pasangan cocok dari KMZ"
                    : matched.state === "atlas" ? "Sambungan ATLAS dipertahankan" : "Bukti pasangan belum lengkap"
                }</small>}
              </span>
              <span><strong>{primary ?? "—"}</strong>{secondary && <small>{closure ? "→ " : ""}{secondary}</small>}</span>
              <span><span className="visually-hidden">Konektivitas Mancore: </span>{connectivity ? connectivityLabels[connectivity.toLowerCase()] ?? connectivity : "Belum tercatat"}</span>
              <span className="mancore-expand"><span>Detail</span><i className="bi bi-chevron-down" aria-hidden="true" /></span>
            </summary>
            {onOpenCore && !closure && <div className="d-flex flex-wrap justify-content-end align-items-center gap-2 px-3 py-2"
              role="group" aria-label="Aksi peta untuk core ini">
              {physical ? <>
                <button type="button" className="btn btn-sm btn-outline-secondary text-nowrap"
                  onClick={() => onOpenCore(physical.coreNumber,false)}>Lihat di peta</button>
                {(admin || physical.status === "Available") && <button type="button" className="btn btn-sm btn-primary text-nowrap"
                  onClick={() => onOpenCore(physical.coreNumber,true)}>Atur sambungan</button>}
              </> : <small className="text-body-secondary">Core belum bisa dicocokkan dengan inventaris ATLAS.</small>}
            </div>}
            {tracked && (
              <div className="mancore-row-detail">
                {tracked.reviewRequired && matched?.state !== "ambiguous" && !tracked.splitterEvidence && (
                  <p className="mancore-remark small text-body-secondary mb-0">
                    {tracked.locationHint ?? "Batas ruas belum tercatat"}
                  </p>
                )}
                {tracked.splitterEvidence && <div className="mancore-remark"><MancoreSplitterEvidence evidence={tracked.splitterEvidence} showTitle /></div>}
                {Boolean(tracked.remarks?.length) && <div className="mancore-remark">
                  <strong>Remark ATLAS</strong>
                  <ul className="mb-0">{tracked.remarks?.map((remark, index) => <li key={index}>{remark}</li>)}</ul>
                </div>}
                {tracked.atlasStatus && tracked.canEdit && (
                  <div className="mancore-remark">
                    {pendingUsage?.row === rowKey ? <div className="border rounded p-2" role="group" aria-label="Konfirmasi perubahan pemakaian">
                      <p className="mb-1"><strong>Ubah pemakaian</strong> · {pendingUsage.from} → {pendingUsage.to}</p>
                      {circuitId && <p className="mb-1">Circuit ID <strong>{circuitId}</strong></p>}
                      {tracked.span && <p className="mb-1">{tracked.span}</p>}
                      <div className="d-flex flex-wrap gap-2">
                        <button className="btn btn-sm btn-outline-secondary" type="button" onClick={() => setPendingUsage(undefined)}>Batal</button>
                        <button className="btn btn-sm btn-primary" type="button" disabled={saving || tracked.atlasStatus !== pendingUsage.from}
                          onClick={() => {
                            onSave(tracked, pendingUsage.to);
                            setPendingUsage(undefined);
                          }}>Simpan perubahan</button>
                      </div>
                    </div> : <button className="btn btn-sm btn-outline-primary" type="button" disabled={saving}
                      onClick={() => {
                        const from = tracked.atlasStatus;
                        if (from) setPendingUsage({ row: rowKey, from, to: from === "Used" ? "Idle" : "Used" });
                      }}>Ubah pemakaian</button>}
                  </div>
                )}
              </div>
            )}
            {closure && (
              <div className="mancore-detail-sides">
                {[
                  { label: "Masuk", segment: primary, tube, core, capacity: get("capacity cable") },
                  { label: "Keluar", segment: secondary, tube: outgoingTube, core: outgoingCore,
                    capacity: outgoing("capacity cable") },
                ].map(side => (
                  <div key={side.label}>
                    <strong>{side.label}</strong>
                    <dl>
                      <dt>Tube &amp; Core</dt>
                      <dd className="mancore-fiber-pair">
                        {side.tube ? <MancoreFiber label="Tube" value={side.tube} /> : "Tube —"}
                        {side.core ? <MancoreFiber label="Core" value={side.core} /> : "Core —"}
                      </dd>
                      <dt>Segmen</dt>
                      <dd>{side.segment ?? "—"}</dd>
                      <dt>Kapasitas kabel</dt>
                      <dd>{side.capacity ?? "—"}</dd>
                    </dl>
                  </div>
                ))}
              </div>
            )}
            {wholesale && (
              <div className="mancore-detail-sides">
                {(["a", "b"] as const).map(side => (
                  <div key={side}>
                    <strong>Node {side.toUpperCase()}</strong>
                    <dl>
                      <dt>Lokasi</dt>
                      <dd>{get(`node ${side}`) ?? "—"}</dd>
                      <dt>Port OTB</dt>
                      <dd>{get(`otb ${side} port`) ?? "—"}</dd>
                      {hasBothOtbTypes && <>
                        <dt>Tipe OTB</dt>
                        <dd>{get(`otb ${side} type`) ?? "—"}</dd>
                      </>}
                    </dl>
                  </div>
                ))}
              </div>
            )}
            {ftth && (
              <ol className="mancore-ftth-path" aria-label="Jalur FTTH">
                <li>
                  <strong>OLT</strong>
                  <div>{get("olt") ?? "—"} · Port {get("port") ?? "—"}</div>
                </li>
                <li>
                  <strong>OTB</strong>
                  <div>{get("otb type") ?? "—"} · Port {get("otb port") ?? "—"}</div>
                </li>
                <li>
                  <strong>ODC</strong>
                  <div>{[get("odc"), get("odc id")].filter(Boolean).join(" · ") || "—"}</div>
                </li>
                <li>
                  <strong>Tujuan ODP</strong>
                  {odps.length > 0 ? (
                    <ul className="mancore-ftth-destinations">
                      {odps.map(({ field, value }) => <li key={field}>{value}</li>)}
                    </ul>
                  ) : <div>ODP belum tercatat</div>}
                </li>
              </ol>
            )}
            <dl className="mancore-row-detail">
              {table.headers.map((header, column) => {
                const key = headers[column];
                if (table.kind === "inventory" || (closure && closureSideFields.includes(key))) return null;
                if (wholesale && wholesaleSideFields.includes(key)) return null;
                if (ftth && ftthPathFields.includes(key)) return null;
                if (column === table.statusColumn) return null;
                const label = key === "connectivity" ? "Konektivitas Mancore" : header;
                return <div key={column} className={key === "remark" ? "mancore-remark" : undefined}>
                  <dt>{label}</dt><dd>{shown(cells[column]) ?? (key === "connectivity" ? "Belum tercatat" : "—")}</dd>
                </div>;
              })}
            </dl>
          </details>
        );
      })}
    </div>
  );
}

export function MancoreContent({ id, initialFilter = "all", attributes, inventory, admin, onOpenCore }: {
  id: string;
  initialFilter?: MancoreFilter;
  attributes?: Record<string, unknown> | null;
  inventory?: CableInventory;
  admin?: boolean;
  onOpenCore?: OpenCore;
}) {
  const [filter, setFilter] = useState(initialFilter);
  const [tube, setTube] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const imported = attributes?.__mancore as MancoreTable | undefined;
  const table = imported ?? (inventory && {
    kind: "inventory" as const, headers: ["Tube", "Core", "Core Status", "Connectivity"], statusColumn: 2,
    total: inventory.cores.length, idle: inventory.cores.filter(core => core.status === "Available").length,
    rows: inventory.cores.map(core => [`${core.tube} ${core.tubeColor}`, String(core.coreInTube),
      core.status === "Available" ? "Idle" : core.status,
      core.connections.length ? `${new Set(core.connections.map(item => item.nodeAssetId)).size} titik tercatat` : ""]),
  });
  const closureRecords = attributes?.__atlasClosureActions as ClosureRecord[] | undefined;
  const usagePath = `/assets/${encodeURIComponent(id)}/mancore-usage`;
  const usageQuery = useQuery({
    queryKey: ["mancore-usage", id],
    queryFn: ({ signal }) => api<MancoreUsage[]>(usagePath, { signal }),
    enabled: table?.kind === "wholesale" || table?.kind === "ftth",
  });
  const usage = usageQuery.data ?? [];
  const idleCount = table?.kind === "closure" || table?.kind === "inventory" ? table.idle
    : usageQuery.data?.filter(row => row.atlasStatus === "Idle").length;
  const tubeColumn = table?.headers.findIndex(header => header.trim().toLowerCase() === "tube") ?? -1;
  const tubes = [...new Set(table?.rows.map(row => row[tubeColumn]).filter(value => value && value !== "-"))];
  async function saveUsage(entry: MancoreUsage, status: UsageStatus) {
    setSaving(true);
    setSaveError("");
    try {
      await api(`${usagePath}/${entry.index}`, {
        method: "PATCH", data: { status, expectedStatus: entry.atlasStatus, section: entry.section },
      });
    } catch {
      setSaveError("Status Mancore gagal disimpan. Periksa status terbaru lalu coba lagi.");
    } finally {
      await usageQuery.refetch();
      setSaving(false);
    }
  }
  return <>
        {!table && !closureRecords?.length && <p>Mancore tidak tersedia untuk aset ini.</p>}
        {Boolean(closureRecords?.length) && <section aria-label="Catatan closure ATLAS" className="mb-3">
          <h4 className="h6">Catatan closure ATLAS</h4>
          <ul className="small mb-0">
            {closureRecords?.map(record => <li key={record.id}>
              {record.cable} · Core {record.core}
              {record.peerCable && <> → {record.peerCable} · Core {record.peerCore}</>}
              {" · "}{closureRecordLabels[record.action]}
              {record.action === "cut" && (record.direction === "toward_A" || record.direction === "toward_B")
                && ` (sisi ${record.direction === "toward_A" ? "A" : "B"})`}
            </li>)}
          </ul>
        </section>}
        {table && <>
          <p className="small text-body-secondary mb-2">{table.kind === "closure" ? "Data awal dari KMZ" : table.kind === "inventory" ? "Inventaris ATLAS" : "Pemakaian tercatat di ATLAS"}</p>
          <div className="d-flex flex-wrap align-items-end gap-2 mb-3">
          <div className="btn-group btn-group-sm" role="group" aria-label="Filter Mancore">
            <button type="button" className={`btn ${filter === "all" ? "btn-primary" : "btn-outline-primary"}`}
              aria-pressed={filter === "all"} onClick={() => setFilter("all")}>Semua Core ({table.total})</button>
            <button type="button" className={`btn ${filter === "idle" ? "btn-primary" : "btn-outline-primary"}`}
              aria-pressed={filter === "idle"} disabled={idleCount === undefined}
              onClick={() => setFilter("idle")}>Idle Core{idleCount !== undefined && ` (${idleCount})`}</button>
          </div>
          {tubes.length > 0 && <label className="form-label mb-0">Tube
            <select className="form-select form-select-sm" value={tubes.includes(tube) ? tube : ""} onChange={event => setTube(event.target.value)}>
              <option value="">Semua tube</option>
              {tubes.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>}
          </div>
          {saveError && <p role="alert">{saveError}</p>}
          {usageQuery.isError && <p role="alert">Pemakaian ATLAS gagal dimuat.{" "}
            <button type="button" className="btn btn-sm btn-link" onClick={() => void usageQuery.refetch()}>Coba lagi</button>
          </p>}
          <MancoreRows table={table} filter={filter} usage={usage} saving={saving} onSave={saveUsage}
            tubeFilter={tubes.includes(tube) ? tube : ""} inventory={inventory} admin={admin} onOpenCore={onOpenCore}
            matches={attributes?.__mancoreMatches as Record<number,{ state: string; span?: string }> | undefined} />
        </>}
  </>;
}

export function MancoreDialog({ id, assetCode, initialFilter, onClose, cable = false, admin }: {
  id: string; assetCode: string; initialFilter: MancoreFilter; onClose: () => void; cable?: boolean; admin?: boolean;
}) {
  const [mapCore, setMapCore] = useState<{ number: number; edit: boolean }>();
  const query = useQuery({
    queryKey: ["kmz-mancore", id],
    queryFn: async ({ signal }) => {
      const assets = await api<NetworkAsset[]>(`/assets?${new URLSearchParams({ id })}`, { signal });
      return assets.find(asset => asset.id === id)?.attributes ?? null;
    },
  });
  const inventory = useQuery({
    queryKey: ["cable-inventory", id],
    queryFn: ({ signal }) => api<CableInventory>(`/assets/${encodeURIComponent(id)}/cores/inventory`, { signal }),
    enabled: cable,
  });
  if (mapCore) return <CoreSegmentMap assetId={id} initialCore={mapCore.number} startInEditMode={mapCore.edit}
    admin={Boolean(admin)} onClose={() => setMapCore(undefined)} />;
  return <ModalDialog className="core-segment-map-dialog core-trace-dialog" labelledBy="kmz-mancore-title" onClose={onClose}>
      <div className="modal-heading">
        <div><h3 id="kmz-mancore-title">Mancore</h3><strong className="text-break">{assetCode}</strong></div>
        <button className="btn-close" type="button" aria-label="Tutup Mancore" onClick={onClose} />
      </div>
      <div className="core-trace-body pt-3">
        {query.isPending && <p role="status">Memuat Mancore…</p>}
        {query.isError && <p role="alert">Mancore gagal dimuat.{" "}
          <button type="button" className="btn btn-sm btn-link" onClick={() => void query.refetch()}>Coba lagi</button>
        </p>}
        {query.isSuccess && <MancoreContent id={id} attributes={query.data} initialFilter={initialFilter}
          inventory={inventory.data} admin={admin} onOpenCore={inventory.data ? (number,edit) => setMapCore({ number,edit }) : undefined} />}
      </div>
      <div className="modal-actions">
        <button className="btn btn-outline-secondary" type="button" onClick={onClose}>Kembali ke detail aset</button>
      </div>
    </ModalDialog>;
}
