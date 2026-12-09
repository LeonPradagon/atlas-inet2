import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Button, Card, Col, Collapse, Input, InputNumber, Modal, Row, Select, Space, Spin, Typography } from "antd";
import { api, type NetworkAssetPage, networkQueryKeys } from "../../lib/api";
import { readableAssetName } from "../../lib/core-reference";

type Mapping = { id: string; nodeName: string; source: string; note: string; cableAId: string; cableAName: string; coreA: number; cableBName: string | null; coreB: number | null; splitterInput: string | null };

export function CoreMappingPanel({ segmentId, isAdmin }: { segmentId: string; isAdmin: boolean }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<"splitter" | "splice">("splitter");
  const [nodeSearch, setNodeSearch] = useState("");
  const [node, setNode] = useState("");
  const [peerSearch, setPeerSearch] = useState("");
  const [peer, setPeer] = useState("");
  const [core, setCore] = useState("");
  const [peerCore, setPeerCore] = useState("");
  const [splitter, setSplitter] = useState("");
  const [source, setSource] = useState("");
  const [note, setNote] = useState("");
  const mappings = useQuery({ queryKey: ["core-mappings", segmentId], queryFn: () => api<Mapping[]>(`/assets/${segmentId}/core-mappings`) });
  const nodes = useQuery({ queryKey: ["mapping-nodes", nodeSearch, kind], enabled: isAdmin && nodeSearch.trim().length >= 2, queryFn: () => api<NetworkAssetPage>(`/assets/catalog?assetType=network&pageSize=25${kind === "splitter" ? "&networkKind=odp" : ""}&search=${encodeURIComponent(nodeSearch.trim())}`) });
  const peers = useQuery({ queryKey: ["mapping-peers", peerSearch], enabled: isAdmin && kind === "splice" && peerSearch.trim().length >= 2, queryFn: () => api<NetworkAssetPage>(`/assets/catalog?assetType=cables&pageSize=25&search=${encodeURIComponent(peerSearch.trim())}`) });
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ["core-mappings"] }), ...networkQueryKeys.map((key) => client.invalidateQueries({ queryKey: [key] }))]);
  const create = useMutation({
    meta: { successNotice: "Sambungan core berhasil disimpan.", errorNotice: "Tindakan gagal diproses." },
    mutationFn: () => api(`/assets/${segmentId}/core-mappings`, { method: "POST", data: { nodeAssetId: node, coreNumber: Number(core), source, note, ...(kind === "splice" ? { peerSegmentId: peer, peerCoreNumber: Number(peerCore) } : { splitterInput: splitter.trim() }) } }), onSuccess: async () => { setCore(""); setPeerCore(""); setSplitter(""); setNote(""); await refresh(); } });
  const remove = useMutation({
    meta: { successNotice: "Sambungan core berhasil dihapus.", errorNotice: "Tindakan gagal diproses." },
    mutationFn: (id: string) => api(`/assets/${segmentId}/core-mappings/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const valid = Boolean(node && source && /^\d+$/.test(core) && Number(core) > 0 && (kind === "splitter" ? splitter.trim() : peer && /^\d+$/.test(peerCore) && Number(peerCore) > 0));
  return <Card size="small" className="core-mapping-panel" title="Sambungan core">
    <Typography.Paragraph type="secondary">Catat sambungan dari survei atau dokumen. Sambungan fisik tidak otomatis berarti core terpakai; verifikasi status core secara terpisah.</Typography.Paragraph>
    {mappings.isPending && <Spin size="small" tip="Memuat sambungan…" />}
    {mappings.isError && <Alert type="error" showIcon message="Sambungan tidak dapat dimuat." />}
    {mappings.data?.length === 0 && <Typography.Text type="secondary">Belum ada sambungan core tercatat.</Typography.Text>}
    {mappings.data && <Typography.Text className="d-block mb-2" type="secondary">{new Set(mappings.data.map(item => item.cableAId === segmentId ? item.coreA : item.coreB)).size} core kabel ini memiliki catatan sambungan. Jumlah ini bukan jumlah core terpakai.</Typography.Text>}
    <Space direction="vertical" className="w-100" size="small">
      {mappings.data?.map(item => <Card key={item.id} size="small" className="core-mapping-row">
        <Typography.Paragraph className="mb-1">Di titik {readableAssetName(item.nodeName)}, core {item.coreA} pada {readableAssetName(item.cableAName)} terhubung ke {item.splitterInput ? `masukan ${item.splitterInput}` : `core ${item.coreB} pada ${readableAssetName(item.cableBName)}`}.</Typography.Paragraph>
        <Typography.Text type="secondary">Sumber pemeriksaan: {item.source}{item.note ? `. Catatan: ${item.note}` : ""}</Typography.Text>
        {isAdmin && <div><Button className="mt-2" size="small" danger disabled={remove.isPending} onClick={() => Modal.confirm({ title: "Hapus catatan sambungan?", content: "Status core tidak berubah.", okText: "Hapus catatan", okButtonProps: { danger: true }, cancelText: "Batal", onOk: () => remove.mutateAsync(item.id) })}>Hapus catatan</Button></div>}
      </Card>)}
    </Space>
    {isAdmin && <Collapse className="mt-3" items={[{ key: "add", label: "Tambah sambungan core", children: <>
      <Row gutter={[12, 4]}>
        <Col xs={24} md={12}><label className="form-label">Jenis sambungan</label><Select className="w-100" value={kind} onChange={value => { setKind(value); setNode(""); }} options={[{ value: "splitter", label: "Core kabel → masukan splitter ODP" }, { value: "splice", label: "Core kabel → core kabel lain" }]} /></Col>
        <Col xs={24} md={12}><label className="form-label">Nomor core kabel ini</label><InputNumber className="w-100" min={1} precision={0} value={core ? Number(core) : undefined} onChange={value => setCore(value == null ? "" : String(value))} /></Col>
        <Col xs={24} md={12}><label className="form-label">Cari titik terminasi</label><Input placeholder="Ketik minimal 2 karakter" value={nodeSearch} onChange={event => { setNodeSearch(event.target.value); setNode(""); }} /><Select className="w-100 mt-2" aria-label="Pilih titik terminasi" showSearch optionFilterProp="label" loading={nodes.isFetching} value={node || undefined} placeholder="Pilih titik" onChange={setNode} options={nodes.data?.items.map(item => ({ value: item.id, label: `${readableAssetName(item.name)}${item.area ? `, wilayah ${item.area}` : ""}` }))} />{nodes.isError && <Alert className="mt-2" type="error" message="Pencarian titik gagal." />}</Col>
        {kind === "splitter" ? <Col xs={24} md={12}><label className="form-label">Identitas masukan splitter</label><Input maxLength={80} value={splitter} onChange={event => setSplitter(event.target.value)} placeholder="Contoh: SPL-1:8 input 1" /></Col> : <>
          <Col xs={24} md={12}><label className="form-label">Cari kabel lain</label><Input placeholder="Ketik minimal 2 karakter" value={peerSearch} onChange={event => { setPeerSearch(event.target.value); setPeer(""); }} /><Select className="w-100 mt-2" aria-label="Pilih kabel lain" showSearch optionFilterProp="label" loading={peers.isFetching} value={peer || undefined} placeholder="Pilih kabel" onChange={setPeer} options={peers.data?.items.filter(item => item.id !== segmentId).map(item => ({ value: item.id, label: `${readableAssetName(item.name)} (${item.totalCores} core)` }))} />{peers.isError && <Alert className="mt-2" type="error" message="Pencarian kabel gagal." />}</Col>
          <Col xs={24} md={12}><label className="form-label">Nomor core kabel lain</label><InputNumber className="w-100" min={1} precision={0} value={peerCore ? Number(peerCore) : undefined} onChange={value => setPeerCore(value == null ? "" : String(value))} /></Col>
        </>}
        <Col xs={24} md={12}><label className="form-label">Sumber data</label><Select className="w-100" value={source || undefined} placeholder="Pilih sumber" onChange={setSource} options={["Survei lapangan", "Data operasional", "Dokumen inventaris"].map(value => ({ value, label: value }))} /></Col>
        <Col xs={24} md={12}><label className="form-label">Catatan (opsional)</label><Input maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></Col>
      </Row>
      <Button className="mt-3" type="primary" disabled={!valid || create.isPending} loading={create.isPending} onClick={() => create.mutate()}>Simpan sambungan</Button>
      {create.isSuccess && <Alert className="mt-2" type="success" message="Sambungan tersimpan. Status penggunaan core tidak berubah." />}
      {create.error && <Alert className="mt-2" type="error" showIcon message={create.error.message} />}
    </> }]} />}
    {remove.error && <Alert className="mt-2" type="error" showIcon message={remove.error.message} />}
  </Card>;
}
