import { Button, Select } from "antd";

export function TablePagination({
  page,
  pageSize,
  total,
  label,
  busy = false,
  className = "",
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  label: string;
  busy?: boolean;
  className?: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <nav
      aria-label={`Navigasi halaman ${label}`}
      className={`atlas-table-pagination card-footer d-flex align-items-center justify-content-between small text-secondary flex-wrap gap-2 ${className}`}
    >
      <label className="d-flex align-items-center gap-2">
        <span>Per halaman</span>
        <Select
          aria-label={`Jumlah ${label} per halaman`}
          style={{ minWidth: 64 }}
          popupMatchSelectWidth={false}
          disabled={busy}
          onChange={(size) => onPageSizeChange(size)}
          options={[5, 10, 20, 50].map((size) => ({ value: size, label: size }))}
          value={pageSize}
          size="small"
        />
      </label>
      <span className="flex-grow-1 text-center">
         {total === 0 ? `Tidak ada ${label}` : (
          <>Menampilkan {((page - 1) * pageSize + 1).toLocaleString("id-ID")}–
            {Math.min(page * pageSize, total).toLocaleString("id-ID")} dari{" "}
            {total.toLocaleString("id-ID")} {label}</>
        )}
      </span>
      <div className="d-flex align-items-center gap-2">
        <span>
          Halaman {page.toLocaleString("id-ID")} /{" "}
          {pageCount.toLocaleString("id-ID")}
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: visual grouping for adjacent navigation buttons */}
        <div
          aria-label={`Kontrol halaman ${label}`}
          className="d-flex gap-1"
          role="group"
        >
          <Button
            aria-label="Sebelumnya"
            size="small"
            disabled={page <= 1 || busy}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            title="Sebelumnya"
            htmlType="button"
          >
            <i aria-hidden="true" className="bi bi-chevron-left" />
          </Button>
          <Button
            aria-label="Berikutnya"
            size="small"
            disabled={page >= pageCount || busy}
            onClick={() => onPageChange(Math.min(pageCount, page + 1))}
            title="Berikutnya"
            htmlType="button"
          >
            <i aria-hidden="true" className="bi bi-chevron-right" />
          </Button>
        </div>
      </div>
    </nav>
  );
}
