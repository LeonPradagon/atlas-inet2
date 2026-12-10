import { AtlasTable } from "../../components/AtlasTable";
import { Button } from "antd";
import { MancoreFiberPair } from "./MancoreFiber";

export type SplitterEvidence = {
  odc: string; name: string; splitter: string; ratio?: number;
  directInput?: { state: "ambiguous" | "incomplete" } | {
    state: "matched"; kind: "termination" | "tap" | "feeder" | "splice"; closureName?: string; cable: string; tube: string; core: string; port: number; geometryGap: number; tapCoordinates?: [number, number];
  };
  odcLocation?: { coordinates: [number, number]; appearance: MapAppearance };
  backboneInput?: { state: "ambiguous" | "incomplete" } | {
    state: "matched"; source: string; cable: string; geometry: GeoJSON.LineString; appearance: MapAppearance;
    entry: [number, number]; gap: number; odcGap: number; port: number; tube?: string; core?: string;
  };
  input?: ({ state: "matched" } & SplitterInput) | { state: "ambiguous" | "incomplete"; candidates?: SplitterInput[] };
  outputs: { odp: string; state: "matched" | "ambiguous" | "incomplete"; port?: number;
    cable?: string; tube?: string; core?: string; geometry?: GeoJSON.LineString;
    appearance?: MapAppearance; odpAppearance?: MapAppearance; coordinates?: [number, number];
    tapState?: "matched" | "ambiguous" | "incomplete";
    branch?: { code: string; geometry: GeoJSON.LineString; appearance: MapAppearance; tube?: string; core?: string;
      tap?: [number, number]; positionAmbiguous: boolean; odpAmbiguous: boolean } }[];
};

export type MapAppearance = { name: string; totalCores: number; attributes: Record<string, unknown> };

type SplitterInput = { closure: string; closureName: string; feeder: string; tube: number; core: number;
  port: number; geometryGap: number; backboneEndGap: number;
  feederAppearance?: MapAppearance; closureAppearance?: MapAppearance; odcAppearance?: MapAppearance;
  closureCoordinates: [number,number]; odcCoordinates: [number,number]; feederGeometry: GeoJSON.LineString };

function SplitterInputFlow({ start, cable, port }: { start?: string; cable: string; port: number }) {
  return <ol className="core-map-input-flow" aria-label="Urutan input splitter">
    {start && <li>{start}</li>}
    <li className="core-map-input-cable">{cable}</li>
    <li className="core-map-input-port">Port FDT {port}</li>
  </ol>;
}

export function MancoreSplitterEvidence({ evidence, showTitle = false, selectedOutput, onSelectOutput }: { evidence: SplitterEvidence; showTitle?: boolean;
  selectedOutput?: string; onSelectOutput?: (odp: string) => void }) {
  const input = evidence.input;
  const title = `${evidence.name} · ${evidence.splitter}${evidence.ratio ? ` (1:${evidence.ratio})` : ""}`;
  const backbone = evidence.backboneInput;
  const direct = evidence.directInput;
  return <section className="small">
    {showTitle && <header className="mb-3">
      <strong>{title}</strong>
      <div className="text-body-secondary text-break">{evidence.odc}</div>
    </header>}
    <div className="core-map-splitter">
    <div>
      <h5 className="h6 mb-2">Input</h5>
    {direct?.state === "matched" && input?.state !== "matched" && backbone?.state !== "matched" ? <>
      <SplitterInputFlow start={direct.closureName}
        cable={direct.kind === "feeder" ? "Feeder" : direct.kind === "tap" ? "Backbone induk" : "Backbone"}
        port={direct.port} />
      <div className="text-break">{direct.cable}</div>
      <div className="mb-2"><MancoreFiberPair tube={direct.tube} core={direct.core} /></div>
      {direct.kind === "tap" && <small className="d-block text-body-secondary">Posisi tap diperkirakan dari geometri KMZ.</small>}
      {direct.geometryGap > 0.5 && <small className="text-body-secondary">
        Jarak FDT ke garis kabel {direct.geometryGap.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m.
      </small>}
    </> : backbone?.state === "matched" ? <>
      <SplitterInputFlow cable="Backbone induk" port={backbone.port} />
      <div className="text-break">{backbone.source} → {backbone.cable}</div>
      <div className="mb-2"><MancoreFiberPair tube={backbone.tube} core={backbone.core} /></div>
      <small className="d-block text-body-secondary">Posisi titik temu diperkirakan dari geometri KMZ.</small>
      {backbone.odcGap > 0.5 && <small className="d-block text-body-secondary">
        Jarak titik FDT ke garis backbone {backbone.odcGap.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m.
      </small>}
    </> : backbone?.state === "ambiguous" ? <p>Ada beberapa kandidat backbone induk.</p>
    : input?.state === "matched" ? <>
      <SplitterInputFlow start={input.closureName} cable="Feeder" port={input.port} />
      <div className="text-break">{input.feeder}</div>
      <div className="mb-2"><MancoreFiberPair tube={String(input.tube)} core={String(input.core)} /></div>
      {input.backboneEndGap > 5 && <div className="text-body-secondary">{input.closureName} berjarak {input.backboneEndGap.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m dari ujung backbone terdekat.</div>}
      {input.geometryGap > 5 && <div className="text-body-secondary">Selisih geometri hingga {input.geometryGap.toLocaleString("id-ID", { maximumFractionDigits: 1 })} m.</div>}
    </> : input?.state === "ambiguous" ? <>
      <p className="mb-1">Beberapa jalur input cocok. Pilih pasangan di Atur sambungan.</p>
      <ul className="mb-1 ps-3">{input.candidates?.map(option =>
        <li key={JSON.stringify([option.closure, option.feeder, option.tube, option.core, option.port])}>
          {option.closureName} → {option.feeder} · Tube {option.tube}, Core {option.core} → Port {option.port}
        </li>)}</ul>
    </> : direct?.state === "ambiguous" ? <p className="mb-1">Ada beberapa kandidat input splitter.</p>
    : <p className="mb-1">Bukti pasangan ke input splitter belum lengkap.</p>}
    </div>
    {evidence.outputs.length > 0 && <div className="min-w-0">
      <h5 className="h6 mb-2">Keluaran</h5>
      <div className="table-responsive">
        <AtlasTable className="mancore-output-table" size="small" rowKey="id" scroll={{ x: 480 }}
            rowClassName={(row) => row.id === selectedOutput ? "booking-row-highlight" : ""}
            columns={[
              { key: "0", title: "Port keluar", render: (_, row) => row.cells[0] },
              { key: "1", title: "Tujuan ODP", render: (_, row) => row.cells[1] },
              { key: "2", title: "ID kabel", render: (_, row) => row.cells[2] },
              { key: "3", title: "Core", width: 150, render: (_, row) => row.cells[3] },
            ]}
            dataSource={evidence.outputs.map(output => ({ id: output.odp, cells: [
                <> {output.state === "matched" && output.geometry && onSelectOutput ? (
              <Button className="core-map-out-button text-nowrap" size="small"
                aria-pressed={selectedOutput === output.odp} onClick={() => onSelectOutput(output.odp)}>OUT {output.port}</Button>
            ) : output.port != null ? `OUT ${output.port}` : "—"} </>,
                <> {output.odp}
              {output.state === "matched" && !output.coordinates && <small className="d-block text-body-secondary">
                {output.tapState === "ambiguous" ? "Kandidat branch ambigu"
                  : output.tapState === "incomplete" ? "Pasangan tap belum ditemukan"
                  : output.branch?.odpAmbiguous ? "Kandidat ODP ambigu" : "Lokasi ODP belum pasti"}
              </small>} </>,
                <> {output.cable ?? (output.state === "ambiguous" ? "Kandidat ambigu" : "Pasangan belum diketahui")}
              {output.branch && <small className="d-block text-body-secondary">Via tap → {output.branch.code}
                {!output.branch.tap && (output.branch.positionAmbiguous ? " · Posisi tap ambigu" : " · Posisi tap belum pasti")}
              </small>} </>,
                <> {output.core || output.tube ? <MancoreFiberPair tube={output.tube} core={output.core} /> : "—"}
              {output.branch && <small className="d-block text-body-secondary">Branch <MancoreFiberPair tube={output.branch.tube} core={output.branch.core} /></small>} </>,
              ] }))}
          />
      </div>
    </div>}
    </div>
  </section>;
}
