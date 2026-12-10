import { Collapse } from "antd";
import type { ReactNode } from "react";

export function AntDisclosure({
  title,
  children,
  className,
  defaultOpen = false,
  showArrow = true,
  open,
  onOpenChange,
}: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  showArrow?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Collapse
      className={className}
      ghost
      activeKey={open === undefined ? undefined : open ? ["content"] : []}
      defaultActiveKey={open === undefined && defaultOpen ? ["content"] : []}
      onChange={(activeKey) => {
        if (!onOpenChange) return;
        onOpenChange(Array.isArray(activeKey) ? activeKey.includes("content") : activeKey === "content");
      }}
      items={[{ key: "content", label: title, children, showArrow }]}
    />
  );
}
