import { defaultTubeColors, tubeSwatch } from "../../lib/core-reference";
import { legendColors } from "./mancore-core";

export function MancoreFiber({ label, value }: { label: "Tube" | "Core"; value?: string }) {
  if (!value || value === "-") return null;
  const normalized = value.toLowerCase().replace(/\bgray\b/u, "grey");
  const explicit = legendColors.findIndex(color => normalized.split(/[^a-z]+/u).includes(color.toLowerCase()));
  const ordinal = Number(value.match(/^\s*(\d+)/u)?.[1]);
  const index = explicit >= 0 ? explicit : ordinal > 0 ? (ordinal - 1) % legendColors.length : -1;
  const color = legendColors[index];
  return <span className="mancore-fiber">
    {color && <i className="mancore-fiber-dot" title={color} aria-hidden="true"
      style={{ backgroundColor: tubeSwatch(defaultTubeColors[index]) }} />}
    {label} {value}
  </span>;
}

export function MancoreFiberPair({ tube, core }: { tube?: string; core?: string }) {
  return <span className="mancore-fiber-pair">
    <MancoreFiber label="Tube" value={tube} />
    <MancoreFiber label="Core" value={core} />
  </span>;
}
