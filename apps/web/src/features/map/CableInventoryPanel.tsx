import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, networkQueryKeys } from "../../lib/api";
import { readableAssetName } from "../../lib/core-reference";
import { CableEndpointSettings } from "./CableEndpointSettings";
import { CoreSegmentMap } from "./CoreSegmentMap";
import type { CableInventory } from "./cableInventoryTypes";
import { MancoreContent } from "./MancoreDialog";

export function CableInventoryPanel({ assetId, tab, admin, initialCore }: {
  assetId: string; tab: "tube" | "details"; admin: boolean;
  initialCore?: number;
}) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["cable-inventory", assetId], queryFn: () => api<CableInventory>(`/assets/${assetId}/cores/inventory`) });
  const [mapCore, setMapCore] = useState<{ number: number; edit: boolean }>();
  const endpointHeading = useRef<HTMLDivElement>(null);
  const openedInitialCore = useRef(false);
  useEffect(() => {
    const data = query.data;
    if (!admin || tab !== "tube" || !data || !initialCore || openedInitialCore.current) return;
    const core = data.cores.find((item) => item.coreNumber === initialCore);
    if (!core) return;
    openedInitialCore.current = true;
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
  return (
    <>
      <div hidden={tab !== "tube"} role="tabpanel" id="map-cable-panel-tube" aria-labelledby="map-cable-tab-tube">
        {tab === "tube" && <MancoreContent id={assetId} attributes={data.attributes} inventory={data} admin={admin}
          onOpenCore={(number, edit) => setMapCore({ number, edit })} />}
      </div>
      <div hidden={tab !== "details"} role="tabpanel" id="map-cable-panel-details" aria-labelledby="map-cable-tab-details">
        <p className="small text-body-secondary">Susunan standar mengikuti legend Mancore. Pengaturan khusus kabel ditampilkan bila tersedia.</p>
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
          onClick={() => {
            void query.refetch();
            void client.invalidateQueries({ queryKey: ["mancore-usage", assetId] });
          }}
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
