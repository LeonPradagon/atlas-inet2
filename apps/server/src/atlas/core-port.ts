import { BadRequestException, ConflictException } from "@nestjs/common";
import { mancoreUsageRows } from "../network/mancore-usage";
import { tubeReference, type TubeConfig } from "./tube-inventory";

export type PortDevice = { kind: "OTB" | "ODC" | "POP"; capacity: number | null };
export type PortAction = {
  kind: "terminate" | "spare" | "wholesale" | "dedicated";
  port: string; outputPort?: string; circuitId?: string;
  capacity?: number; outputCapacity?: number;
};

export function readPortDevice(attributes: Record<string, unknown> | undefined, name: string): PortDevice | null {
  const label = [attributes?.Perangkat, attributes?.assetKind, name].filter(Boolean).join(" ");
  const match = label.match(/(?:^|[^a-z])(OTB|ODC|POP)(?=[^a-z]|$)/iu);
  if (!match) return null;
  const candidates = ["Jumlah Port", "Port Capacity", "Total Port", "Spesifikasi", "Jumlah Core"].map(key => attributes?.[key]);
  const capacity = candidates.map(value => String(value ?? "").match(/^(\d+)\s*(?:core|c|ports?)?$/iu)?.[1])
    .map(Number).find(value => Number.isSafeInteger(value) && value > 0 && value <= 4096) ?? null;
  return { kind: match[1].toUpperCase() as PortDevice["kind"], capacity };
}

export function validatePortAction(value: unknown, device: PortDevice | null, atJunction: boolean): PortAction {
  if (!value || typeof value !== "object" || !device) throw new BadRequestException("Pilih perangkat OTB atau ODC.");
  const { kind, port, outputPort, circuitId, capacity, outputCapacity } = value as Partial<PortAction>;
  const validKind = atJunction
    ? (kind === "wholesale" && device.kind !== "ODC") || (kind === "dedicated" && device.kind === "ODC")
    : (kind === "terminate" && device.kind !== "ODC") || (kind === "spare" && device.kind === "ODC");
  if (!validKind || !kind) throw new BadRequestException("Tindakan port tidak sesuai dengan perangkat atau posisi rute.");
  const normalize = (reference: unknown, statedCapacity: unknown) => {
    const match = typeof reference === "string" && reference.trim().match(/^(?:([a-z0-9][a-z0-9 _-]{0,30})\s*:\s*)?(\d{1,4})$/iu);
    if (!match) throw new BadRequestException("Gunakan nomor port atau format OTB-1:5.");
    const number = Number(match[2]);
    const limit = device.capacity ?? Number(statedCapacity);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new BadRequestException("Isi kapasitas port yang sudah diperiksa.");
    if (number < 1 || number > limit) throw new BadRequestException("Nomor port melebihi kapasitas perangkat.");
    if (device.kind === "POP" && !match[1]) throw new BadRequestException("Sebutkan OTB dan port pada POP, misalnya OTB-1:5.");
    if (device.kind !== "POP" && match[1]) throw new BadRequestException("Gunakan nomor port pada perangkat yang dipilih.");
    const name = match[1]?.trim().toUpperCase().replace(/[ _]+/gu, "-");
    return { ref: name ? `${name}:${number}` : String(number), limit };
  };
  const input = normalize(port, capacity);
  if (kind === "wholesale") {
    const output = normalize(outputPort, outputCapacity);
    const circuit = typeof circuitId === "string" ? circuitId.trim() : "";
    if (input.ref === output.ref || !circuit || circuit === "-" || circuit.length > 100) {
      throw new BadRequestException("Patch Wholesale memerlukan dua port berbeda dan satu Circuit ID.");
    }
    return { kind, port: input.ref, outputPort: output.ref, circuitId: circuit, capacity: input.limit, outputCapacity: output.limit };
  }
  return { kind, port: input.ref, capacity: input.limit,
    ...(kind === "dedicated" && { outputPort: input.ref, outputCapacity: input.limit }) };
}

export function matchesMancoreCore(row: { tube: string; core: string }, config: TubeConfig, coreNumber: number) {
  const ref = tubeReference(coreNumber, config);
  const english = ["BLUE", "ORANGE", "GREEN", "BROWN", "GREY", "WHITE", "RED", "BLACK", "YELLOW", "VIOLET", "PINK", "AQUA"];
  const color = (value: string) => value.replace("GRAY", "GREY");
  const tubeColor = ref.tubeColor.toUpperCase();
  const localColors = ["BIRU", "ORANYE", "HIJAU", "COKELAT", "ABU-ABU", "PUTIH", "MERAH", "HITAM", "KUNING", "UNGU", "MERAH MUDA", "TOSKA"];
  const tube = row.tube.match(/^(?:(\d+)\s+)?(.+?)(?:\s+\((INNER|OUTER)\))?$/u);
  const core = row.core.match(/^(\d+)(?:\s+.*)?$/u);
  return Boolean(tube && core && Number(core[1]) === ref.coreInTube &&
    (color(tube[2]) === tubeColor || color(tube[2]) === english[localColors.indexOf(tubeColor)]) &&
    (tube[1] ? Number(tube[1]) === ref.tube : ref.tubeGroup === (tube[3] === "OUTER" ? 2 : 1)));
}

export function mancorePortRecord(attributes: Record<string, unknown>, config: TubeConfig, coreNumber: number) {
  const table = attributes.__mancore as { headers: string[]; rows: string[][] } | undefined;
  if (!table) return undefined;
  const matches = mancoreUsageRows(attributes, "segment").filter(row => matchesMancoreCore(row, config, coreNumber));
  if (matches.length !== 1) return undefined;
  const row = matches[0];
  const get = (key: string) => {
    const value = table.rows[row.index][table.headers.findIndex(header => header.trim().toLowerCase() === key)]?.trim();
    return value && value !== "-" ? value : undefined;
  };
  const olt = get("olt");
  const ratio = olt?.match(/^1\s*\/\/\s*(\d+)$/u)?.[1];
  const reference = { olt: ratio ? undefined : olt, ratio: ratio ? `1:${ratio}` : undefined,
    pon: get("port"), otbType: get("otb type"), otbPort: get("otb port") };
  const measured = get("attenuation (db)");
  const attenuation = measured && /^\d+(?:[.,]\d+)?$/u.test(measured) ? Number(measured.replace(",", ".")) : undefined;
  return { ...row, circuitId: get("circuit id"), reference, attenuation,
    operator: get("customer / operator"), service: get("service type"), remark: get("remark"),
    nodeA: get("node a"),nodeB: get("node b"),otbA: get("otb a port"),otbB: get("otb b port") };
}

export function measuredSpliceLoss(
  attributes: Record<string, unknown>,
  from: { segment: string; number: number; config: TubeConfig },
  to: { segment: string; number: number; config: TubeConfig },
  circuitId?: string,
) {
  const table = attributes.__mancore as { kind: string; headers: string[]; rows: string[][] } | undefined;
  if (table?.kind !== "closure" || !from.segment || !to.segment) return undefined;
  const headers = table.headers.map(header => header.trim().toLowerCase());
  const found = table.rows.filter(row => {
    const get = (index: number) => row[index]?.trim().toUpperCase() ?? "";
    const circuit = get(headers.indexOf("circuit id"));
    if (circuit && circuit !== "-" && circuit !== circuitId?.toUpperCase()) return false;
    const input = get(headers.indexOf("incoming segment"));
    const output = get(headers.indexOf("outgoing segment"));
    const first = { tube: get(headers.indexOf("tube")), core: get(headers.indexOf("core")) };
    const last = { tube: get(headers.lastIndexOf("tube")), core: get(headers.lastIndexOf("core")) };
    return (input === from.segment && output === to.segment &&
        matchesMancoreCore(first, from.config, from.number) && matchesMancoreCore(last, to.config, to.number)) ||
      (input === to.segment && output === from.segment &&
        matchesMancoreCore(first, to.config, to.number) && matchesMancoreCore(last, from.config, from.number));
  });
  if (found.length !== 1) return undefined;
  const loss = found[0][headers.indexOf("splice loss (db)")]?.trim();
  return loss && /^\d+(?:[.,]\d+)?$/u.test(loss) ? Number(loss.replace(",", ".")) : undefined;
}

export function verifyCircuitId(circuitId: string, recorded: (string | undefined)[]) {
  if (recorded.some(value => value && value.toUpperCase() !== circuitId.toUpperCase())) {
    throw new ConflictException("Circuit ID berbeda dari catatan core. Periksa pasangan port dan core.");
  }
}

type JumperCore = { segment: string; number: number; status: string; circuitId?: string };

export function validateFoCutJumper(first: JumperCore, second: JumperCore) {
  if (!first.segment || first.segment !== second.segment)
    throw new ConflictException("ID Segmen jumper harus sama dan tercatat di kedua aset.");
  if (first.number !== second.number)
    throw new ConflictException("Nomor core jumper harus sama di kedua aset.");
  const leftCircuit = first.circuitId?.toUpperCase();
  const rightCircuit = second.circuitId?.toUpperCase();
  if (leftCircuit !== rightCircuit || (!leftCircuit && (first.status !== "Idle" || second.status !== "Idle")))
    throw new ConflictException("Circuit ID jumper harus sama. Keduanya boleh kosong jika kedua core Idle.");
}
