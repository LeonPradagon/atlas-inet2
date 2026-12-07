import { tubeSwatch } from "../../lib/core-reference";

export function Numbers({ items, value, onSelect }: {
  items: { number: number; label: string; disabled?: boolean; description?: string }[];
  value?: number | readonly number[]; onSelect: (number: number) => void;
}) {
  return <div className="map-core-options" role="group" aria-label="Pilih nomor core">
    {items.map(item => {
      const selected = typeof value === "number" ? item.number === value : value?.includes(item.number) ?? false;
      return <button key={item.number} type="button" aria-label={[item.label, item.description].filter(Boolean).join(", ")}
        title={item.description}
        aria-pressed={selected} disabled={item.disabled}
        className={`btn btn-sm ${selected ? "btn-primary" : "btn-outline-secondary"}`}
        onClick={() => onSelect(item.number)}>{item.label.split("Core ").at(-1)}</button>;
    })}
  </div>;
}

export function Tubes({ names, value, onSelect }: {
  names: Map<number, string>; value?: number; onSelect: (number: number) => void;
}) {
  if (names.size <= 1) return <p className="small mb-2">Tube {names.values().next().value}</p>;
  return <div className="map-core-options mb-2" role="group" aria-label="Pilih tube">
    {[...names].map(([number, name]) => <button key={number} type="button"
      className={`btn btn-sm ${number === value ? "btn-primary" : "btn-outline-secondary"}`}
      aria-pressed={number === value} onClick={() => onSelect(number)}>
      <i className="map-core-swatch" style={{ backgroundColor: tubeSwatch(name.split(" (")[0]) }} />{name}
    </button>)}
  </div>;
}
