import { prepareAnalysisBookings, segmentBookingDraft, type AnalysisBookingDraft } from "../core-booking/analysisBookingDraft";
import { notify } from "../../components/Snackbar";
import { formatDistance } from "../../lib/format";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import ExcelJS from "exceljs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataTable, type DataTableColumn } from "../../components/DataTable";
import { PageHeader } from "../../components/PageHeader";
import { TablePagination } from "../../components/TablePagination";
import { api, postJson } from "../../lib/api";
import { confirmAction } from "../../lib/dialogs";
import { bulkJobStatusLabel } from "./bulkJobStatus";
import {
  NearestNetworkMap,
  NetworkLocationsMap,
  type NetworkRouteOption,
  type NetworkSearchResult,
  resultForRoute,
} from "./NearestNetworkMap";
import { NetworkCapacityDetail } from "./NetworkCapacityDetail";
import { useAnalysisSurveys } from "./SurveyBookingAction";
import { SubmitSurveyButton } from "./SubmitSurveyButton";
import { TerminationDetail } from "./TerminationDetail";

type AnalysisRow = {
  row: number;
  address: string;
  latitude?: number | null;
  longitude?: number | null;
  network?: NetworkSearchResult["network"];
  distanceMeters?: number | null;
  status: string;
  message?: string;
  result?: NetworkSearchResult | null;
};
type BulkJob = {
  jobId: string;
  historyId: string;
  fileName: string;
  status: string;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  cancelRequested: boolean;
};
function rowReviewReason(row: AnalysisRow) {
  if (["OK", "QUEUED", "PROCESSING", "CANCELLED"].includes(row.status)) {
    return "";
  }
  if (row.status === "NETWORK_NOT_FOUND" && row.result?.searchRadiusMeters != null) {
    return `Jaringan tidak ditemukan dalam radius ${row.result.searchRadiusMeters} m.`;
  }
  if (row.message && row.message !== row.status) {
    return row.message;
  }
  if (row.status === "NETWORK_NOT_FOUND") {
    return "Jaringan tidak ditemukan dalam radius 1 km.";
  }
  if (row.status === "ROUTING_UNAVAILABLE") {
    return "Jaringan ditemukan, tetapi rute jalan belum tersedia.";
  }
  return "Periksa kembali alamat atau koordinat pada file.";
}
function rowActionGuidance(row: AnalysisRow) {
  if (["ERROR", "ANALYSIS_FAILED"].includes(row.status)) {
    return "Perbaiki alamat atau koordinat di file Excel, lalu unggah ulang.";
  }
  if (row.status === "NETWORK_NOT_FOUND") {
    return row.result?.expansionAvailable
      ? "Jaringan belum ditemukan. Coba perluas pencarian hingga 2 km."
      : "Jaringan belum ditemukan. Periksa kembali titik lokasi.";
  }
  if (row.status === "ROUTING_UNAVAILABLE") {
    return "Rute jalan belum tersedia. Periksa titik lokasi sebelum mengajukan survei.";
  }
  if (["QUEUED", "PROCESSING"].includes(row.status)) {
    return "Tunggu analisis lokasi selesai.";
  }
  if (row.status === "CANCELLED") {
    return "Baris ini belum dianalisis. Unggah ulang file untuk memprosesnya.";
  }
  if (row.status === "OK") {
    return "Rencana terminasi belum tersedia. Unggah ulang file untuk memperbarui hasil.";
  }
  return "Periksa alamat atau koordinat pada file Excel sebelum mengajukan survei.";
}
function downloadWorkbook(workbook: ExcelJS.Workbook, name: string) {
  void workbook.xlsx.writeBuffer().catch((error) => {
    notify(error instanceof Error ? error.message : "File Excel gagal disiapkan.", "error");
    return null;
  }).then((buffer) => {
    if (buffer === null) return;
    const url = URL.createObjectURL(
      new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    notify("File Excel siap diunduh.");
    URL.revokeObjectURL(url);
  });
}
export function BulkAnalysisPage() {
  const surveys = useAnalysisSurveys();
  const input = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const selectedDetail = useRef<HTMLElement>(null);
  const [jobId, setJobId] = useState(
    () => new URLSearchParams(window.location.search).get("jobId") ?? ""
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(5);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [bookingSelection, setBookingSelection] = useState<{ jobId: string; rows: Record<number, AnalysisBookingDraft> }>({ jobId, rows: {} });
  const bookingDrafts = bookingSelection.jobId === jobId ? Object.values(bookingSelection.rows).filter((draft) => surveys.isSuccess && surveys.data.some((survey) => survey.history_id === draft.source?.historyId && survey.row_number === draft.source?.rowNumber && survey.status === "VERIFIED")) : [];
  const [selectedRowNumber, setSelectedRowNumber] = useState<number | null>(
    null
  );
  const [selectedRouteId, setSelectedRouteId] =
    useState<NetworkRouteOption["id"]>("A");
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [expanding, setExpanding] = useState<number | null>(null);
  const [error, setError] = useState("");
  const queryClient = useQueryClient();
  const jobQuery = useQuery({
    queryKey: ["bulk-job", jobId],
    queryFn: () => api<BulkJob>("/analysis/bulk/jobs/" + jobId),
    enabled: Boolean(jobId),
    refetchInterval: (q) =>
      ["COMPLETED", "COMPLETED_WITH_ERRORS", "CANCELLED", "FAILED"].includes(
        q.state.data?.status ?? ""
      )
        ? false
        : 1500,
  });
  const activeJob = ![
    "COMPLETED",
    "COMPLETED_WITH_ERRORS",
    "CANCELLED",
    "FAILED",
  ].includes(jobQuery.data?.status ?? "");
  const pageQuery = useQuery({
    queryKey: ["bulk-job-rows", jobId, page, pageSize, search, statusFilter],
    queryFn: () =>
      api<{ rows: AnalysisRow[]; total: number }>(
        "/analysis/bulk/jobs/" +
          jobId +
          "/rows?page=" +
          page +
          "&pageSize=" + pageSize + "&search=" +
          encodeURIComponent(search) +
          "&status=" +
          encodeURIComponent(statusFilter)
      ),
    enabled: Boolean(jobId),
    refetchInterval: activeJob ? 2000 : false,
  });
  useEffect(() => {
    if (jobId && !activeJob) {
      void queryClient.invalidateQueries({
        queryKey: ["bulk-job-rows", jobId],
      });
    }
  }, [jobId, activeJob, queryClient]);
  const mapQuery = useQuery({
    queryKey: ["bulk-job-map-points", jobId],
    queryFn: () =>
      api<{ row: number; latitude: number; longitude: number }[]>(
        "/analysis/bulk/jobs/" + jobId + "/map-points"
      ),
    enabled: Boolean(jobId),
    refetchInterval: activeJob ? 5000 : false,
  });
  const selectResultRow = useCallback((row: number) => {
    setSelectedRowNumber(row);
    setSelectedRouteId("A");
  }, []);
  const selectMapRow = useCallback(
    (row: number) => {
      selectResultRow(row);
      setPage(Math.floor((row - 1) / 50) + 1);
      setSearch("");
      setStatusFilter("");
    },
    [selectResultRow]
  );
  const job = jobQuery.data;
  const rows = pageQuery.data?.rows ?? [];
  const selectedRow = rows.find((row) => row.row === selectedRowNumber);
  const selectedRowResult = useMemo(
    () =>
      selectedRow?.result
        ? resultForRoute(selectedRow.result, selectedRouteId)
        : null,
    [selectedRow?.result, selectedRouteId]
  );
  const selectedRowBookingDraft = selectedRow && selectedRowResult
    ? segmentBookingDraft(
        selectedRow.address,
        selectedRowResult.network,
        selectedRowResult.terminationPlan?.sourceCable?.id,
        selectedRowResult.terminations?.points,
        selectedRowResult.terminationPlan?.cables
      )
    : null;
  const clearCurrentJob = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("jobId");
    window.history.replaceState(window.history.state, "", url);
    setJobId("");
    setPage(1);
    setSearch("");
    setStatusFilter("");
    setSelectedRowNumber(null);
    setSelectedRouteId("A");
    setError("");
    setSelectedFile(null);
    if (input.current) {
      input.current.value = "";
    }
  };
  const processFile = async (file?: File) => {
    if (!file) {
      return;
    }
    setError("");
    setLoading(true);
    try {
      if (!/\.xlsx$/iu.test(file.name)) {
        throw new Error("Format file belum didukung. Pilih file Excel .xlsx.");
      }
      if (file.size === 0) {
        throw new Error(
          "File kosong. Pilih file Excel yang berisi data lokasi."
        );
      }
      if (file.size > 15 * 1024 * 1024) {
        throw new Error(
          "Ukuran file melebihi 15 MB. Pilih file yang lebih kecil."
        );
      }
      const form = new FormData();
      form.append("file", file);
      const result = await api<BulkJob>("/analysis/bulk/jobs", {
        method: "POST",
        data: form,
      });
      const url = new URL(window.location.href);
      url.searchParams.set("jobId", result.jobId);
      window.history.replaceState(window.history.state, "", url);
      setJobId(result.jobId);
      setSearch("");
      setStatusFilter("");
      setPage(1);
      setSelectedRowNumber(null);
      notify("File Excel diterima untuk analisis.");
      await queryClient.invalidateQueries({ queryKey: ["analysis-history"] });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Unggah gagal.";
      setError(message);
      notify(message, "error");
    } finally {
      setLoading(false);
    }
  };
  const chooseFile = (file?: File) => {
    if (!file) {
      return;
    }
    setSelectedFile(file);
    setError("");
    if (input.current) {
      input.current.value = "";
    }
    void processFile(file);
  };
  const fileSizeLabel = (size: number) =>
    size < 1024
      ? `${size} byte`
      : size < 1024 * 1024
        ? `${Math.max(1, Math.round(size / 1024))} KB`
        : `${(size / (1024 * 1024)).toFixed(1)} MB`;
  const showRowsNeedingReview = () => {
    setSearch("");
    setStatusFilter("ERROR");
    setPage(1);
    setSelectedRowNumber(null);
    requestAnimationFrame(() =>
      resultsRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    );
  };
  const expand = async (row: AnalysisRow) => {
    if (
      !(await confirmAction(
        "Perluas pencarian jaringan atau terminasi hingga 2 km untuk lokasi ini?"
      ))
    ) {
      return;
    }
    setExpanding(row.row);
    setError("");
    try {
      await api(
        "/analysis/bulk/jobs/" + jobId + "/rows/" + row.row + "/expand",
        postJson({ confirmed: true })
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["bulk-job-rows", jobId] }),
        queryClient.invalidateQueries({ queryKey: ["bulk-job", jobId] }),
      ]);
      notify("Pencarian jaringan berhasil diperluas.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Perluasan gagal.";
      setError(message);
      notify(message, "error");
    } finally {
      setExpanding(null);
    }
  };
  const download = async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Hasil Analisis");
    sheet.addRow([
      "Alamat",
      "Latitude",
      "Longitude",
      "Nearest Network",
      "Estimasi Panjang Kabel via Jalan Mobil (m)",
      "Status",
      "Pesan",
    ]);
    if (jobId) {
      for (
        let current = 1;
        current <= Math.ceil((job?.total ?? 0) / 100);
        current++
      ) {
        const result = await api<{ rows: AnalysisRow[] }>(
          `/analysis/bulk/jobs/${jobId}/rows?page=${current}&pageSize=100`
        );
        for (const row of result.rows) {
          sheet.addRow([
            row.address,
            row.latitude ?? "",
            row.longitude ?? "",
            row.network?.name ?? "",
            row.distanceMeters ?? "",
            row.status,
            row.message ?? "",
          ]);
        }
      }
    }
    downloadWorkbook(workbook, "ATLAS-hasil-analisis.xlsx");
  };
  const downloadTemplate = () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Lokasi");
    sheet.columns = [
      { header: "Alamat", key: "address", width: 34 },
      { header: "Provinsi", key: "province", width: 28 },
      { header: "Kabupaten/Kota", key: "city", width: 34 },
      { header: "Kecamatan", key: "district", width: 22 },
      { header: "Kelurahan/Desa", key: "village", width: 22 },
      { header: "Nomor Rumah", key: "number", width: 16 },
      { header: "Kode Pos", key: "postalCode", width: 14 },
      { header: "Latitude", key: "latitude", width: 14 },
      { header: "Longitude", key: "longitude", width: 14 },
    ];
    sheet.addRow([
      "Jl. Panjang Arteri Klp. Dua Raya",
      "Daerah Khusus Ibukota Jakarta",
      "Kota Administrasi Jakarta Barat",
      "Kebon Jeruk",
      "Kebon Jeruk",
      "5",
      "11530",
      "",
      "",
    ]);
    sheet.addRow([
      "Titik contoh Jakarta",
      "",
      "",
      "",
      "",
      "",
      "",
      -6.1754,
      106.8272,
    ]);
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = "A1:I1";
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF3454D1" },
    };
    const instructions = workbook.addWorksheet("Petunjuk");
    instructions.columns = [{ width: 30 }, { width: 100 }];
    instructions.addRows([
      ["PANDUAN TEMPLATE ANALISIS MASSAL"],
      [
        "Pilih salah satu metode",
        "Untuk setiap baris, isi alamat atau koordinat. Kolom Alamat boleh kosong jika memakai koordinat.",
      ],
      [
        "Metode alamat",
        "Isi Alamat, Provinsi, Kabupaten/Kota, dan Kecamatan. Kosongkan Latitude dan Longitude. Kelurahan/Desa, Nomor Rumah, dan Kode Pos opsional.",
      ],
      [
        "Metode koordinat",
        "Kosongkan Alamat dan kolom wilayah, lalu isi Latitude dan Longitude sekaligus. Jangan isi hanya salah satunya.",
      ],
      [
        "Jika keduanya diisi",
        "Jika alamat dan pasangan koordinat sama-sama diisi, sistem akan memakai koordinat.",
      ],
      [
        "Format koordinat",
        "Latitude antara -90 sampai 90; Longitude antara -180 sampai 180. Gunakan angka desimal.",
      ],
      [
        "Sebelum upload",
        "Ganti atau hapus dua baris contoh pada sheet Lokasi. Jangan ubah nama kolom di baris pertama.",
      ],
      ["Batas upload", "Maksimal 5.000 lokasi dan ukuran file 15 MB."],
    ]);
    instructions.getRow(1).font = {
      bold: true,
      size: 14,
      color: { argb: "FF3454D1" },
    };
    downloadWorkbook(workbook, "template-analisis-atlas.xlsx");
  };
  const columns: readonly DataTableColumn<AnalysisRow>[] = [
    {
      key: "row",
      header: "Baris",
      render: (row) => row.row,
      width: "64px",
    },
    {
      key: "location",
      header: "Lokasi",
      render: (row) => (
        <>
          <button
            className="btn btn-link p-0 text-start"
            onClick={(event) => {
              event.stopPropagation();
              selectResultRow(row.row);
            }}
            type="button"
          >
            {row.address}
          </button>
          <small className="d-block">
            {row.latitude ?? "—"}, {row.longitude ?? "—"}
          </small>
        </>
      ),
    },
    {
      key: "network",
      header: "Tujuan Rute A",
      render: (row) => row.network?.name ?? "—",
    },
    {
      key: "radius",
      header: "Radius pencarian",
      render: (row) =>
        formatDistance(
          row.result?.network?.searchRadiusMeters ??
            row.result?.searchRadiusMeters
        ),
      width: "130px",
    },
    {
      key: "distance",
      header: "Jarak Rute A",
      render: (row) => formatDistance(row.distanceMeters),
      width: "190px",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => {
        const reason = rowReviewReason(row);
        return (
          <>
            {reason ? (
              <span className="bulk-row-review-state">Perlu diperiksa</span>
            ) : (
              row.status
            )}
            {reason && (
              <small className="bulk-row-review-reason">{reason}</small>
            )}
          </>
        );
      },
      width: "190px",
    },
    {
      key: "actions",
      header: "Aksi",
      render: (row) => {
        const validCoordinates =
          Number.isFinite(row.latitude) &&
          Number.isFinite(row.longitude) &&
          Math.abs(row.latitude ?? Infinity) <= 90 &&
          Math.abs(row.longitude ?? Infinity) <= 180;
        const routeId = selectedRowNumber === row.row ? selectedRouteId : "A";
        const plan = row.result
          ? resultForRoute(row.result, routeId).terminationPlan
          : undefined;
        const draft = row.status === "OK" ? segmentBookingDraft(
          row.address, row.result?.network ?? row.network,
          row.result?.terminationPlan?.sourceCable?.id,
          row.result?.terminations?.points,
          row.result?.terminationPlan?.cables
        ) : null;
        const canSubmitSurvey =
          row.status === "OK" &&
          validCoordinates &&
          Boolean(plan) &&
          Boolean(jobQuery.data?.historyId);

        return (
          <div
            className="bulk-row-actions"
            onClick={(event) => event.stopPropagation()}
          >
            {draft && (
              <label className="d-flex align-items-center gap-2">
                <input className="form-check-input" type="checkbox"
                  disabled={!surveys.isSuccess || !surveys.data.some((survey) => survey.history_id === jobQuery.data?.historyId && survey.row_number === row.row && survey.status === "VERIFIED")}
                  checked={bookingSelection.jobId === jobId && Boolean(bookingSelection.rows[row.row])}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setBookingSelection((current) => {
                      const rows = current.jobId === jobId ? { ...current.rows } : {};
                      if (checked && jobQuery.data?.historyId) rows[row.row] = { ...draft, source: { historyId: jobQuery.data.historyId, rowNumber: row.row } };
                      else delete rows[row.row];
                      return { jobId, rows };
                    });
                  }}
                />
                Pilih untuk booking
              </label>
            )}
            {canSubmitSurvey && plan && jobQuery.data?.historyId ? (
              <SubmitSurveyButton
                compact
                historyId={jobQuery.data.historyId}
                latitude={row.latitude ?? undefined}
                longitude={row.longitude ?? undefined}
                plan={plan}
                planRequired
                rowNumber={row.row}
              />
            ) : (
              <small className="bulk-row-action-guidance">
                {rowActionGuidance(row)}
              </small>
            )}
            {(row.result?.expansionAvailable ||
              (row.result?.terminations?.points.length === 0 &&
                row.result.terminations.searchRadiusMeters === 1000)) && (
              <button
                className="btn btn-outline-primary btn-sm"
                disabled={expanding !== null}
                onClick={() => void expand(row)}
                type="button"
              >
                {expanding === row.row ? "Mencari…" : "Cari hingga 2 km"}
              </button>
            )}
          </div>
        );
      },
      width: "230px",
    },
  ];
  return (
    <>
      <PageHeader
        action={
          <button
            className="btn btn-outline-primary atlas-secondary-action"
            onClick={downloadTemplate}
            type="button"
          >
            <i aria-hidden="true" className="bi bi-download atlas-secondary-action-icon" />
            Unduh template
          </button>
        }
        subtitle="Cari jaringan terdekat: 500 m → 1 km. Perluasan ke 2 km memerlukan persetujuan per lokasi."
        title="Analisis massal"
      />
      <section className="card panel-card mb-4">
        <div className="card-body">
          <input
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-describedby="bulk-upload-help"
            aria-label="Pilih file Excel untuk analisis massal"
            className="bulk-upload-input"
            disabled={loading}
            onChange={(event) => chooseFile(event.target.files?.[0])}
            ref={input}
            type="file"
          />
          {/* biome-ignore lint/a11y/noStaticElementInteractions: mouse drop target; the file button inside is the keyboard path */}
          {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: mouse drop target; the file button inside is the keyboard path */}
          <div
            className={`bulk-upload-zone${isDraggingFile ? " is-dragging" : ""}${loading ? " is-uploading" : ""}`}
            onDragEnter={(event) => {
              event.preventDefault();
              if (!loading) {
                setIsDraggingFile(true);
              }
            }}
            onDragLeave={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null
                )
              ) {
                setIsDraggingFile(false);
              }
            }}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              setIsDraggingFile(false);
              if (loading) {
                return;
              }
              if (event.dataTransfer.files.length > 1) {
                setError("Pilih satu file Excel setiap kali mengunggah.");
                return;
              }
              chooseFile(event.dataTransfer.files[0]);
            }}
          >
            <div aria-hidden="true" className="bulk-upload-icon">
              <i className="bi bi-file-earmark-spreadsheet" />
            </div>
            <div className="bulk-upload-copy">
              <strong>
                {isDraggingFile
                  ? "Lepaskan file untuk mulai"
                  : "Unggah data lokasi"}
              </strong>
              <span id="bulk-upload-help">
                Pilih file Excel (.xlsx), maksimal 15 MB. Analisis langsung
                dimulai setelah file dipilih.
              </span>
              {selectedFile && (
                <span
                  className="bulk-upload-selected"
                  title={selectedFile.name}
                >
                  <i aria-hidden="true" className="bi bi-file-earmark-check" />
                  <b>{selectedFile.name}</b>
                  <span>{fileSizeLabel(selectedFile.size)}</span>
                </span>
              )}
            </div>
            <button
              className="btn btn-outline-primary atlas-secondary-action bulk-upload-button"
              disabled={loading}
              onClick={() => input.current?.click()}
              type="button"
            >
              {selectedFile ? "Pilih file lain" : "Pilih file Excel"}
            </button>
            <span className="bulk-upload-drop-hint">
              atau seret file ke sini
            </span>
          </div>
          <div
            aria-live="polite"
            className="bulk-upload-feedback"
            role="status"
          >
            {loading && (
              <>
                <span
                  aria-hidden="true"
                  className="spinner-border spinner-border-sm"
                />
                <span>
                  Mengunggah {selectedFile?.name ?? "file"} dan memulai
                  analisis…
                </span>
              </>
            )}
          </div>
          {jobId && (
            <div className="bulk-job-footer">
              <div className="bulk-job-summary">
                {job ? (
                  <>
                    <div className="bulk-job-titleline">
                      <strong title={job.fileName}>{job.fileName}</strong>
                      <span
                        className={`bulk-job-state${job.status === "COMPLETED" || job.status === "COMPLETED_WITH_ERRORS" ? " is-complete" : ""}`}
                      >
                        {job.status === "COMPLETED_WITH_ERRORS"
                          ? "Selesai"
                          : bulkJobStatusLabel(job.status)}
                      </span>
                    </div>
                    <span>
                      {job.processed} dari {job.total} lokasi
                    </span>
                    {job.failed > 0 && (
                      <button
                        className="bulk-job-review-link"
                        onClick={showRowsNeedingReview}
                        type="button"
                      >
                        {job.failed} perlu diperiksa
                        <i
                          aria-hidden="true"
                          className="bi bi-arrow-right-short"
                        />
                      </button>
                    )}
                  </>
                ) : (
                  <span>Memuat hasil analisis…</span>
                )}
              </div>
              <div className="bulk-job-actions">
                <button
                  className="btn btn-outline-secondary"
                  onClick={clearCurrentJob}
                  type="button"
                >
                  Bersihkan tampilan
                </button>
                {activeJob && (
                  <button
                    className="btn btn-outline-danger"
                    onClick={() =>
                      void api(
                        "/analysis/bulk/jobs/" + jobId + "/cancel",
                        postJson({})
                      )
                        .then(() =>
                          queryClient.invalidateQueries({
                            queryKey: ["bulk-job", jobId],
                          })
                        )
                        .catch((e) => setError(e.message))
                    }
                    type="button"
                  >
                    Batalkan pekerjaan
                  </button>
                )}
                {job && !activeJob && (
                  <button
                    className="btn btn-success"
                    onClick={() =>
                      void download().catch((e) => setError(e.message))
                    }
                    type="button"
                  >
                    Unduh hasil Excel
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
      {(error || jobQuery.isError || pageQuery.isError) && (
        <div className="alert alert-danger" role="alert">
          {error || jobQuery.error?.message || pageQuery.error?.message}
        </div>
      )}
      {jobId && (
        <section
          className="card panel-card bulk-analysis-results"
          ref={resultsRef}
        >
          <div className="card-header">
            <h3>Hasil pencarian jaringan</h3>
          </div>
          <div className="card-body">
            {Boolean(mapQuery.data?.length) && (
              <div className="mb-3">
                <NetworkLocationsMap
                  onSelect={selectMapRow}
                  points={mapQuery.data!}
                />
              </div>
            )}
            <div className="row g-2 mb-3">
              <div className="col-md">
                <input
                  className="form-control"
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Cari alamat"
                  value={search}
                />
              </div>
              <div className="col-md-4">
                <select
                  aria-label="Filter status"
                  className="form-select"
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  value={statusFilter}
                >
                  <option value="">Semua status</option>
                  <option value="OK">Jaringan dan rute ditemukan</option>
                  <option value="NETWORK_NOT_FOUND">
                    Jaringan belum ditemukan
                  </option>
                  <option value="ROUTING_UNAVAILABLE">
                    Rute belum tersedia
                  </option>
                  <option value="ERROR">Perlu diperiksa</option>
                  <option value="PROCESSING">Diproses</option>
                  <option value="QUEUED">Menunggu</option>
                </select>
              </div>
            </div>
            {bookingDrafts.length > 0 && (
              <div className="px-3 pb-3">
                <button className="btn btn-outline-primary" type="button" onClick={() => prepareAnalysisBookings(bookingDrafts)}>
                  Siapkan booking ({bookingDrafts.length})
                </button>
              </div>
            )}
            {selectedRow && (
              <div className="selected-location-bar" role="status">
                <span>
                  Lokasi dipilih: <strong>{selectedRow.address}</strong>
                </span>
                <button
                  className="btn btn-outline-primary"
                  type="button"
                  onClick={() => {
                    selectedDetail.current?.scrollIntoView({
                      behavior: "smooth",
                      block: "start",
                    });
                    selectedDetail.current?.focus({ preventScroll: true });
                  }}
                >
                  Lihat detail lokasi
                </button>
              </div>
            )}
            <DataTable
              columns={columns}
              density="compact"
              label="Hasil analisis massal"
              pagination={false}
              onRowClick={(row) => selectResultRow(row.row)}
              rowAriaLabel={(row) => `Buka detail lokasi ${row.address}`}
              rowClassName={(row) => {
                const classes: string[] = [];
                if (selectedRowNumber === row.row)
                  classes.push("bulk-row-selected");
                if (rowReviewReason(row)) classes.push("bulk-row-needs-review");
                return classes.length ? classes.join(" ") : undefined;
              }}
              rowKey={(row) => String(row.row)}
              rows={rows}
            />
            <TablePagination
              label="baris hasil"
              onPageChange={setPage}
              onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
              page={page}
              pageSize={pageSize}
              total={pageQuery.data?.total ?? 0}
            />
            {selectedRow &&
              selectedRowResult &&
              Number.isFinite(selectedRow.latitude) &&
              Number.isFinite(selectedRow.longitude) && (
                <section
                  className="mt-4 analysis-selected-detail"
                  ref={selectedDetail}
                  tabIndex={-1}
                >
                  <h4 className="h6">{selectedRow.address}</h4>
                  <NetworkCapacityDetail
                    capacity={selectedRowResult.network?.capacity}
                  />
                  <TerminationDetail data={selectedRowResult.terminations} />
                  <NearestNetworkMap
                    bookingDraft={selectedRowBookingDraft && jobQuery.data?.historyId && selectedRow ? { ...selectedRowBookingDraft, source: { historyId: jobQuery.data.historyId, rowNumber: selectedRow.row } } : null}
                    onSelectRoute={setSelectedRouteId}
                    result={selectedRowResult}
                    selectedRouteId={selectedRouteId}
                  />
                  <small>
                    Klik lokasi lain di tabel untuk melihat jaringan dan
                    estimasi jalur kabelnya.
                  </small>
                </section>
              )}
          </div>
        </section>
      )}
      {!jobId && (
        <div className="alert alert-info">
          Unggah lokasi untuk mencari jaringan yang sudah ada. Hasil tersimpan
          di riwayat analisis.
        </div>
      )}
    </>
  );
}
