import { Flex } from "antd";

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: React.ReactNode;
}) {
  return (
    <Flex align="center" className="content-heading mb-4" gap={16} justify="space-between" wrap>
      <div>
        <h1>{title}</h1>
        <p className="text-secondary mb-0">{subtitle}</p>
      </div>
      {action}
    </Flex>
  );
}
