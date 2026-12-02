import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, networkQueryKeys } from "../../lib/api";
import { confirmAction } from "../../lib/dialogs";
import { coreReference, readableAssetName, readableCoreReference, tubeSwatch } from "../../lib/core-reference";
import { CoreConnectionEditor } from "./CoreConnectionEditor";
import { CableEndpointSettings } from "./CableEndpointSettings";
import { CoreSegmentMap } from "./CoreSegmentMap";
import type { CableInventory, CoreConnection, InventoryCore } from "./cableInventoryTypes";

const statuses = { Available: "Tersedia", Booked: "Dibooking", Used: "Terpakai" };
const badgeClass = { Available: "text-bg-success", Booked: "text-bg-warning", Used: "text-bg-primary" };

function ConnectionSummary({ connection }: { connection: CoreConnection }) {
  const isMidspan = connection.side === "R";
  const routeMeasure = Number(connection.routeMeasureM);
  const peerCore = connection.peerReference
    ? readableCoreReference(connection.peerReference)
    : connection.peerCoreNumber != null ? `Core ${connection.peerCoreNumber}` : null;

  return (
    <div className="cable-connection-summary">
      <div className="cable-connection-node">
        <div>
          <span className="cable-connection-location-label">{isMidspan ? "Titik sambung" : `Ujung ${connection.side}`}</span>
          <strong className="cable-connection-asset">{readableAssetName(connection.nodeAssetName)}</strong>
          {isMidspan && <span className="cable-connection-position">{Number.isFinite(routeMeasure) ? `${routeMeasure.toFixed(1)} m dari ujung A` : "Posisi belum tercatat"}</span>}
        </div>
      </div>
      {connection.peerSegmentName ? (
        <div className="cable-connection-node cable-connection-node-peer">
          <div>
            <span className="cable-connection-location-label">Kabel tujuan</span>
            <strong className="cable-connection-asset">{readableAssetName(connection.peerSegmentName)}</strong>
            {peerCore && <span className="cable-connection-core-badge">{peerCore}</span>}
          </div>
        </div>
      ) : connection.connectionType === "device_port" ? (
        <div className="cable-connection-node cable-connection-node-ending">
          <div><span className="cable-connection-location-label">Perangkat tujuan</span><strong className="cable-connection-ending">Port {connection.portReference || "belum tercatat"}</strong></div>
        </div>
      ) : (
        <div className="cable-connection-node cable-connection-node-ending">
          <div><span className="cable-connection-location-label">Kondisi sambungan</span><strong className="cable-connection-ending">Berakhir di aset ini</strong></div>
        </div>
      )}
    </div>
  );
}

export function CableInventoryPanel({ assetId, tab, onChangeTab, admin, initialCore }: {
  assetId: string; tab: "tube" | "details"; onChangeTab: (tab: "tube" | "details") => void; admin: boolean;
  initialCore?: number;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["cable-inventory", assetId], queryFn: () => api<CableInventory>(`/assets/${assetId}/cores/inventory`) });
  const [edit, setEdit] = useState<{ data: CableInventory; core: InventoryCore }>();
  const [mapCore, setMapCore] = useState<number>();
  const [status, setStatus] = useState("all");
  const [tube, setTube] = useState(1);
  const [source, setSource] = useState("Survei lapangan");
  const [note, setNote] = useState("");
  const endpointHeading = useRef<HTMLDivElement>(null);
  const editorHeading = useRef<HTMLDivElement>(null);
  const openedInitialCore = useRef(false);
  useEffect(() => {
    const data = query.data;
    if (!admin || tab !== "tube" || !data || !initialCore || openedInitialCore.current) return;
    const core = data.cores.find((item) => item.coreNumber === initialCore);
    if (!core) return;
    openedInitialCore.current = true;
    setTube(core.tube);
    setEdit({ data, core });
  }, [admin, initialCore, query.data, tab]);
  useEffect(() => {
    if (edit) editorHeading.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [edit]);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["cable-inventory"] }),
      ...networkQueryKeys.map(key => client.invalidateQueries({ queryKey: [key] })),
      client.invalidateQueries({ queryKey: ["core-endpoints"] }),
    ]);
  };
  const mark = useMutation({
    meta: { successNotice: "Pemeriksaan core tersimpan.", errorNotice: "Pemeriksaan gagal disimpan." },
    mutationFn: (numbers: number[]) => api(`/assets/${assetId}/cores/inspections`, {
      method: "POST", data: { coreNumbers: numbers, expectedRevision: query.data?.revision },
    }), onSuccess: refresh,
  });
  const verify = useMutation({
    meta: { successNotice: "Kabel berhasil diverifikasi.", errorNotice: "Verifikasi gagal." },
    mutationFn: () => api(`/assets/${assetId}/cores/verify`, {
      method: "POST", data: { source, note, expectedRevision: query.data?.revision },
    }), onSuccess: refresh,
  });
  if (query.isPending) return <p className="small" role="status">Memuat tube dan core…</p>;
  if (query.isError) return <div role="alert"><p>Data tube dan core gagal dimuat.</p><button className="btn btn-outline-primary" type="button" onClick={() => void query.refetch()}>Muat ulang</button></div>;
  const data = query.data;
  const groups = [...new Set(data.cores.map(core => core.tube))];
  const activeTube = groups.includes(tube) ? tube : groups[0];
  const visible = data.cores.filter(core => core.tube === activeTube && (status === "all" || core.status === status));
  const checked = data.cores.filter(core => core.checkedAt).length;
  const verification = data.attributes.__coreUsageVerification as { verified?: boolean; reviewRequired?: boolean; verifiedAt?: string; source?: string } | undefined;
  const goEndpoints = () => { setEdit(undefined); onChangeTab("details"); requestAnimationFrame(() => endpointHeading.current?.scrollIntoView({ block: "start", behavior: "smooth" })); };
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
          <button className="btn btn-sm btn-outline-primary" type="button" disabled={mark.isPending || !visible.length || Boolean(edit)}
            onClick={async () => { if (await confirmAction(`Konfirmasi ${visible.length} core yang ditampilkan sudah diperiksa sesuai catatan lapangan?`)) mark.mutate(visible.map(core => core.coreNumber)); }}>
            Tandai core yang ditampilkan sudah diperiksa
          </button>
          <span className="cable-inventory-inspection small text-body-secondary">{checked} dari {data.cores.length} core sudah diperiksa</span>
        </div>
        <div className="table-responsive">
          <table className="table table-hover align-middle cable-core-table">
            <colgroup>
              <col className="cable-core-col-name" />
              <col className="cable-core-col-status" />
              <col className="cable-core-col-connection" />
              <col className="cable-core-col-inspection" />
              <col className="cable-core-col-actions" />
            </colgroup>
            <thead><tr><th>Core</th><th>Pemakaian</th><th>Hubungan core</th><th>Pemeriksaan</th><th>Aksi</th></tr></thead>
            <tbody>{visible.map(core => <tr key={core.id}>
              <th scope="row"><span className="tube-color-swatch" style={{ backgroundColor: tubeSwatch(core.tubeColor) }} />{coreReference(core.coreNumber, data.config).label}</th>
              <td><span className={`badge ${badgeClass[core.status]}`}>{statuses[core.status]}</span></td>
              <td>{core.connections.length
                ? <div className="cable-connection-list">{core.connections.map(entry => <ConnectionSummary key={entry.id} connection={entry} />)}</div>
                : <span className="text-body-secondary">Belum tercatat</span>}</td>
              <td className="small">{core.checkedAt ? "Sudah diperiksa" : "Belum diperiksa"}</td>
              <td><div className="cable-core-actions">
                <button className="btn btn-sm btn-outline-primary" type="button" onClick={() => setEdit({ data, core })}>Edit sambungan</button>
                <button className="btn btn-sm btn-outline-primary" type="button" onClick={() => setMapCore(core.coreNumber)}>Lihat di peta</button>
                {!core.checkedAt && <button className="btn btn-sm btn-outline-secondary" type="button" disabled={mark.isPending || Boolean(edit)}
                  onClick={() => mark.mutate([core.coreNumber])}>Sudah diperiksa</button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
        {!visible.length && <p className="small" role="status">Tidak ada core sesuai pilihan.</p>}
        {edit && <div ref={editorHeading}><CoreConnectionEditor key={`${edit.core.id}-${edit.data.revision}`} inventory={edit.data} core={edit.core} admin={admin}
          onCancel={() => setEdit(undefined)} onSetEndpoints={goEndpoints} onSaved={async () => { await refresh(); setEdit(undefined); }} /></div>}
      </div>
      <div hidden={tab !== "details"} role="tabpanel" id="map-cable-panel-details" aria-labelledby="map-cable-tab-details">
        <p className="small text-body-secondary">Susunan mengikuti template global{data.config.confirmed ? "" : " (template awal)"}. Kabel ini dapat memiliki pengaturan khusus.</p>
        <div ref={endpointHeading} className="cable-endpoint-settings">
          {admin ? <CableEndpointSettings data={data} onSaved={async () => { await refresh(); }} /> :
            <section className="cable-inventory-section"><h4 className="h6">Aset ujung kabel</h4>
              {(["A", "B"] as const).map(side => <p className="small" key={side}>Ujung {side}: {readableAssetName(data.endpoints.find(entry => entry.side === side)?.name)}</p>)}
              <small>Hubungi admin untuk mengatur aset ujung kabel.</small></section>}
        </div>
        <section className="cable-inventory-section">
          <h4 className="h6">Pemeriksaan kabel</h4>
          <p className="small">{verification?.reviewRequired ? "Perlu diperiksa ulang" : verification?.verified ? "Terverifikasi" : "Belum diverifikasi"}. Diperiksa {checked} dari {data.cores.length} core.</p>
          {verification?.verifiedAt && <p className="small text-body-secondary">Pemeriksaan sebelumnya pada {new Date(verification.verifiedAt).toLocaleString("id-ID")} (Sumber: {verification.source})</p>}
          <div className="cable-inventory-columns">
            <label className="form-label">Sumber pemeriksaan
              <select className="form-select form-select-sm" value={source} onChange={event => setSource(event.target.value)}>
                <option>Survei lapangan</option><option>Data operasional</option><option>Dokumen inventaris</option>
              </select>
            </label>
            <label className="form-label">Catatan pemeriksaan
              <input className="form-control form-control-sm" maxLength={500} value={note} onChange={event => setNote(event.target.value)} />
            </label>
          </div>
          <button className="btn btn-outline-primary mt-2" type="button" disabled={!data.cores.length || checked !== data.totalCores || verify.isPending || Boolean(edit)}
            onClick={() => verify.mutate()}>Verifikasi kabel</button>
          {checked !== data.totalCores && <small className="d-block mt-1">Periksa dan tandai setiap core di tab Tube & Core sebelum memverifikasi kabel.</small>}
        </section>
      </div>
      {(mark.isError || verify.isError) && <p className="small text-danger" role="alert">{mark.error?.message ?? verify.error?.message}</p>}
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
      {mapCore !== undefined && <CoreSegmentMap assetId={assetId} initialCore={mapCore} admin={admin} onClose={() => setMapCore(undefined)} />}
    </>
  );
}
