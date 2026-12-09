import { useQuery } from "@tanstack/react-query";
import { Button, Space, Spin } from "antd";
import { Link } from "@tanstack/react-router";
import { api } from "../../lib/api";
import { prepareAnalysisBookings, type AnalysisBookingDraft } from "../core-booking/analysisBookingDraft";

export type SurveySource = NonNullable<AnalysisBookingDraft["source"]>;
const labels: Record<string, string> = {
  WAITING: "Menunggu survei",
  IN_PROGRESS: "Dalam survei",
  REVIEW: "Menunggu verifikasi",
  REVISION: "Perlu perbaikan",
  VERIFIED: "Terverifikasi",
};

export function useAnalysisSurveys() {
  return useQuery({
    queryKey: ["surveys"],
    queryFn: () => api<{ history_id: string; row_number: number; status: string; analysis?: { selectedRouteId?: string } }[]>("/surveys"),
  });
}

export function useSurveyStatus(source?: SurveySource) {
  const query = useAnalysisSurveys();
  const survey = query.data?.find((entry) => entry.history_id === source?.historyId && entry.row_number === source?.rowNumber);
  const routeMatches = !source?.routeId || survey?.analysis?.selectedRouteId === source.routeId;
  return { ...query, survey, verified: query.isSuccess && survey?.status === "VERIFIED" && routeMatches, routeMatches };
}

export function AnalysisSurveyStatus({ source }: { source: SurveySource }) {
  const { survey, isPending, isError } = useSurveyStatus(source);
  return isPending ? <Space><Spin size="small" />Memuat…</Space> : <span>{isError ? "Gagal dimuat" : survey ? labels[survey.status] ?? survey.status : "Belum diajukan"}</span>;
}

export function SurveyBookingAction({ draft }: { draft: AnalysisBookingDraft }) {
  const { survey, verified, routeMatches, isPending, isError } = useSurveyStatus(draft.source);
  const reason = isPending ? "Memeriksa status survei…"
    : isError ? "Status survei gagal dimuat."
    : !survey ? "Ajukan survei terlebih dahulu untuk menyiapkan booking."
    : !routeMatches ? "Pilih rute yang diajukan untuk survei."
    : survey.status === "REVIEW" ? "Hasil survei menunggu verifikasi admin."
    : survey.status === "REVISION" ? "Perbaiki hasil survei dan ajukan kembali untuk verifikasi."
    : "Booking dapat disiapkan setelah hasil survei terverifikasi.";
  return (
    <div className="my-3">
      <Button className="atlas-secondary-action" disabled={!verified}
        onClick={() => { if (verified) prepareAnalysisBookings([draft]); }}>
        Siapkan booking
      </Button>
      {!verified && <small className="d-block text-body-secondary mt-1">{reason}</small>}
      {survey && <Link className="d-block small mt-1" to="/survei-verifikasi">Lihat survei</Link>}
    </div>
  );
}
