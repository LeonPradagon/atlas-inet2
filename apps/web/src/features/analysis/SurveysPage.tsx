import { Alert, Button, Card, Checkbox, Input, Select, Spin } from "antd";
import { formatDistance } from "../../lib/format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { gps } from "exifr";
import { useEffect, useRef, useState } from "react";
import { AtlasTag } from "../../components/AtlasTag";
import { AntDisclosure } from "../../components/AntDisclosure";
import { DataTable, type DataTableColumn } from "../../components/DataTable";
import { PageHeader } from "../../components/PageHeader";
import { TablePagination } from "../../components/TablePagination";
import { api } from "../../lib/api";
import { prepareAnalysisBookings, segmentBookingDraft } from "../core-booking/analysisBookingDraft";
import { connectionBookingDraft, type ConnectionResult } from "./ConnectionAnalysisResult";
import {
  NearestNetworkMap,
  type NetworkSearchResult,
} from "./NearestNetworkMap";
import { candidateName, type TerminationPlan } from "./terminationPlan";

type Survey = {
  id: string;
  address: string;
  status: string;
  requester: string;
  requested_by: string;
  history_id: string;
  row_number: number;
  verified_at: string | null;
  findings: Record<string, string>;
  analysis: NetworkSearchResult & { inputMode?: string; selectedRouteId?: string };
};

function verifiedSurveyBookingDraft(survey: Survey) {
  if (survey.status !== "VERIFIED" || !survey.history_id) return null;
  const { analysis } = survey;
  if (analysis.inputMode === "connection") {
    const connection = analysis as unknown as ConnectionResult;
    const route = connection.routes?.find((entry) => entry.id === analysis.selectedRouteId);
    return route && connection.start && connection.end
      ? connectionBookingDraft(connection, route, survey.history_id)
      : null;
  }
  const draft = segmentBookingDraft(survey.address, analysis.network,
    analysis.terminationPlan?.sourceCable?.id, analysis.terminations?.points, analysis.terminationPlan?.cables);
  return draft && { ...draft, source: { historyId: survey.history_id, rowNumber: survey.row_number } };
}
type SurveyChange = {
  survey: Survey;
  status: string;
  findings: Record<string, string>;
  imageLocationConfirmed?: boolean;
};
type TerminationReference = {
  id: string;
  name: string;
  location: string;
  detail: string;
};

type PhotoCoordinates = { latitude: number; longitude: number };
type CoordinateCandidate = {
  value: number;
  axis: "latitude" | "longitude" | null;
};
type PaddleOCREngine = Awaited<
  ReturnType<typeof import("@paddleocr/paddleocr-js").PaddleOCR.create>
>;
const paddleOcrScoreThreshold = 0.85;
let paddleOCREnginePromise: Promise<PaddleOCREngine> | undefined;

function parseCoordinateText(text: string): PhotoCoordinates | null {
  const candidates: CoordinateCandidate[] = [];
  for (const match of text.matchAll(
    /([+-]?\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:[.,]\d+)?)\s*["″]?\s*([NSEW])?/giu
  )) {
    const degrees = Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3].replace(",", "."));
    const direction = match[4]?.toUpperCase();
    if (minutes >= 60 || seconds >= 60) {
      continue;
    }
    let value = Math.abs(degrees) + minutes / 60 + seconds / 3600;
    if (degrees < 0 || direction === "S" || direction === "W") {
      value *= -1;
    }
    candidates.push({
      value,
      axis:
        direction === "N" || direction === "S"
          ? "latitude"
          : direction === "E" || direction === "W"
            ? "longitude"
            : null,
    });
  }
  for (const match of text.matchAll(
    /([+-]?\d{1,3}[.,]\d{3,})\s*°?\s*([NSEW])?/giu
  )) {
    let value = Number(match[1].replace(",", "."));
    const direction = match[2]?.toUpperCase();
    if (direction === "S" || direction === "W") {
      value = -Math.abs(value);
    } else if (direction === "N" || direction === "E") {
      value = Math.abs(value);
    }
    candidates.push({
      value,
      axis:
        direction === "N" || direction === "S"
          ? "latitude"
          : direction === "E" || direction === "W"
            ? "longitude"
            : null,
    });
  }
  for (let index = 0; index < candidates.length - 1; index++) {
    const first = candidates[index];
    const second = candidates[index + 1];
    let latitude: number;
    let longitude: number;
    if (first.axis === "latitude" && second.axis === "longitude") {
      ({ value: latitude } = first);
      ({ value: longitude } = second);
    } else if (first.axis === "longitude" && second.axis === "latitude") {
      ({ value: longitude } = first);
      ({ value: latitude } = second);
    } else if (first.axis === "latitude" || second.axis === "longitude") {
      ({ value: latitude } = first);
      ({ value: longitude } = second);
    } else if (first.axis === "longitude" || second.axis === "latitude") {
      ({ value: longitude } = first);
      ({ value: latitude } = second);
    } else if (Math.abs(first.value) <= 90) {
      ({ value: latitude } = first);
      ({ value: longitude } = second);
    } else {
      ({ value: longitude } = first);
      ({ value: latitude } = second);
    }
    if (
      Math.abs(latitude) <= 90 &&
      Math.abs(longitude) <= 180
    ) {
      return { latitude, longitude };
    }
  }
  return null;
}

async function readPhotoCoordinates(file: File) {
  const { PaddleOCR } = await import("@paddleocr/paddleocr-js");
  const enginePromise = (paddleOCREnginePromise ??= PaddleOCR.create({
    lang: "en",
    ocrVersion: "PP-OCRv6",
    textRecScoreThresh: paddleOcrScoreThreshold,
    worker: true,
    ortOptions: { backend: "wasm", numThreads: 1 },
  }));
  let engine: PaddleOCREngine;
  try {
    engine = await enginePromise;
  } catch (error) {
    if (paddleOCREnginePromise === enginePromise) {
      paddleOCREnginePromise = undefined;
    }
    throw error;
  }
  const [result] = await engine.predict(file);
  return parseCoordinateText(
    result?.items
      .filter((item) => item.score >= paddleOcrScoreThreshold)
      .map((item) => item.text)
      .join(" ") ?? ""
  );
}

const terminationReferenceColumns: readonly DataTableColumn<TerminationReference>[] =
  [
    {
      key: "name",
      header: "Titik / aset",
      rowHeader: true,
      render: (row) => row.name,
    },
    {
      key: "location",
      header: "Koordinat",
      className: "text-nowrap",
      render: (row) => row.location,
    },
    {
      key: "detail",
      header: "Keterangan",
      render: (row) => row.detail || "—",
    },
  ];

function getTerminationReferences(plan: TerminationPlan) {
  const references: TerminationReference[] = [];
  const seen = new Set<string>();
  const add = (reference: TerminationReference) => {
    const key = `${reference.name}:${reference.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      references.push(reference);
    }
  };

  plan.points.forEach((point, index) => {
    add({
      id: `point-${index}-${point.kind}`,
      name: `Titik rencana ${String(index + 1).padStart(2, "0")}`,
      location: `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`,
      detail: point.kind,
    });
  });

  (plan.deviceCandidates ?? [])
    .filter((point) => point.kind !== "Tiang")
    .forEach((point, index) => {
      add({
        id: `device-${index}-${point.kind}`,
        name: candidateName(point, index),
        location: `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`,
        detail: point.basis === "PLANNING" ? "" : point.reason,
      });
    });

  (plan.routeEvidence ?? []).forEach((point) => {
    add({
      id: `asset-${point.id}`,
      name: point.name,
      location: `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`,
      detail: `${point.type}, ${Math.round(point.distanceToRouteMeters)} m dari jalur, ${point.recordedCables} kabel tercatat`,
    });
  });

  (plan.connectionCandidates ?? []).forEach((point, index) => {
    add({
      id: `connection-${point.cableId}-${index}`,
      name: point.cableName,
      location: `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`,
      detail: `${point.recommendedKind ? `Potensi ${point.recommendedKind}` : "Jenis terminasi belum ditentukan"}, ${formatDistance(point.distanceMeters)} dari jalur`,
    });
  });

  return references;
}

const labels: Record<string, string> = {
  WAITING: "Menunggu survei",
  IN_PROGRESS: "Dalam survei",
  REVIEW: "Menunggu verifikasi",
  VERIFIED: "Terverifikasi",
  REVISION: "Perlu revisi",
};
function SurveyStatusTag({ status }: { status: string }) {
  return (
    <AtlasTag className={status === "VERIFIED" ? "is-verified" : ""}>
      {labels[status] ?? status}
    </AtlasTag>
  );
}
const fields = [
  ["connection", "Titik sambungan aktual"],
  ["route", "Jalur kabel aktual"],
  ["length", "Panjang aktual (meter)"],
  ["capacity", "Hasil pemeriksaan kapasitas / core"],
  ["evidence", "Referensi bukti survei (tautan / nomor dokumen)"],
  ["notes", "Catatan / alasan revisi"],
];
function restoreTextFindings(findings: Record<string, string>) {
  const restored = { ...findings };
  try {
    const route = JSON.parse(findings.route ?? "") as Record<string, unknown>;
    if (route.version === "1" || route.version === 1) {
      restored.route = [route.type, route.description]
        .filter(Boolean)
        .join("\n");
    }
  } catch {
    // Keep findings saved before the structured form as they are.
  }
  try {
    const capacity = JSON.parse(findings.capacity ?? "") as Record<
      string,
      unknown
    >;
    if (capacity.version === "1" || capacity.version === 1) {
      const total = Number(capacity.total);
      const used = Number(capacity.used);
      const booked = Number(capacity.booked);
      const available =
        [total, used, booked].every(Number.isFinite) &&
        [capacity.total, capacity.used, capacity.booked].every(Boolean)
          ? `Tersedia: ${total - used - booked} core`
          : "";
      restored.capacity = [
        capacity.total && `Total: ${capacity.total} core`,
        capacity.used && `Terpakai: ${capacity.used} core`,
        capacity.booked && `Dipesan: ${capacity.booked} core`,
        available,
        capacity.core && `Core sambungan: ${capacity.core}`,
        capacity.notes,
      ]
        .filter(Boolean)
        .join("\n");
    }
  } catch {
    // Keep findings saved before the structured form as they are.
  }
  return restored;
}

export function SurveysPage() {
  const client = useQueryClient();
  const [filter, setFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [selected, setSelected] = useState<Survey | null>(null);
  const [formScrollRequest, setFormScrollRequest] = useState(0);
  const findingsHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const heading = findingsHeading.current;
    if (!formScrollRequest || !heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [formScrollRequest]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [imageError, setImageError] = useState("");
  const [readingImage, setReadingImage] = useState(false);
  const [confirmedOcrLocation, setConfirmedOcrLocation] = useState(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const imageReadId = useRef(0);
  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => api<{ id: string; role: string }>("/me"),
  });
  const surveys = useQuery({
    queryKey: ["surveys"],
    queryFn: () => api<Survey[]>("/surveys"),
  });
  const filtered = (surveys.data ?? []).filter(
    (s) => filter === "ALL" || s.status === filter
  );
  const currentPage = Math.min(
    page,
    Math.max(1, Math.ceil(filtered.length / pageSize))
  );
  const visible = filtered.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );
  const terminationPlan = selected?.analysis.terminationPlan;
  const terminationReferences = terminationPlan
    ? getTerminationReferences(terminationPlan)
    : [];
  const hasSimulatedOdp = terminationPlan?.deviceCandidates?.some(
    (point) => point.kind === "ODP" && point.basis === "PLANNING"
  );
  const refresh = () => client.invalidateQueries({ queryKey: ["surveys"] });
  const openSurvey = (survey: Survey) => {
    imageReadId.current++;
    setImageError("");
    setReadingImage(false);
    setConfirmedOcrLocation(
      survey.findings?.imageLocationSource === "OCR"
    );
    setIsDraggingImage(false);
    setImageFile(null);
    setSelected(survey);
    setForm(restoreTextFindings(survey.findings ?? {}));
    update.reset();
  };
  const chooseImage = (file?: File) => {
    if (!file) {
      return;
    }
    const readId = ++imageReadId.current;
    setImageError("");
    setReadingImage(false);
    setConfirmedOcrLocation(false);
    setImageFile(null);
    setForm((current) => ({
      ...current,
      image: "",
      imageLatitude: "",
      imageLongitude: "",
      imageLocationSource: "",
    }));
    if (
      !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
      file.size > 2 * 1024 * 1024
    ) {
      setImageError(
        "Pilih gambar JPG, PNG, atau WebP dengan ukuran maksimal 2 MB."
      );
      return;
    }

    setImageFile(file);
    const reader = new FileReader();
    setReadingImage(true);
    reader.onload = async () => {
      const location = await gps(file).catch(() => undefined);
      if (readId !== imageReadId.current) {
        return;
      }
      if (typeof reader.result !== "string") {
        setImageError("Gambar tidak dapat dibaca.");
        setReadingImage(false);
        return;
      }
      if (
        location &&
        Number.isFinite(location.latitude) &&
        Number.isFinite(location.longitude) &&
        Math.abs(location.latitude) <= 90 &&
        Math.abs(location.longitude) <= 180
      ) {
        setForm((current) => ({
          ...current,
          image: reader.result as string,
          imageLatitude: String(location.latitude),
          imageLongitude: String(location.longitude),
          imageLocationSource: "EXIF",
        }));
      } else {
        try {
          const coordinates = await readPhotoCoordinates(file);
          if (readId !== imageReadId.current) {
            return;
          }
          if (!coordinates) {
            setImageError(
              "OCR belum membaca koordinat dengan keyakinan minimal 85%. Gunakan foto dengan teks koordinat yang lebih jelas."
            );
          } else {
            setForm((current) => ({
              ...current,
              image: reader.result as string,
              imageLatitude: String(coordinates.latitude),
              imageLongitude: String(coordinates.longitude),
              imageLocationSource: "OCR",
            }));
          }
          setConfirmedOcrLocation(false);
        } catch (error) {
          console.error("Survey photo OCR failed:", error);
          if (readId === imageReadId.current) {
            setImageError(
              "OCR gagal dijalankan. Klik Coba lagi untuk mengulang proses."
            );
          }
        }
      }
      if (readId === imageReadId.current) {
        setReadingImage(false);
      }
    };
    reader.onerror = () => {
      if (readId === imageReadId.current) {
        setImageError("Gambar tidak dapat dibaca.");
        setReadingImage(false);
      }
    };
    reader.readAsDataURL(file);
  };
  const update = useMutation({
    meta: { successNotice: "Perubahan survei berhasil disimpan.", errorNotice: "Tindakan gagal diproses." },

    mutationFn: ({
      survey,
      status,
      findings,
      imageLocationConfirmed,
    }: SurveyChange) =>
      api("/surveys/" + survey.id, {
        method: "PATCH",
        data: { ...findings, imageLocationConfirmed, status },
      }),
    onSuccess: async (_result, change) => {
      if (change.status === "IN_PROGRESS") {
        setSelected({ ...change.survey, status: change.status });
        setForm(restoreTextFindings(change.findings));
      } else {
        setSelected(null);
      }
      await refresh();
    },
  });
  return (
    <>
      <PageHeader
        subtitle="Tindak lanjuti hasil analisis tunggal dan massal per alamat."
        title="Survei & Verifikasi"
      />
      <Card
        className="panel-card"
        title="Daftar survei"
        extra={
          <Select
            aria-label="Filter status survei"
            className="survey-status-filter"
            onChange={(e) => {
              setFilter(e);
              setPage(1);
            }}
            value={filter}
            options={[
              { value: "ALL", label: "Semua status" },
              ...Object.entries(labels).map(([value, label]) => ({ value, label })),
            ]}
          />
        }
      >
        {surveys.isPending ? (
          <div className="py-5 text-center"><Spin /> <span className="ms-2">Memuat survei...</span></div>
        ) : surveys.isError ? (
          <Alert showIcon type="error" message="Survei gagal dimuat." />
        ) : (
          <DataTable
            columns={[
              {
                key: "address",
                header: "Alamat / sumber",
                rowHeader: true,
                render: (survey: Survey) => (
                  <>
                    {survey.address}
                    <small className="d-block text-secondary">
                      {survey.analysis.latitude.toFixed(6)},{" "}
                      {survey.analysis.longitude.toFixed(6)}
                    </small>
                    <small className="d-block text-secondary fw-normal">
                      {survey.row_number
                        ? `Massal, Baris ${survey.row_number}`
                        : "Tunggal"}, {survey.requester}
                    </small>
                  </>
                ),
              },
              {
                key: "network",
                header: "Jaringan",
                render: (survey: Survey) =>
                  survey.analysis.network?.name ?? "—",
              },
              {
                key: "status",
                header: "Status",
                render: (survey: Survey) => (
                  <SurveyStatusTag status={survey.status} />
                ),
              },
              {
                key: "action",
                header: "Aksi",
                className: "text-nowrap",
                render: (survey: Survey) => {
                  const draft = me.data?.id === survey.requested_by ? verifiedSurveyBookingDraft(survey) : null;
                  return survey.status === "WAITING" ||
                  survey.status === "REVISION" ? (
                    <Button
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate({
                          survey,
                          status: "IN_PROGRESS",
                          findings: survey.findings ?? {},
                        })
                      }
                      size="small"
                    >
                      {survey.status === "WAITING"
                        ? "Mulai survei"
                        : "Perbaiki survei"}
                    </Button>
                  ) : (
                    <div className="d-flex flex-wrap gap-2">
                    <Button
                      onClick={() => {
                        openSurvey(survey);
                        if (
                          survey.status === "IN_PROGRESS" ||
                          (survey.status === "REVIEW" && me.data?.role === "ADMIN")
                        ) {
                          setFormScrollRequest((request) => request + 1);
                        }
                      }}
                      size="small"
                    >
                      {survey.status === "IN_PROGRESS"
                        ? "Isi survei"
                        : survey.status === "REVIEW" &&
                            me.data?.role === "ADMIN"
                          ? "Verifikasi hasil"
                          : "Lihat hasil"}
                    </Button>
                    {draft && (
                      <Button type="primary" size="small" onClick={() => prepareAnalysisBookings([draft])}>
                        Siapkan booking
                      </Button>
                    )}
                    </div>
                  );
                },
              },
            ]}
            emptyState={
              filter === "ALL" ? (
                "Belum ada survei."
              ) : (
                <div className="d-flex flex-wrap align-items-center justify-content-center gap-2">
                  <span>Tidak ada survei dengan status: {labels[filter]}.</span>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => setFilter("ALL")}
                  >
                    Tampilkan semua
                  </Button>
                </div>
              )
            }
            label="Daftar survei"
            pagination={false}
            rowKey={(survey: Survey) => survey.id}
            rows={visible}
          />
        )}
        {!(surveys.isPending || surveys.isError) && (
          <TablePagination
            label="survei"
            onPageChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            page={currentPage}
            pageSize={pageSize}
            total={filtered.length}
          />
        )}
        {update.error && !selected && (
          <Alert className="mt-3" showIcon type="error" message={update.error.message} />
        )}
      </Card>
      {selected && (
        <Card
          className="panel-card mt-3"
          title={selected.address}
          extra={<div className="survey-detail-actions"><SurveyStatusTag status={selected.status} /> <Button size="small" onClick={() => setSelected(null)}>Tutup</Button></div>}
        >
          <div className="mb-3">
            {selected.verified_at ? new Date(selected.verified_at).toLocaleString("id-ID") : null}
          </div>
            <p>
              Jaringan hasil analisis: <b>{selected.analysis.network?.name}</b>
            </p>
            {Number.isFinite(selected.analysis.latitude) &&
              Number.isFinite(selected.analysis.longitude) && (
                <div className="mb-4">
                  <NearestNetworkMap
                    key={selected.id}
                    result={selected.analysis}
                    streetViewUrl={`https://www.google.com/maps/@?${new URLSearchParams(
                      {
                        api: "1",
                        map_action: "pano",
                        viewpoint: `${selected.analysis.latitude},${selected.analysis.longitude}`,
                      }
                    )}`}
                  />
                </div>
              )}
            {terminationPlan && (
              <section
                aria-labelledby="survey-termination-plan-title"
                className="survey-termination-plan"
              >
                <header className="survey-termination-plan-heading">
                  <h4 id="survey-termination-plan-title">
                    Rencana terminasi dan kabel
                  </h4>
                  <AtlasTag className="is-pending">Belum menjadi aset</AtlasTag>
                </header>
                {terminationReferences.length > 0 && (
                  <AntDisclosure className="survey-termination-references" title={`Rincian titik dan aset (${terminationReferences.length})`}>
                    {hasSimulatedOdp && (
                      <p className="survey-termination-note">
                        Titik simulasi ODP mengikuti pola jarak pada data KMZ;
                        bukan jumlah pemasangan yang ditetapkan.
                      </p>
                    )}
                    <DataTable
                      columns={terminationReferenceColumns}
                      density="compact"
                      label="Rincian titik dan aset rencana"
                      rows={terminationReferences}
                      rowKey={(row) => row.id}
                    />
                  </AntDisclosure>
                )}
                {(terminationPlan.routeEvidenceIncomplete ||
                  terminationPlan.connectionCandidatesIncomplete) && (
                  <p className="survey-termination-note">
                    Sebagian aset atau ujung kabel belum tercakup dalam data
                    analisis.
                  </p>
                )}
              </section>
            )}
            {selected.analysis.proposal && (
              <Alert type="warning" showIcon message={<>Usulan {selected.analysis.proposal.kind} pelanggan, kabel{" "}
                {selected.analysis.proposal.cores === null
                  ? "core belum ditentukan"
                  : `${selected.analysis.proposal.cores} core`}, lokasi {selected.analysis.proposal.latitude},{" "}
                {selected.analysis.proposal.longitude}. Rencana belum menjadi
                aset aktif.</>} />
            )}
            <h4 className="h6 mb-3" ref={findingsHeading} tabIndex={-1}>Hasil pemeriksaan lapangan</h4>
            <div className="row g-3">
              {fields.map(([key, label]) => (
                <label className="col-md-6 form-label" key={key}>
                  {label}
                  {key === "length" ? (
                    <Input
                      className="mt-1"
                      type="number"
                      min="0"
                      step="any"
                      inputMode="decimal"
                      value={form[key] ?? ""}
                      readOnly={
                        selected.status === "VERIFIED" ||
                        (selected.status === "REVIEW" &&
                          me.data?.role !== "ADMIN")
                      }
                      onChange={(event) =>
                        setForm({ ...form, [key]: event.target.value })
                      }
                    />
                  ) : key === "evidence" ? (
                    <Input
                      className="mt-1"
                      value={form[key] ?? ""}
                      readOnly={
                        selected.status === "VERIFIED" ||
                        (selected.status === "REVIEW" &&
                          me.data?.role !== "ADMIN")
                      }
                      onChange={(event) =>
                        setForm({ ...form, [key]: event.target.value })
                      }
                    />
                  ) : (
                    <Input.TextArea
                      className="mt-1"
                      maxLength={2000}
                      onChange={(event) =>
                        setForm({ ...form, [key]: event.target.value })
                      }
                      readOnly={
                        selected.status === "VERIFIED" ||
                        (selected.status === "REVIEW" &&
                          me.data?.role !== "ADMIN")
                      }
                      rows={3}
                      value={form[key] ?? ""}
                    />
                  )}
                </label>
              ))}
            </div>{" "}
            <div className="mt-4">
              {selected.status === "IN_PROGRESS" && (
                <>
                  <input
                    accept="image/jpeg,image/png,image/webp"
                    aria-describedby="survey-image-help"
                    aria-label="Pilih foto bukti survei"
                    className="file-upload-input"
                    id="survey-image"
                    onChange={(event) => {
                      chooseImage(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                    ref={imageInput}
                    type="file"
                  />
                  {/* biome-ignore lint/a11y/noStaticElementInteractions: the drop zone has a keyboard-accessible file picker button */}
                  {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the drop zone has a keyboard-accessible file picker button */}
                  <div
                    className={`file-upload-zone survey-image-upload${isDraggingImage ? " is-dragging" : ""}${readingImage ? " is-uploading" : ""}`}
                    onDragEnter={(event) => {
                      event.preventDefault();
                      setIsDraggingImage(true);
                    }}
                    onDragLeave={(event) => {
                      if (
                        !event.currentTarget.contains(
                          event.relatedTarget as Node | null
                        )
                      ) {
                        setIsDraggingImage(false);
                      }
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      setIsDraggingImage(false);
                      if (event.dataTransfer.files.length > 1) {
                        setImageError(
                          "Pilih satu foto setiap kali mengunggah."
                        );
                        return;
                      }
                      chooseImage(event.dataTransfer.files[0]);
                    }}
                  >
                    <div aria-hidden="true" className="file-upload-icon">
                      <i className="bi bi-file-earmark-image" />
                    </div>
                    <div className="file-upload-copy">
                      <strong>
                        {isDraggingImage
                          ? "Lepaskan foto untuk diperiksa"
                          : readingImage
                            ? "Memeriksa foto dan koordinat GPS…"
                            : form.image
                              ? "Foto bukti survei siap"
                              : "Unggah foto bukti survei"}
                      </strong>
                      <span id="survey-image-help">
                        JPG, PNG, atau WebP, maksimal 2 MB. GPS EXIF atau
                        koordinat desimal / DMS yang terbaca di foto diperlukan.
                      </span>
                      {(imageFile || form.image) && (
                        <span
                          className="file-upload-selected"
                          title={
                            imageFile?.name ?? "Foto bukti survei tersimpan"
                          }
                        >
                          <i
                            aria-hidden="true"
                            className="bi bi-file-earmark-check"
                          />
                          <b>
                            {imageFile?.name ?? "Foto bukti survei tersimpan"}
                          </b>
                          {imageFile && (
                            <span>{(imageFile.size / 1024).toFixed(1)} KB</span>
                          )}
                        </span>
                      )}
                    </div>
                    <Button
                      className="file-upload-button"
                      disabled={readingImage}
                      onClick={() => imageInput.current?.click()}
                    >
                      <i aria-hidden="true" className="bi bi-upload atlas-secondary-action-icon" />
                      {form.image ? "Pilih foto lain" : "Pilih foto"}
                    </Button>
                    <span className="file-upload-drop-hint">
                      atau seret foto ke sini
                    </span>
                  </div>
                  <div
                    aria-live="polite"
                    className="file-upload-feedback"
                    role="status"
                  >
                    {readingImage && (
                      <>
                        <Spin size="small" />
                        <span>Memeriksa foto dan koordinat GPS…</span>
                      </>
                    )}
                  </div>
                </>
              )}
              {imageError && (
                <>
                  <Alert className="mt-2" showIcon type="error" message={imageError} />
                  {imageFile && (
                    <Button
                      className="mt-2"
                      size="small"
                      onClick={() => chooseImage(imageFile)}
                    >
                      Coba lagi
                    </Button>
                  )}
                </>
              )}
              {form.image && (
                <div className="survey-image-preview mt-3">
                  <a
                    aria-label="Buka foto bukti survei ukuran penuh"
                    className="survey-image-preview-link"
                    href={form.image}
                    rel="noreferrer"
                    target="_blank"
                  >
                    {/* biome-ignore lint/correctness/useImageSize: foto survei memiliki rasio yang berbeda */}
                    <img alt="Bukti survei" src={form.image} />
                  </a>
                  <div className="survey-image-preview-details">
                    <strong>Foto bukti survei</strong>
                    {form.imageLatitude && form.imageLongitude ? (
                      <span className="survey-image-gps">
                        <i aria-hidden="true" className="bi bi-geo-alt-fill" />
                        {form.imageLocationSource === "OCR"
                          ? "Koordinat terbaca dari teks foto (OCR)"
                          : "Koordinat GPS terbaca dari metadata foto"}
                      </span>
                    ) : (
                      <span className="text-secondary">
                        Koordinat foto tidak tersedia.
                      </span>
                    )}
                    {form.imageLatitude && form.imageLongitude && (
                      <span className="survey-image-coordinates">
                        {form.imageLatitude}, {form.imageLongitude}
                      </span>
                    )}
                    {form.imageLocationSource === "OCR" &&
                      selected.status === "IN_PROGRESS" && (
                        <div className="mt-3">
                          <Checkbox className="mt-2" checked={confirmedOcrLocation} onChange={(event) => setConfirmedOcrLocation(event.target.checked)}>
                            Saya sudah memeriksa koordinat yang dibaca sistem.
                          </Checkbox>
                          <small className="text-secondary">
                            Koordinat OCR tidak dapat diedit. Sistem hanya
                            menerima hasil dengan skor pembacaan minimal 85%.
                          </small>
                        </div>
                      )}
                    {selected.status === "IN_PROGRESS" && (
                      <Button
                        className="mt-2"
                        danger
                        size="small"
                        onClick={() => {
                          imageReadId.current++;
                          setReadingImage(false);
                          setImageFile(null);
                          setImageError("");
                          setForm((current) => ({
                            ...current,
                            image: "",
                            imageLatitude: "",
                            imageLongitude: "",
                            imageLocationSource: "",
                          }));
                          setConfirmedOcrLocation(false);
                        }}
                      >
                        Hapus gambar
                      </Button>
                    )}
                  </div>
                </div>
              )}
              {!form.image && selected.status !== "IN_PROGRESS" && (
                <p className="text-secondary">Tidak ada gambar.</p>
              )}
            </div>
            <div className="d-flex mt-3 gap-2">
              {selected.status === "IN_PROGRESS" && (
                <Button
                  disabled={update.isPending || readingImage || (form.imageLocationSource === "OCR" && !confirmedOcrLocation)}
                  onClick={() => update.mutate({ survey: selected, status: "IN_PROGRESS", findings: form, imageLocationConfirmed: form.imageLocationSource !== "OCR" || confirmedOcrLocation })}
                >
                  Simpan draf
                </Button>
              )}
              {selected.status === "IN_PROGRESS" && (
                <Button
                  disabled={
                    update.isPending ||
                    readingImage ||
                    (form.imageLocationSource === "OCR" &&
                      !confirmedOcrLocation)
                  }
                  onClick={() =>
                    update.mutate({
                      survey: selected,
                      status: "REVIEW",
                      findings: form,
                      imageLocationConfirmed:
                        form.imageLocationSource !== "OCR" ||
                        confirmedOcrLocation,
                    })
                  }
                >
                  Kirim hasil untuk verifikasi
                </Button>
              )}
              {selected.status === "REVIEW" && me.data?.role === "ADMIN" && (
                <>
                  <Button
                    type="primary"
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate({
                        survey: selected,
                        status: "VERIFIED",
                        findings: form,
                      })
                    }
                  >
                    Verifikasi hasil survei
                  </Button>
                  <Button
                    danger
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate({
                        survey: selected,
                        status: "REVISION",
                        findings: form,
                      })
                    }
                  >
                    Minta revisi
                  </Button>
                </>
              )}
            </div>
            {update.error && (
              <p className="text-danger mt-2">{update.error.message}</p>
            )}
        </Card>
      )}
    </>
  );
}
