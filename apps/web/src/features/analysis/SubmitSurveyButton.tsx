import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, InputNumber, Select, Space, Typography } from "antd";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../lib/api";
import { AnalysisSurveyStatus, useSurveyStatus } from "./SurveyBookingAction";
import type { TerminationPlan } from "./terminationPlan";

export function SubmitSurveyButton({
  historyId,
  rowNumber = 0,
  latitude,
  longitude,
  requireProposal = false,
  plan,
  planRequired = false,
  compact = false,
}: {
  historyId: string;
  rowNumber?: number;
  latitude?: number;
  longitude?: number;
  requireProposal?: boolean;
  plan?: TerminationPlan | null;
  planRequired?: boolean;
  compact?: boolean;
}) {
  const client = useQueryClient();
  const source = { historyId, rowNumber };
  const { survey, isPending, isError } = useSurveyStatus(source);
  const [showProposal, setShowProposal] = useState(requireProposal);
  const [kind, setKind] = useState("ODP");
  const [cores, setCores] = useState<number | null>(null);
  const count = Number(cores);
  const proposalValid =
    Number.isInteger(count) &&
    count > 0 &&
    count <= 4096 &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude);
  const submit = useMutation({
    meta: { successNotice: "Survei berhasil diajukan.", errorNotice: "Tindakan gagal diproses." },

    mutationFn: () =>
      api("/surveys", {
        method: "POST",
        data: {
          historyId,
          rowNumber,
          ...(showProposal && !planRequired
            ? { proposal: { kind, cores: count, latitude, longitude } }
            : {}),
          ...(plan ? { plan } : {}),
        },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["surveys"] });
    },
  });
  if (survey) return <Space className="my-2"><AnalysisSurveyStatus source={source} /><Link to="/survei-verifikasi">Lihat survei</Link></Space>;
  return (
    <div className={compact ? "bulk-survey-submit" : "my-3"}>
      {!planRequired && (
        <Checkbox
            checked={showProposal}
            disabled={submit.isSuccess || requireProposal}
            onChange={(e) => setShowProposal(e.target.checked)}
            className="d-block mb-2"
          >Usulkan terminasi baru pada titik lokasi analisis</Checkbox>
      )}
      {showProposal && !planRequired && (
        <div className="border rounded p-3 mb-2">
          <label className="form-label d-block">Jenis terminasi</label>
            <Select
              className="w-100 mb-3"
              disabled={submit.isSuccess}
              onChange={setKind}
              value={kind}
              options={[
                { value: "ODP", label: "ODP" },
                { value: "ODC", label: "ODC" },
                { value: "JOINT_CLOSURE", label: "Closure" },
                { value: "OTB", label: "OTB" },
              ]}
            />
          <label className="form-label d-block">Jumlah core kabel usulan</label>
            <InputNumber
              className="w-100 mb-2"
              disabled={submit.isSuccess}
              max={4096}
              min={1}
              precision={0}
              onChange={setCores}
              value={cores}
            />
          <Typography.Text type="secondary">
            Lokasi mengikuti titik analisis. Usulan dan jalur harus diverifikasi
            saat survei.
          </Typography.Text>
        </div>
      )}
      {plan && (
        <small className="d-block text-success mb-2">
          Usulan jalur dan {plan.cables.length} kabel akan disertakan.
        </small>
      )}
      {planRequired && !plan && (
        <small className="d-block text-warning mb-2">
          Hitung jalur rencana sebelum mengajukan survei.
        </small>
      )}
      <Button
        size={compact ? "small" : "middle"}
        disabled={
          isPending || isError || submit.isPending ||
          submit.isSuccess ||
          (showProposal && !planRequired && !proposalValid) ||
          (planRequired && !plan)
        }
        onClick={() => submit.mutate()}
        loading={submit.isPending || isPending}
      >
        {submit.isSuccess
          ? "Survei sudah diajukan"
          : submit.isPending
            ? "Mengajukan..."
            : "Ajukan survei"}
      </Button>
      {submit.isSuccess && (
        <small className="d-block text-success mt-1" role="status">
          Tersimpan di menu Survei & Verifikasi.
        </small>
      )}
      {submit.error && (
        <Alert className="mt-2" type="error" showIcon message={submit.error.message} />
      )}
    </div>
  );
}
