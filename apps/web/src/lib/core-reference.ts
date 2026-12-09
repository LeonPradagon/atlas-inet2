// Urutan warna pada legend Mancore FTTH dan Wholesale.
export const defaultTubeColors = ["Biru", "Oranye", "Hijau", "Cokelat", "Abu-abu", "Putih", "Merah", "Hitam", "Kuning", "Ungu", "Merah muda", "Toska"];
export type TubeConfig = { coresPerTube: number; colors: string[]; confirmed: boolean };
export const defaultTubeConfig: TubeConfig = { coresPerTube: 12, colors: defaultTubeColors, confirmed: true };
export function coreReference(number: number, config = defaultTubeConfig) {
  const index = Math.floor((number - 1) / config.coresPerTube);
  const group = Math.floor(index / config.colors.length) + 1;
  const tubeName = `${config.colors[index % config.colors.length]}${group > 1 ? ` (Kelompok ${group})` : ""}`;
  return { tube: index + 1, tubeName, localNumber: (number - 1) % config.coresPerTube + 1,
    label: `Tube ${tubeName}, Core ${(number - 1) % config.coresPerTube + 1}` };
}

export function readableAssetName(name: string | null | undefined) {
  if (!name) return "Aset belum tercatat";
  const parts = name.split(" · ").map(part => part.trim()).filter(Boolean);
  if (parts[0]?.startsWith("Aset") && parts[1]?.toLowerCase() === "kabel") {
    const networkType = parts[0].replace(/^Aset\s+/i, "").toLowerCase();
    return [`Kabel ${networkType}`, ...parts.slice(2)].join(" ");
  }
  if (parts[0]?.startsWith("Aset")) return parts.slice(1).join(" ");
  const cableTypeLabels: Record<string, string> = {
    CABLE_BACKBONE: "Kabel backbone",
    CABLE_FEEDER: "Kabel feeder",
    CABLE_DISTRIBUSI: "Kabel distribusi",
  };
  if (cableTypeLabels[parts[0]]) parts[0] = cableTypeLabels[parts[0]];
  return parts.join(" ");
}

export function readableCoreReference(reference: string | null | undefined) {
  return reference?.split(" · ").map(part => part.trim()).filter(Boolean).join(", ") ?? "Core belum tercatat";
}
const swatches: Record<string, string> = {
  biru: "#2373ce", oranye: "#d76c0b", hijau: "#21834b", cokelat: "#855631",
  "abu-abu": "#858585", putih: "#fff", merah: "#cf333b", hitam: "#171717",
  kuning: "#e4b825", ungu: "#8957bf", "merah muda": "#e592b5", toska: "#209b9b",
};
export function tubeSwatch(name: string) {
  return swatches[name.trim().toLowerCase()] ?? "var(--bs-secondary-color)";
}
