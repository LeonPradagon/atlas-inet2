import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Alert, Button, Card, Form, Input, Select, Space, Spin, Typography } from "antd";
import { PageHeader } from "../../components/PageHeader";
import { api } from "../../lib/api";

type AccountForm = { name: string; email: string; password: string; confirmPassword: string; role: string };

function CreateAccountForm() {
  const [form] = Form.useForm<AccountForm>();
  const create = useMutation({
    meta: { successNotice: "Pengguna berhasil dibuat.", errorNotice: "Tindakan gagal diproses." },
    mutationFn: (data: AccountForm) => api<{ name: string; email: string; role: string }>("/users", {
      method: "POST", data: { name: data.name.trim(), email: data.email.trim(), password: data.password, role: data.role },
    }),
    onSuccess: () => form.resetFields(),
  });
  return <Card className="panel-card" title="Buat akun pengguna" extra={<Typography.Text type="secondary">Siapkan akun untuk anggota organisasi</Typography.Text>}>
    <Form form={form} layout="vertical" initialValues={{ role: "PRESALES" }} disabled={create.isPending} onFinish={(values) => create.mutate(values)}>
      <div className="settings-form-grid">
        <Form.Item name="name" label="Nama lengkap" rules={[{ required: true }]}><Input autoComplete="off" /></Form.Item>
        <Form.Item name="email" label="Email" rules={[{ required: true }, { type: "email", message: "Masukkan email yang valid." }]}><Input autoComplete="off" /></Form.Item>
      </div>
      <Form.Item name="role" label="Peran" rules={[{ required: true }]}>
        <Select options={[{ value: "PRESALES", label: "PRESALES" }, { value: "ADMIN", label: "ADMIN" }]} />
      </Form.Item>
      <Typography.Paragraph type="secondary">ADMIN dapat mengelola pengguna dan pengaturan organisasi.</Typography.Paragraph>
      <div className="settings-form-grid">
        <Form.Item name="password" label="Kata sandi" rules={[{ required: true }, { min: 12, message: "Minimal 12 karakter." }]}><Input.Password autoComplete="new-password" /></Form.Item>
        <Form.Item name="confirmPassword" label="Konfirmasi kata sandi" dependencies={["password"]} rules={[
          { required: true }, ({ getFieldValue }) => ({ validator(_, value) { return !value || getFieldValue("password") === value
            ? Promise.resolve() : Promise.reject(new Error("Konfirmasi kata sandi harus sama.")); } }),
        ]}><Input.Password autoComplete="new-password" /></Form.Item>
      </div>
      {create.isError && <Alert className="mb-3" type="error" showIcon message={create.error instanceof Error ? create.error.message : "Akun tidak dapat dibuat."} />}
      {create.isSuccess && <Alert className="mb-3" type="success" showIcon message={`Akun ${create.data.email} berhasil dibuat dengan peran ${create.data.role}.`} />}
      <Button type="primary" htmlType="submit" loading={create.isPending}>Buat akun</Button>
    </Form>
  </Card>;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ pattern: string }>();
  const { data: user } = useQuery({ queryKey: ["me"], queryFn: () => api<{ role: string }>("/me") });
  const settings = useQuery({ queryKey: ["cable-name-pattern"], queryFn: () => api<{ pattern: string }>("/settings/cable-name-pattern") });
  useEffect(() => { if (settings.data) form.setFieldsValue(settings.data); }, [settings.data, form]);
  const save = useMutation({
    meta: { successNotice: "Pengaturan berhasil disimpan.", errorNotice: "Tindakan gagal diproses." },
    mutationFn: (values: { pattern: string }) => api("/settings/cable-name-pattern", { method: "PATCH", data: values }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["cable-name-pattern"] });
      await queryClient.invalidateQueries({ queryKey: ["segments"] });
    },
  });
  return <>
    <PageHeader subtitle="Kelola akun pengguna, validasi, dan preferensi jaringan." title="Pengaturan" />
    <Card className="panel-card" title="Pola nama kabel" extra={<Typography.Text type="secondary">Validasi nama segmen jaringan</Typography.Text>}>
      <Typography.Paragraph type="secondary">Pola nama kabel menggunakan regular expression.</Typography.Paragraph>
      {settings.isPending ? <Spin tip="Memuat pengaturan…" /> : settings.isError ?
        <Alert type="error" showIcon message="Pola nama kabel tidak dapat dimuat." /> :
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)} disabled={save.isPending}>
          <Form.Item name="pattern" label="Pola nama kabel (RegExp)" rules={[{ required: true, message: "Masukkan pola nama kabel." }]}>
            <Input />
          </Form.Item>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={save.isPending}>Simpan pola</Button>
            {save.isSuccess && <Typography.Text type="success">Pola tersimpan.</Typography.Text>}
            {save.isError && <Typography.Text type="danger">{save.error instanceof Error ? save.error.message : "Pola tidak dapat disimpan."}</Typography.Text>}
          </Space>
        </Form>}
    </Card>
    {user?.role === "ADMIN" && <div className="settings-account-card"><CreateAccountForm /></div>}
  </>;
}
