import { defaultTubeColors } from "../../lib/core-reference";
import type { InventoryCore } from "./cableInventoryTypes";
import type { MancoreUsage } from "./MancoreDialog";

export type CoreRange = { startMeters: number; endMeters: number };
export function usageForRanges(rows: MancoreUsage[], ranges: CoreRange[]) {
  if (!ranges.length) return rows;
  const positioned = rows.filter(row => row.startMeters != null && row.endMeters != null);
  if (!positioned.length) return rows;
  return positioned.filter(row => ranges.some(range =>
    row.startMeters! < range.endMeters && range.startMeters < row.endMeters!));
}

export const legendColors = ["Blue", "Orange", "Green", "Brown", "Grey", "White", "Red", "Black", "Yellow", "Violet", "Pink", "Aqua"];

export function inventoryCore<T extends Pick<InventoryCore, "coreInTube" | "tubeColor" | "tube" | "tubeGroup">>(cores: T[], tube?: string, core?: string) {
  const reference = tube?.trim().toLowerCase().match(/^(?:(\d+)\s+)?(.+?)(?:\s+\((inner|outer)\))?$/u);
  const local = Number(core?.trim().match(/^(\d+)(?:\s|$)/u)?.[1]);
  if (!reference || !local) return;
  const source = reference[2] === "gray" ? "grey" : reference[2];
  const color = defaultTubeColors[legendColors.findIndex(value => value.toLowerCase() === source)]?.toLowerCase() ?? source;
  const found = cores.filter(item => item.coreInTube === local && item.tubeColor.toLowerCase() === color &&
    (reference[1] ? item.tube === Number(reference[1]) : item.tubeGroup === (reference[3] === "outer" ? 2 : 1)));
  return found.length === 1 ? found[0] : undefined;
}
