import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Input, InputNumber, Tag, Typography } from "antd";
import { api } from "../../lib/api";
import { defaultTubeColors, coreReference, type TubeConfig } from "../../lib/core-reference";

export function GlobalTubeTemplate({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["global-tube-template"], queryFn: () => api<TubeConfig>("/settings/tube-template") });
  const [count, setCount] = useState(12);
  const [colors, setColors] = useState(defaultTubeColors.join(", "));
  const [confirmed, setConfirmed] = useState(false);
  const [dirty, setDirty] = useState(false);
  const config = query.data ?? { coresPerTube: 12, colors: defaultTubeColors, confirmed: false };
  const values = colors.split(",").map(color => color.trim()).filter(Boolean);
  const valid = Number.isInteger(count) && count > 0 && count <= 144 && values.length > 0 && new Set(values.map(value => value.toLowerCase())).size === values.length;
  useEffect(() => {
    if (query.data && !dirty) {
      setCount(query.data.coresPerTube);
      setColors(query.data.colors.join(", "));
    }
  }, [query.data, dirty]);
  const save = useMutation({
    meta: { successNotice: "Template tube global berhasil disimpan.", errorNotice: "Template tube global gagal disimpan." },
    mutationFn: () => api<TubeConfig>("/settings/tube-template", { method: "PATCH", data: { coresPerTube: count, colors: values, confirmed } }),
    onSuccess: async saved => {
      await Promise.all(["global-tube-template", "cable-inventory", "core-trace", "bookings"]
        .map(key => client.invalidateQueries({ queryKey: [key] })));
      setCount(saved.coresPerTube);
      setColors(saved.colors.join(", "));
      setConfirmed(false);
      setDirty(false);
    },
  });
  if (query.isPending) return <Typography.Text type="secondary" role="status">Memuat template susunan tube global…</Typography.Text>;
  if (query.isError) return <Alert type="warning" showIcon message="Template global gagal dimuat." action={<Button size="small" onClick={() => void query.refetch()}>Coba lagi</Button>} />;
  return <section className="global-tube-template" aria-labelledby="global-tube-template-title">
    <header className="global-tube-template-header">
      <div>
        <h3 className="h6 mb-1" id="global-tube-template-title">Template susunan tube global</h3>
        <p className="small text-body-secondary mb-0">Dipakai sebagai acuan untuk kabel yang belum punya susunan tube.</p>
      </div>
      <Tag color={config.confirmed ? "success" : "warning"}>{config.confirmed ? "Template aktif" : "Template awal"}</Tag>
    </header>
    {admin ? <>
      <div className="global-tube-template-fields">
        <label className="form-label mb-0">Core per tube
          <InputNumber className="w-100" min={1} max={144} precision={0} value={count} onChange={value => { setCount(Number(value ?? 0)); setConfirmed(false); setDirty(true); }} />
        </label>
        <label className="form-label mb-0">Urutan warna <span className="text-body-secondary">(pisahkan dengan koma)</span>
          <Input.TextArea rows={2} value={colors} onChange={event => { setColors(event.target.value); setConfirmed(false); setDirty(true); }} />
        </label>
      </div>
      <div className="global-tube-template-footer">
        <div>
          <Typography.Paragraph type="secondary">Contoh: core 13 → {coreReference(13, { coresPerTube: count || 12, colors: values.length ? values : defaultTubeColors, confirmed: true }).label}.</Typography.Paragraph>
          <Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>
            Saya sudah meninjau perubahan template.
          </Checkbox>
        </div>
        <Button type="primary" size="small" disabled={!valid || !confirmed || save.isPending} loading={save.isPending} onClick={() => save.mutate()}>Simpan template</Button>
      </div>
      {save.isError && <Alert className="mt-3" type="error" showIcon message={save.error.message} />}
    </> : <Typography.Paragraph type="secondary">{config.coresPerTube} core per tube, {config.colors.join(", ")}</Typography.Paragraph>}
  </section>;
}
