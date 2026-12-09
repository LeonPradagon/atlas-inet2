import type { ReactNode, Ref } from "react";

type CoreMapSelectionProps = {
  summaryRef?: Ref<HTMLElement>;
  label: string;
  title: string;
  summary?: ReactNode;
  details?: ReactNode;
  detailLabel: string;
  children: ReactNode;
};

export function CoreMapSelection({
  summaryRef, label, title, summary, details, detailLabel, children,
}: CoreMapSelectionProps) {
  return <>
    <div className="core-trace-map-layout">
      {children}
      <aside className="core-trace-detail core-map-summary" aria-label="Informasi pilihan peta" ref={summaryRef} tabIndex={-1}>
        <div>
          <small className="text-body-secondary">{label}</small>
          <strong>{title}</strong>
        </div>
        {summary && <div className="small core-map-summary-content">{summary}</div>}
      </aside>
    </div>
    {details && <section className="core-map-detail-region">
      <h4 className="h6 mb-3">{detailLabel}</h4>
      {details}
    </section>}
  </>;
}

type CoreSide = { label: string; title: string; core?: string };

export function CoreMapPair({ from, to, note }: { from: CoreSide; to: CoreSide; note?: string }) {
  return <div className="core-map-pair-detail">
    <div className="core-trace-pair core-map-pair">
      <CoreMapPairSide {...from} />
      <i className="bi bi-arrow-right" aria-hidden="true" />
      <CoreMapPairSide {...to} />
    </div>
    {note && <p className="small text-body-secondary mt-2 mb-0">{note}</p>}
  </div>;
}

function CoreMapPairSide({ label, title, core }: CoreSide) {
  return <div>
    <small className="text-body-secondary">{label}</small>
    <strong>{title}</strong>
    {core && <span className="small">{core}</span>}
  </div>;
}
