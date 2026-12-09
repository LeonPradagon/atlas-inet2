import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Col, Descriptions, Form, Input, Row, Space, Typography } from "antd";
import { PageHeader } from "../../components/PageHeader";
import { api } from "../../lib/api";

type PasswordForm = { currentPassword: string; newPassword: string; confirmPassword: string };

export function ProfilePage() {
  const [form] = Form.useForm<PasswordForm>();
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ name: string; email: string; role: string }>("/me"),
  });
  const change = useMutation({
    meta: { successNotice: "Kata sandi berhasil diubah.", errorNotice: "Tindakan gagal diproses." },
    mutationFn: (data: PasswordForm) => api("/auth/change-password", {
      method: "POST", data: { currentPassword: data.currentPassword, newPassword: data.newPassword, revokeOtherSessions: true },
    }),
    onSuccess: () => form.resetFields(),
  });
  return <>
    <PageHeader subtitle="Lihat informasi akun dan kelola password Anda." title="Profil saya" />
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={9}>
        <Card title="Informasi akun" className="panel-card h-100">
          <Descriptions column={1} size="small">
            <Descriptions.Item label="Nama">{user?.name ?? "Memuat…"}</Descriptions.Item>
            <Descriptions.Item label="Email">{user?.email ?? "—"}</Descriptions.Item>
            <Descriptions.Item label="Peran">{user?.role ?? "—"}</Descriptions.Item>
          </Descriptions>
        </Card>
      </Col>
      <Col xs={24} lg={15}>
        <Card title="Ubah password" className="panel-card" extra={<Typography.Text type="secondary">Minimal 12 karakter</Typography.Text>}>
          <Form form={form} layout="vertical" onFinish={(values) => change.mutate(values)} disabled={change.isPending}>
            <Form.Item name="currentPassword" label="Password lama" rules={[{ required: true }]}>
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Form.Item name="newPassword" label="Password baru" rules={[
              { required: true, message: "Masukkan password baru." },
              { min: 12, message: "Password minimal 12 karakter." },
              { validator: (_, value) => value && value === form.getFieldValue("currentPassword")
                ? Promise.reject(new Error("Password baru harus berbeda dari password lama.")) : Promise.resolve() },
            ]}>
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="confirmPassword" label="Konfirmasi password baru" dependencies={["newPassword"]} rules={[
              { required: true, message: "Konfirmasi password baru." },
              ({ getFieldValue }) => ({ validator(_, value) { return !value || getFieldValue("newPassword") === value
                ? Promise.resolve() : Promise.reject(new Error("Konfirmasi password harus sama dengan password baru.")); } }),
            ]}>
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Typography.Paragraph type="secondary">Setelah password diubah, sesi pada perangkat lain akan ditutup.</Typography.Paragraph>
            {change.isError && <Alert className="mb-3" type="error" showIcon message={change.error instanceof Error ? change.error.message : "Password tidak dapat diubah."} />}
            {change.isSuccess && <Alert className="mb-3" type="success" showIcon message="Password berhasil diubah." />}
            <Space><Button type="primary" htmlType="submit" loading={change.isPending}>Simpan password</Button></Space>
          </Form>
        </Card>
      </Col>
    </Row>
  </>;
}
