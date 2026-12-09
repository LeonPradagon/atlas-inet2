import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Select, Spin, Typography } from "antd";
import { type AssetRelation, api, networkQueryKeys } from "../../lib/api";

const kinds = [
  { kind: "POLE", label: "Tiang" },
  { kind: "ODC", label: "ODC" },
  { kind: "ODP", label: "ODP" },
] as const;

export function SegmentRelations({
  segmentId,
  isAdmin,
}: {
  segmentId: string;
  isAdmin: boolean;
}) {
  const queryClient = useQueryClient();
  const relations = useQuery({
    queryKey: ["relations", segmentId],
    queryFn: () => api<AssetRelation[]>(`/assets/${segmentId}/relations`),
    refetchInterval: 30_000,
  });
  const height = useMutation({
    meta: { successNotice: "Data segmen berhasil disimpan.", errorNotice: "Tindakan gagal diproses." },

    mutationFn: ({ id, value }: { id: string; value: string }) =>
      api(`/assets/${id}`, {
        method: "PATCH",
        data: { poleHeight: value || null },
      }),
    onSuccess: () =>
      Promise.all(
        networkQueryKeys.map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] })
        )
      ),
  });

  if (relations.isPending) {
    return <Typography.Text className="d-block mt-3" type="secondary" role="status"><Spin size="small" /> Memuat aset yang sudah terhubung…</Typography.Text>;
  }
  if (relations.isError) {
    return <Alert className="mt-3" type="error" showIcon message="Relasi aset tidak dapat dimuat." />;
  }
  return (
    <section className="segment-relations mt-3">
      <b>Aset terhubung</b>
      {!relations.data?.length && (
        <small className="text-secondary d-block mt-2">
          Belum ada aset titik yang dihubungkan. Informasi Tiang, ODC, dan ODP
          dari file impor tetap bisa dilihat pada metadata.
        </small>
      )}
      {kinds.map(({ kind, label }) => {
        const assets = relations.data.filter((entry) => entry.kind === kind);
        return (
          <div className="relation-group" key={kind}>
            <b>
              {label}, {assets.length}
            </b>
            {!assets.length && (
              <small className="text-secondary">Belum ada relasi.</small>
            )}
            {assets.map((entry) => (
              <div className="relation-row" key={entry.assetId}>
                <span>{entry.name}</span>
                {kind === "POLE" &&
                  (isAdmin ? (
                    <Select
                      aria-label={`Tinggi tiang ${entry.name}`}
                      className="relation-height-select"
                      disabled={height.isPending}
                      onChange={(value) => height.mutate({ id: entry.assetId, value })}
                      value={entry.poleHeight ?? ""}
                      options={[{ value: "", label: "Belum diketahui" }, { value: "7 m", label: "7 meter" }, { value: "9 m", label: "9 meter" }]}
                    />
                  ) : (
                    <small>{entry.poleHeight ?? "Belum diketahui"}</small>
                  ))}
              </div>
            ))}
          </div>
        );
      })}
      {height.isSuccess && <Typography.Text className="d-block mt-2" type="success" role="status">Tinggi tiang tersimpan.</Typography.Text>}
      {height.isError && <Typography.Text className="d-block mt-2" type="danger" role="alert">Tinggi tiang tidak dapat disimpan.</Typography.Text>}
    </section>
  );
}
