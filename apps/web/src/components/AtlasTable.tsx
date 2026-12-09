import { Table, type TableProps } from "antd";

export function AtlasTable<Row extends object>({ className, ...props }: TableProps<Row>) {
  return (
    <Table<Row>
      pagination={false}
      scroll={{ x: "max-content" }}
      {...props}
      className={["atlas-migrated-table", className].filter(Boolean).join(" ")}
    />
  );
}

AtlasTable.Summary = Table.Summary;
