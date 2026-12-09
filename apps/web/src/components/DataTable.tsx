import { AtlasTable } from "./AtlasTable";
import { Empty } from "antd";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { TablePagination } from "./TablePagination";

export type DataTableColumn<Row> = {
  key: string;
  header: ReactNode;
  render: (row: Row) => ReactNode;
  rowHeader?: boolean;
  className?: string;
  headerClassName?: string;
  width?: CSSProperties["width"];
};

export function DataTableShell({
  label,
  children,
  readableColumns = false,
}: {
  label: string;
  children: ReactNode;
  readableColumns?: boolean;
}) {
  return (
    <section
      aria-label={label}
      className={`table-responsive atlas-data-table-scroll ${readableColumns ? "atlas-data-table-readable" : ""}`.trim()}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a horizontally scrollable region must be focusable so keyboard users can scroll it
      tabIndex={0}
    >
      {children}
    </section>
  );
}

export function DataTable<Row extends object>({
  label,
  columns,
  rows,
  rowKey,
  emptyState = "Tidak ada data untuk ditampilkan.",
  rowClassName,
  tableClassName = "",
  rowId,
  onRowClick,
  rowAriaLabel,
  density = "comfortable",
  showHeader = true,
  hover = true,
  pagination = true,
}: {
  label: string;
  columns: readonly DataTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  emptyState?: ReactNode;
  rowClassName?: (row: Row) => string | undefined;
  tableClassName?: string;
  rowId?: (row: Row) => string | undefined;
  onRowClick?: (row: Row) => void;
  rowAriaLabel?: (row: Row) => string;
  density?: "comfortable" | "compact";
  showHeader?: boolean;
  hover?: boolean;
  pagination?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const visibleRows = pagination
    ? rows.slice((page - 1) * pageSize, page * pageSize)
    : rows;
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);
  return (
    <>
      <AtlasTable<Row>
        aria-label={label}
        className={`${density === "compact" ? "atlas-migrated-table-compact" : ""} ${hover ? "" : "atlas-migrated-table-no-hover"} ${tableClassName}`.trim()}
        columns={columns.map((column) => ({
          key: column.key,
          title: column.header,
          width: column.width,
          className: column.className,
          onHeaderCell: () => ({ className: column.headerClassName }),
          onCell: column.rowHeader ? () => ({ role: "rowheader" as const }) : undefined,
          render: (_value: unknown, row: Row) => column.render(row),
        }))}
        dataSource={visibleRows as Row[]}
        locale={{ emptyText: <Empty description={emptyState} image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        onRow={(row) => ({
          id: rowId?.(row),
          className: rowClassName?.(row),
          "aria-label": onRowClick ? rowAriaLabel?.(row) : undefined,
          onClick: onRowClick ? () => onRowClick(row) : undefined,
          onKeyDown: onRowClick ? (event) => {
            if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
            event.preventDefault();
            onRowClick(row);
          } : undefined,
          tabIndex: onRowClick ? 0 : undefined,
        })}
        pagination={false}
        rowKey={rowKey}
        scroll={{ x: "max-content" }}
        showHeader={showHeader}
        size={density === "compact" ? "small" : "middle"}
      />
      {pagination && (
        <TablePagination
          label={label}
          onPageChange={setPage}
          onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
          page={page}
          pageSize={pageSize}
          total={rows.length}
        />
      )}
    </>
  );
}
