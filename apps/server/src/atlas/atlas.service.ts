import { randomUUID } from "node:crypto";
import { type CoreEditOptions, configureTubes, inventory, markInspected, mancoreTubeConfig, readTubeConfig, tubeReference } from "./tube-inventory";
import { buildCoreTrace, type TraceCoreNode } from "./core-trace";
import { traceSplitterConnections } from "./trace-splitters";
import { mancorePortRecord, measuredSpliceLoss } from "./core-port";
import { listWholesaleCircuits } from "./wholesale-circuits";
import { wholesaleKmzEndpoints, wholesaleKmzEvidence } from "./wholesale-kmz-evidence";
import { getCoreCorridor, planCoreCorridor, saveCoreCorridor } from "./core-corridor";
import { getOdcSplitters, saveOdcSplitters } from "./odc-splitters";
import { getOdpSplitters, saveOdpSplitters } from "./odp-splitters";
import { getOltUplink, readOltUplink, saveOltUplink, uplinkAssetKey } from "./olt-uplinks";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { gps } from "exifr";
import type { PoolClient } from "pg";
import { allocateWaiting, BookingService } from "../booking/booking.service";
import { audit } from "../database/audit";
import { Database } from "../database/database";
import provinceBoundaries from "../database/regions/province-boundaries.json";

type AssetRecord = {
  id: string;
  name: string;
  area: string;
  assetType: string;
  source: string;
  cableType: string;
  installation: string;
  side: string;
  pole: string;
  poleHeight: string | null;
  odc: string;
  odp: string;
  totalCores: number;
  usedCores: number;
  bookedCores: number;
  idleCores: number;
  geometry: unknown;
  attributes: Record<string, unknown>;
  createdAt: string;
};
type CorePosition = "A" | "B" | "R";
type CoreEndConnectionInput =
  | {
      connectionType: "splice";
      peerSegmentId: string;
      peerCoreNumber: number;
      peerSide: CorePosition;
      peerRouteMeasureM?: number;
      peerRoutePhysicalSide?: "toward_A" | "toward_B" | null;
    }
  | { connectionType: "termination" }
  | { connectionType: "device_port"; portReference: string }
  | null;
type MidspanConnectionInput = {
  nodeAssetId: string;
  routeMeasureM: number;
  routePhysicalSide?: "toward_A" | "toward_B" | null;
  connection: Exclude<CoreEndConnectionInput, null>;
};
type CoreStatusUpdate = {
  coreNumber: number;
  status: string;
  endConnections?: Partial<Record<"A" | "B", CoreEndConnectionInput>>;
  midspanConnections?: MidspanConnectionInput[];
  updateSingleMidspan?: boolean;
};
type SegmentEndpointUpdate = Partial<Record<"A" | "B", string | null>>;
// Imports created before package IDs were stored share their transaction timestamp with the audit entry.
const assetImportId = `COALESCE(a.attributes->>'__atlasImportId', (SELECT legacy.entity_id FROM audit_logs legacy
  WHERE legacy.action='NETWORK_IMPORTED' AND legacy.entity_type='NETWORK_IMPORT'
    AND legacy.details->>'source'='kml/kmz' AND legacy.created_at=a.created_at AND a.source='kml'
  ORDER BY legacy.id LIMIT 1))`;
const mapImportJoin = `LEFT JOIN (
  SELECT DISTINCT ON (created_at) created_at, entity_id
  FROM audit_logs
  WHERE action='NETWORK_IMPORTED' AND entity_type='NETWORK_IMPORT'
    AND details->>'source'='kml/kmz'
  ORDER BY created_at, id
) legacy_import ON a.source='kml' AND legacy_import.created_at=a.created_at
  AND a.attributes->>'__atlasImportId' IS NULL`;
const mapImportId = "COALESCE(a.attributes->>'__atlasImportId', legacy_import.entity_id)";
const companyFromAsset = (packageFileName: string) => `COALESCE(
  NULLIF(btrim(a.attributes->>'Company'),''),
  NULLIF(btrim(a.attributes->>'company'),''),
  substring(upper(${packageFileName}) FROM '^RTFTTH_([A-Z0-9]+)_')
)`;
const assetCompany = companyFromAsset("package_import.file_name");
const dashboardProvince = "COALESCE(NULLIF(btrim(p.name),''),NULLIF(btrim(a.attributes->>'Province'),''),NULLIF(btrim(a.attributes->>'Provinsi'),''),'Provinsi belum dicatat')";
const dashboardInstallation = "COALESCE(NULLIF(btrim(a.installation), ''), 'Belum diketahui')";

const provinceMatch = (provinceParam: number) =>
  `a.attributes->>'__atlasProvinceCode'=$${provinceParam}`;
type RegionName = {
  provinceCode: string;
  name: string;
  level: number;
};
type KmzProvinceAsset = {
  id: string;
  name: string;
  area: string;
  folderPath: string;
};
type KmzProvinceBoundary = {
  provinceCode: string;
  provinceName: string;
  geometry: unknown;
};
const normalizeRegionText = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("id-ID")
    .replace(
      /\b(provinsi|province|kabupaten|kab\.?|kota|kotamadya|kecamatan|district|desa|kelurahan)\b/gu,
      " "
    )
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
const kmzGroup = (path: string) => {
  const folders = path
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  const popIndex = folders.findIndex((part) => /^POP\s+/iu.test(part));
  if (popIndex >= 0) {
    return folders[popIndex].replace(/^POP\s+/iu, "").trim();
  }
  const boundaryIndex = folders.findIndex(
    (part) =>
      normalizeRegionText(part) === "full boundry" ||
      normalizeRegionText(part) === "full boundary"
  );
  if (boundaryIndex >= 0 && folders[boundaryIndex + 1]) {
    return folders[boundaryIndex + 1];
  }
  return folders[1] ?? folders[0] ?? "";
};
@Injectable()
export class AtlasService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(BookingService) private readonly booking: BookingService
  ) {}
  async recordAudit(
    actorId: string | null,
    action: string,
    details: Record<string, unknown>
  ) {
    await this.db.transaction((client) =>
      audit(client, actorId, action, "PROCESS", null, details)
    );
  }
  async surveyCandidates(userId: string) {
    const { rows } = await this.db.query(
      `WITH candidates AS (
      SELECT h.id AS "historyId",0 AS "rowNumber",h.title AS address,h.result AS analysis,h.created_at
      FROM analysis_history h WHERE h.user_id=$1 AND h.analysis_type='ADDRESS' AND h.result->'network'->>'id' IS NOT NULL
      UNION ALL
      SELECT h.id,r.row_number,COALESCE(r.input->>'address',h.title || ' · Baris ' || r.row_number),r.result,h.created_at
      FROM analysis_history h JOIN analysis_bulk_jobs j ON j.history_id=h.id JOIN analysis_bulk_job_rows r ON r.job_id=j.id
      WHERE h.user_id=$1 AND r.result->'network'->>'id' IS NOT NULL
    ) SELECT * FROM candidates c WHERE NOT EXISTS(SELECT 1 FROM network_surveys s WHERE s.requested_by=$1 AND s.history_id=c."historyId" AND s.row_number=c."rowNumber") ORDER BY created_at DESC LIMIT 500`,
      [userId]
    );
    return rows;
  }
  async listSurveys(userId: string, admin: boolean) {
    return (
      await this.db.query(
        `SELECT s.*,u.name AS requester FROM network_surveys s LEFT JOIN "user" u ON u.id=s.requested_by WHERE ($2::boolean OR s.requested_by=$1) ORDER BY s.updated_at DESC`,
        [userId, admin]
      )
    ).rows;
  }
  async createSurvey(
    userId: string,
    historyId: string,
    rowNumber: number,
    proposal?: unknown,
    plan?: unknown,
    routeId?: unknown
  ) {
    if (
      !(/^[0-9a-f-]{36}$/iu.test(historyId) && Number.isInteger(rowNumber)) ||
      rowNumber < 0
    ) {
      throw new BadRequestException({
        message: "Referensi analisis tidak valid.",
      });
    }
    const { rows: candidates } = await this.db.query(
      `SELECT h.title AS address,h.result AS analysis FROM analysis_history h WHERE h.id=$1 AND h.user_id=$2 AND h.analysis_type='ADDRESS' AND $3=0
      UNION ALL SELECT COALESCE(r.input->>'address',h.title),r.result FROM analysis_history h JOIN analysis_bulk_jobs j ON j.history_id=h.id JOIN analysis_bulk_job_rows r ON r.job_id=j.id WHERE h.id=$1 AND h.user_id=$2 AND r.row_number=$3`,
      [historyId, userId, rowNumber]
    );
    const candidate = candidates[0];
    if (!candidate) {
      throw new BadRequestException({
        message: "Hasil analisis tidak tersedia atau sudah diajukan.",
      });
    }
    if (candidate.analysis?.inputMode === "connection") {
      if (rowNumber !== 0 || !["A", "B"].includes(String(routeId)) || proposal !== undefined || plan !== undefined) {
        throw new BadRequestException({ message: "Survei koneksi memerlukan routeId A/B tanpa geometri atau rencana klien." });
      }
      const route = candidate.analysis.routes?.find((r: { id: string }) => r.id === routeId);
      if (!route || !route.terminationPlan || !route.legs?.some((l: { kind: string }) => l.kind === "existing")) throw new BadRequestException({ message: "Rute koneksi tersimpan tidak tersedia." });
      const newLegs = route.legs.filter((l: { kind: string }) => l.kind === "new");
      // A connection has two disconnected access cables. The reused span stays in route evidence,
      // never in the plan consumed by asset publishing. No linear cables=points+1 rule applies here.
      if (newLegs.length !== 2 || route.terminationPlan.cables?.length !== 2 || route.terminationPlan.points?.length !== 0 || route.terminationPlan.cables.some((c: { geometry: unknown }, i: number) => JSON.stringify(c.geometry) !== JSON.stringify(newLegs[i].geometry))) throw new BadRequestException({ message: "Rencana kabel akses tersimpan tidak valid." });
      candidate.analysis = { ...candidate.analysis, selectedRouteId: routeId, routes: [route], network: { id: route.destination.id, name: route.destination.name }, terminationPlan: route.terminationPlan };
    } else if (routeId !== undefined) {
      throw new BadRequestException({ message: "routeId hanya berlaku untuk analisis koneksi." });
    }
    if (
      !(
        (candidate.analysis?.network?.id || proposal) &&
        Number.isFinite(candidate.analysis.latitude) &&
        Number.isFinite(candidate.analysis.longitude)
      )
    ) {
      throw new BadRequestException({
        message:
          "Ajukan survei dari hasil yang sudah menemukan jaringan dan koordinat.",
      });
    }
    if (proposal !== undefined && proposal !== null) {
      const value = proposal as Record<string, unknown>;
      if (
        !value ||
        typeof value !== "object" ||
        !["ODP", "ODC", "JOINT_CLOSURE", "OTB"].includes(String(value.kind)) ||
        typeof value.latitude !== "number" ||
        !Number.isFinite(value.latitude) ||
        Math.abs(value.latitude) > 90 ||
        typeof value.longitude !== "number" ||
        !Number.isFinite(value.longitude) ||
        Math.abs(value.longitude) > 180 ||
        value.latitude !== candidate.analysis.latitude ||
        value.longitude !== candidate.analysis.longitude ||
        !Number.isInteger(value.cores) ||
        Number(value.cores) < 1 ||
        Number(value.cores) > 4096
      ) {
        throw new BadRequestException({
          message: "Usulan terminasi atau jumlah core tidak valid.",
        });
      }
      candidate.analysis.proposal = {
        cores: value.cores,
        kind: value.kind,
        latitude: value.latitude,
        longitude: value.longitude,
      };
    }
    if (plan !== undefined && plan !== null) {
      const value = plan as {
        targetId?: unknown;
        points?: unknown;
        cables?: unknown;
      };
      const validPoint = (point: unknown) => {
        if (!point || typeof point !== "object") {
          return false;
        }
        const item = point as Record<string, unknown>;
        return (
          ["ODP", "ODC", "JOINT_CLOSURE", "OTB"].includes(String(item.kind)) &&
          typeof item.longitude === "number" &&
          Number.isFinite(item.longitude) &&
          Math.abs(item.longitude) <= 180 &&
          typeof item.latitude === "number" &&
          Number.isFinite(item.latitude) &&
          Math.abs(item.latitude) <= 90
        );
      };
      const validCable = (cable: unknown) => {
        if (!cable || typeof cable !== "object") {
          return false;
        }
        const item = cable as Record<string, unknown>;
        const geometry = item.geometry as
          | { type?: unknown; coordinates?: unknown }
          | undefined;
        return (
          ["Distribusi", "Feeder", "Backbone", "Drop"].includes(
            String(item.type)
          ) &&
          (item.cores === null ||
            (Number.isInteger(item.cores) &&
              Number(item.cores) > 0 &&
              Number(item.cores) <= 4096)) &&
          typeof item.distanceMeters === "number" &&
          Number.isFinite(item.distanceMeters) &&
          item.distanceMeters >= 0 &&
          geometry?.type === "LineString" &&
          Array.isArray(geometry.coordinates) &&
          geometry.coordinates.length >= 2 &&
          geometry.coordinates.length <= 10_000 &&
          geometry.coordinates.every(
            (coordinate: unknown) =>
              Array.isArray(coordinate) &&
              coordinate.length >= 2 &&
              typeof coordinate[0] === "number" &&
              Number.isFinite(coordinate[0]) &&
              Math.abs(coordinate[0]) <= 180 &&
              typeof coordinate[1] === "number" &&
              Number.isFinite(coordinate[1]) &&
              Math.abs(coordinate[1]) <= 90
          )
        );
      };
      if (
        !value ||
        typeof value !== "object" ||
        typeof value.targetId !== "string" ||
        !value.targetId ||
        value.targetId !== candidate.analysis.network?.id ||
        !Array.isArray(value.points) ||
        value.points.length > 8 ||
        !value.points.every(validPoint) ||
        !Array.isArray(value.cables) ||
        value.cables.length !== value.points.length + 1 ||
        !value.cables.every(validCable)
      ) {
        throw new BadRequestException({
          message: "Rencana terminasi atau kabel tidak valid.",
        });
      }
      const {
        deviceCandidates: _clientDeviceCandidates,
        upstreamRecommendation: _clientUpstreamRecommendation,
        deviceRecommendation: _clientDeviceRecommendation,
        sourceCable: _clientSourceCable,
        connectionCandidates: _clientConnectionCandidates,
        connectionCandidatesIncomplete: _clientConnectionCandidatesIncomplete,
        routeEvidence: _clientRouteEvidence,
        routeEvidenceIncomplete: _clientRouteEvidenceIncomplete,
        requirement: _clientRequirement,
        odpDemands: clientOdpDemands,
        ...validatedPlan
      } = value as typeof value & {
        deviceCandidates?: unknown;
        upstreamRecommendation?: unknown;
        deviceRecommendation?: unknown;
        sourceCable?: unknown;
        connectionCandidates?: unknown;
        connectionCandidatesIncomplete?: unknown;
        routeEvidence?: unknown;
        routeEvidenceIncomplete?: unknown;
        requirement?: unknown;
        odpDemands?: unknown;
      };
      const savedPlan = candidate.analysis.terminationPlan;
      if (clientOdpDemands !== undefined) {
        const points = Array.isArray(savedPlan?.deviceCandidates) ? savedPlan.deviceCandidates.filter((point: { kind?: string }) => point.kind !== "Tiang") : [];
        const allowed = new Set(points.flatMap((point: { kind?: string; basis?: string }, index: number) => point.kind === "ODP" && point.basis === "PLANNING" ? [`Simulasi ODP ${String(index + 1).padStart(2, "0")}`] : []));
        if (!clientOdpDemands || typeof clientOdpDemands !== "object" || Array.isArray(clientOdpDemands) || !savedPlan) throw new BadRequestException({ message: "Kebutuhan ODP tidak valid." });
        const entries = Object.entries(clientOdpDemands);
        const total = entries.reduce((sum, [, count]) => sum + (typeof count === "number" ? count : 0), Number(savedPlan.requirement?.requiredCores ?? 0));
        if (entries.length > allowed.size || entries.some(([name, count]) => !allowed.has(name) || !Number.isSafeInteger(count) || Number(count) < 0 || Number(count) > 4096) || total > 4096) throw new BadRequestException({ message: "Kebutuhan ODP tidak valid." });
        candidate.analysis.terminationPlan = { ...savedPlan, odpDemands: Object.fromEntries(entries) };
      } else {
        candidate.analysis.terminationPlan = savedPlan ?? validatedPlan;
      }
    }
    return this.db.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `survey:${userId}`,
      ]);
      const { rows: duplicates } = await client.query(
        `SELECT id FROM network_surveys WHERE requested_by=$1 AND ((history_id=$2 AND row_number=$3) OR
          (CASE WHEN $7::jsonb->>'inputMode'='connection' THEN
            analysis->>'inputMode'='connection' AND analysis->'start'->>'longitude'=$7::jsonb->'start'->>'longitude' AND analysis->'start'->>'latitude'=$7::jsonb->'start'->>'latitude'
            AND analysis->'end'->>'longitude'=$7::jsonb->'end'->>'longitude' AND analysis->'end'->>'latitude'=$7::jsonb->'end'->>'latitude'
          ELSE COALESCE(analysis->>'inputMode','')<>'connection' AND analysis->'network'->>'id'=$4 AND round((analysis->>'latitude')::numeric,6)=$5::numeric AND round((analysis->>'longitude')::numeric,6)=$6::numeric END)) LIMIT 1`,
        [
          userId,
          historyId,
          rowNumber,
          candidate.analysis.network?.id ?? null,
          candidate.analysis.latitude.toFixed(6),
          candidate.analysis.longitude.toFixed(6),
          JSON.stringify(candidate.analysis),
        ]
      );
      if (duplicates.length) {
        throw new ConflictException({
          message:
            "Lokasi dan jaringan ini sudah diajukan survei. Buka pengajuan sebelumnya di menu Survei & Verifikasi.",
        });
      }
      const { rows } = await client.query(
        "INSERT INTO network_surveys(requested_by,history_id,row_number,address,analysis) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING RETURNING id",
        [
          userId,
          historyId,
          rowNumber,
          candidate.address,
          JSON.stringify(candidate.analysis),
        ]
      );
      if (!rows.length) {
        throw new ConflictException({ message: "Survei sudah diajukan." });
      }
      await audit(client, userId, "SURVEY_REQUESTED", "SURVEY", rows[0].id, {
        historyId,
        rowNumber,
      });
      return rows[0];
    });
  }
  async updateSurvey(
    userId: string,
    admin: boolean,
    id: string,
    body: Record<string, unknown>
  ) {
    const status = String(body.status ?? "");
    const allowed: Record<string, string[]> = {
      IN_PROGRESS: ["IN_PROGRESS", "REVIEW"],
      REVIEW: ["VERIFIED", "REVISION"],
      REVISION: ["IN_PROGRESS"],
      WAITING: ["IN_PROGRESS"],
    };
    return this.db.transaction(async (client) => {
      const { rows } = await client.query(
        "SELECT * FROM network_surveys WHERE id=$1 AND ($3::boolean OR requested_by=$2) FOR UPDATE",
        [id, userId, admin]
      );
      const survey = rows[0];
      if (!survey) {
        throw new NotFoundException({ message: "Survei tidak ditemukan." });
      }
      if (
        !allowed[survey.status]?.includes(status) ||
        (["VERIFIED", "REVISION"].includes(status) && !admin)
      ) {
        throw new BadRequestException({
          message: "Perubahan status tidak diizinkan.",
        });
      }
      const findings: Record<string, string> = {};
      for (const key of [
        "connection",
        "route",
        "length",
        "capacity",
        "evidence",
        "notes",
      ]) {
        findings[key] = String(body[key] ?? survey.findings[key] ?? "")
          .trim()
          .slice(0, 2000);
      }
      const image = body.image ?? survey.findings.image ?? "";
      let imageLatitude = String(survey.findings.imageLatitude ?? "");
      let imageLongitude = String(survey.findings.imageLongitude ?? "");
      let imageLocationSource = String(
        survey.findings.imageLocationSource ?? ""
      );
      if (typeof image !== "string") {
        throw new BadRequestException({
          message: "Gambar survei tidak valid.",
        });
      }
      if (image) {
        if (image.length > 2_796_230) {
          throw new BadRequestException({
            message: "Ukuran gambar maksimal 2 MB.",
          });
        }
        const match =
          /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(
            image
          );
        const data = match ? Buffer.from(match[2], "base64") : null;
        const valid =
          data &&
          data.length <= 2 * 1024 * 1024 &&
          ((match?.[1] === "jpeg" &&
            data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
            (match?.[1] === "png" &&
              data
                .subarray(0, 8)
                .equals(
                  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
                )) ||
            (match?.[1] === "webp" &&
              data.subarray(0, 4).toString() === "RIFF" &&
              data.subarray(8, 12).toString() === "WEBP"));
        if (!valid) {
          throw new BadRequestException({
            message:
              "Gambar harus JPG, PNG, atau WebP dengan ukuran maksimal 2 MB.",
          });
        }
        if (image !== survey.findings.image) {
          const location = await gps(data).catch(() => undefined);
          if (
            location &&
            Number.isFinite(location.latitude) &&
            Number.isFinite(location.longitude) &&
            Math.abs(location.latitude) <= 90 &&
            Math.abs(location.longitude) <= 180
          ) {
            imageLatitude = String(location.latitude);
            imageLongitude = String(location.longitude);
            imageLocationSource = "EXIF";
          } else {
            const submittedLatitude = String(body.imageLatitude ?? "").trim();
            const submittedLongitude = String(body.imageLongitude ?? "").trim();
            const latitude = Number(submittedLatitude);
            const longitude = Number(submittedLongitude);
            if (
              body.imageLocationSource !== "OCR" ||
              body.imageLocationConfirmed !== true ||
              !submittedLatitude ||
              !submittedLongitude ||
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude) ||
              Math.abs(latitude) > 90 ||
              Math.abs(longitude) > 180
            ) {
              throw new BadRequestException({
                message:
                  "Foto harus memiliki GPS EXIF atau koordinat hasil OCR yang valid dan dikonfirmasi.",
              });
            }
            imageLatitude = String(latitude);
            imageLongitude = String(longitude);
            imageLocationSource = "OCR";
          }
        }
      } else {
        imageLatitude = "";
        imageLongitude = "";
        imageLocationSource = "";
      }
      findings.image = image;
      findings.imageLatitude = imageLatitude;
      findings.imageLongitude = imageLongitude;
      findings.imageLocationSource = imageLocationSource;
      if (
        ["REVIEW", "VERIFIED"].includes(status) &&
        ["connection", "route", "length", "capacity", "evidence"].some(
          (key) => !findings[key]
        )
      ) {
        throw new BadRequestException({
          message:
            "Isi titik sambungan, jalur, panjang aktual, kapasitas, dan referensi bukti survei.",
        });
      }
      if (
        ["REVIEW", "VERIFIED"].includes(status) &&
        (!Number.isFinite(Number(findings.length)) ||
          Number(findings.length) <= 0)
      ) {
        throw new BadRequestException({
          message: "Panjang aktual harus berupa angka meter lebih dari nol.",
        });
      }
      if (status === "REVISION" && !findings.notes) {
        throw new BadRequestException({ message: "Isi alasan revisi." });
      }
      await client.query(
        `UPDATE network_surveys SET status=$2,findings=$3::jsonb,verified_by=CASE WHEN $2='VERIFIED' THEN $4 ELSE NULL END,verified_at=CASE WHEN $2='VERIFIED' THEN now() ELSE NULL END,updated_at=now() WHERE id=$1`,
        [id, status, JSON.stringify(findings), userId]
      );
      await audit(client, userId, "SURVEY_STATUS_CHANGED", "SURVEY", id, {
        findings: { ...findings, image: image ? "[gambar terlampir]" : "" },
        from: survey.status,
        to: status,
      });
      return { id, status };
    });
  }
  async recordApiRequest(
    actorId: string | null,
    authMethod: "session" | "api_key" | "anonymous",
    method: string,
    path: string,
    statusCode: number,
    durationMs: number
  ) {
    const action = statusCode >= 400 ? "API_REQUEST_FAILED" : "API_REQUEST";
    await this.db.transaction((client) =>
      audit(client, actorId, action, "API", `${method} ${path}`, {
        authMethod,
        durationMs,
        method,
        path,
        statusCode,
      })
    );
  }
  async saveAnalysisHistory(
    userId: string,
    type: "ADDRESS" | "BULK",
    title: string,
    input: unknown,
    result: unknown
  ) {
    return this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO analysis_history(user_id,analysis_type,title,input,result)
      VALUES($1,$2,$3,$4::jsonb,$5::jsonb)
      RETURNING id`,
        [
          userId,
          type,
          title.slice(0, 300),
          JSON.stringify(input),
          JSON.stringify(result),
        ]
      );
      const id = rows[0].id as string;
      const payload =
        result && typeof result === "object"
          ? (result as {
              status?: string;
              rows?: {
                status?: string;
              }[];
            })
          : {};
      const statusCounts = (payload.rows ?? []).reduce<Record<string, number>>(
        (counts, row) => {
          const status = row.status ?? "UNKNOWN";
          counts[status] = (counts[status] ?? 0) + 1;
          return counts;
        },
        {}
      );
      const details =
        type === "BULK"
          ? { rowCount: payload.rows?.length ?? 0, statusCounts }
          : { status: payload.status ?? "COMPLETED" };
      await audit(
        client,
        userId,
        type === "BULK"
          ? "BULK_ANALYSIS_COMPLETED"
          : "ADDRESS_ANALYSIS_COMPLETED",
        "ANALYSIS_HISTORY",
        id,
        details
      );
      return id;
    });
  }
  async listAnalysisHistory(
    userId: string,
    type?: "ADDRESS" | "BULK" | "FTTH_DESIGN",
    page = 1,
    pageSize = 25,
    admin = false
  ) {
    const { rows } = await this.db.query(
      `WITH filtered AS (
        SELECT h.id,h.analysis_type AS "analysisType",h.title,h.result->>'status' AS status,
          CASE WHEN h.analysis_type='BULK' THEN COALESCE(j.total_rows,jsonb_array_length(COALESCE(h.result->'rows','[]'::jsonb)))
               WHEN h.analysis_type='FTTH_DESIGN' THEN COALESCE((h.result->>'savedCount')::int,0)
               WHEN h.result->>'mode'='connection' OR h.result->>'inputMode'='connection' THEN 2
               ELSE 1 END AS "itemCount",
          CASE WHEN h.result->>'mode'='connection' OR h.result->>'inputMode'='connection'
            THEN concat_ws(' → ',concat_ws(', ',h.result->'start'->>'latitude',h.result->'start'->>'longitude'),concat_ws(', ',h.result->'end'->>'latitude',h.result->'end'->>'longitude'))
            ELSE NULLIF(concat_ws(', ',h.result->>'latitude',h.result->>'longitude'),'') END AS "locationSummary",
          h.result->'network'->>'name' AS "networkName",
          h.created_at AS "createdAt",j.id AS "bulkJobId",j.status AS "jobStatus",j.processed_rows AS "processedRows",
          j.succeeded_rows AS "succeededRows",j.failed_rows AS "failedRows"
        FROM analysis_history h LEFT JOIN analysis_bulk_jobs j ON j.history_id=h.id
        WHERE ($5::boolean OR h.user_id=$1) AND ($2::text IS NULL OR h.analysis_type=$2)
          AND NOT (h.analysis_type='FTTH_DESIGN' AND EXISTS (
            SELECT 1 FROM analysis_history a
            WHERE a.user_id=h.user_id AND a.analysis_type IN ('ADDRESS','BULK')
              AND (h.input->>'sourceAnalysisId'=a.id::text OR (a.analysis_type='ADDRESS' AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(COALESCE(h.result->'features','[]'::jsonb)) f
                CROSS JOIN LATERAL (SELECT CASE WHEN f->>'kind'='OLT' THEN f->'geometry'->'coordinates'
                  ELSE f->'geometry'->'coordinates'->0 END AS point) p
                WHERE (f->>'kind'='OLT' OR (f->>'kind'='ROUTE' AND f->>'routeType'='FEEDER'))
                  AND jsonb_typeof(p.point)='array' AND jsonb_array_length(p.point)>=2
                  AND ST_DistanceSphere(ST_MakePoint((p.point->>0)::float8,(p.point->>1)::float8),
                    ST_MakePoint((a.result->>'longitude')::float8,(a.result->>'latitude')::float8))<=5
              )))
          ))
      ), page_rows AS (
        SELECT * FROM filtered ORDER BY "createdAt" DESC,id DESC LIMIT $3 OFFSET $4
      ), total_rows AS (
        SELECT count(*)::int AS total FROM filtered
      )
      SELECT page_rows.*,total_rows.total FROM total_rows LEFT JOIN page_rows ON TRUE
      ORDER BY page_rows."createdAt" DESC NULLS LAST,page_rows.id DESC NULLS LAST`,
      [userId, type ?? null, pageSize, (page - 1) * pageSize, admin]
    );
    return {
      items: rows.filter((row) => row.id),
      page,
      pageSize,
      total: rows[0]?.total ?? 0,
    };
  }
  async getAnalysisHistory(userId: string, id: string, admin = false) {
    const { rows } = await this.db.query(
      `SELECT h.id,h.user_id AS "ownerId",h.analysis_type AS "analysisType",h.title,h.input,h.result,h.created_at AS "createdAt",
      j.id AS "bulkJobId",j.status AS "jobStatus",j.total_rows AS "totalRows",j.processed_rows AS "processedRows",
      j.succeeded_rows AS "succeededRows",j.failed_rows AS "failedRows"
      FROM analysis_history h LEFT JOIN analysis_bulk_jobs j ON j.history_id=h.id WHERE ($3::boolean OR h.user_id=$1) AND h.id=$2`,
      [userId, id, admin]
    );
    if (!rows[0]) {
      throw new NotFoundException({
        message: "Riwayat analisis tidak ditemukan.",
      });
    }
    const { ownerId, ...history } = rows[0];
    if (!["BULK", "ADDRESS"].includes(history.analysisType)) {
      return history;
    }
    const { rows: drafts } = await this.db.query(
      `SELECT id,title,input,result,created_at AS "createdAt"
      FROM analysis_history WHERE user_id=$1 AND analysis_type='FTTH_DESIGN'
        AND (input->>'sourceAnalysisId'=$2 OR input->>'sourceAnalysisId' IS NULL)
      ORDER BY created_at DESC`,
      [ownerId, id]
    );
    const latitude = Number(rows[0].result?.latitude);
    const longitude = Number(rows[0].result?.longitude);
    const relatedDrafts = drafts.filter((draft) => {
      if (draft.input?.sourceAnalysisId === id) {
        return true;
      }
      if (!(Number.isFinite(latitude) && Number.isFinite(longitude))) {
        return false;
      }
      const features = draft.result?.features ?? [];
      return features.some(
        (feature: {
          kind?: string;
          routeType?: string;
          geometry?: {
            coordinates?: unknown;
          };
        }) => {
          if (
            feature.kind !== "OLT" &&
            !(feature.kind === "ROUTE" && feature.routeType === "FEEDER")
          ) {
            return false;
          }
          const geometryCoordinates = feature.geometry?.coordinates;
          if (
            !Array.isArray(geometryCoordinates) ||
            geometryCoordinates.length < 2
          ) {
            return false;
          }
          const coordinates = Array.isArray(geometryCoordinates[0])
            ? geometryCoordinates[0]
            : geometryCoordinates;
          const dx =
            (Number(coordinates[0]) - longitude) *
            111_320 *
            Math.cos((latitude * Math.PI) / 180);
          const dy = (Number(coordinates[1]) - latitude) * 111_320;
          return (
            Number.isFinite(dx) &&
            Number.isFinite(dy) &&
            Math.hypot(dx, dy) <= 5
          );
        }
      );
    });
    return { ...history, relatedDrafts };
  }
  async deleteAnalysisHistory(userId: string, id: string, admin = false) {
    await this.db.transaction(async (client) => {
      const { rows } = await client.query(
        `SELECT analysis_type AS type,user_id AS "ownerId" FROM analysis_history
        WHERE ($3::boolean OR user_id=$1) AND id=$2 FOR UPDATE`,
        [userId, id, admin]
      );
      if (!rows.length) {
        throw new NotFoundException({
          message: "Riwayat analisis tidak ditemukan.",
        });
      }
      await client.query(
        "DELETE FROM analysis_history WHERE ($3::boolean OR user_id=$1) AND id=$2",
        [userId, id, admin]
      );
      await audit(
        client,
        userId,
        "ANALYSIS_HISTORY_DELETED",
        "ANALYSIS_HISTORY",
        id,
        { ownerId: rows[0].ownerId, type: rows[0].type }
      );
    });
  }
  async listAuditTrails(search = "", limit = 100, kind = "all") {
    const { rows } = await this.db.query(
      `SELECT l.id,l.action,l.entity_type AS "entityType",l.entity_id AS "entityId",l.details,
      l.created_at AS "createdAt",u.name AS "actorName",u.email AS "actorEmail"
      FROM audit_logs l LEFT JOIN "user" u ON u.id=l.actor_id
      WHERE ($1='' OR l.action ILIKE '%'||$1||'%' OR l.entity_type ILIKE '%'||$1||'%' OR l.entity_id ILIKE '%'||$1||'%' OR u.name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%')
      AND (
        $3='all'
        OR ($3='technical' AND (l.entity_type='API' OR l.action LIKE 'HTTP%' OR COALESCE((l.details ? 'method' AND l.details ? 'path'),false)))
        OR ($3='business' AND NOT (l.entity_type='API' OR l.action LIKE 'HTTP%' OR COALESCE((l.details ? 'method' AND l.details ? 'path'),false)))
        OR ($3='open_api' AND (l.details->>'authMethod'='api_key' OR l.actor_id='atlas-analysis-api'))
      )
      ORDER BY l.created_at DESC,l.id DESC LIMIT $2`,
      [
        search.trim(),
        Math.max(1, Math.min(250, limit)),
        ["business", "technical", "open_api"].includes(kind) ? kind : "all",
      ]
    );
    return rows;
  }
  async listAssets(search = "", id?: string) {
    const { rows } = await this.db.query<AssetRecord>(
      `SELECT a.id,a.name,a.area,a.asset_type AS "assetType",a.source,a.cable_type AS "cableType",
      a.installation,a.road_side AS side,a.pole,a.pole_height AS "poleHeight",a.odc,a.odp,a.total_cores AS "totalCores",
      count(c.id) FILTER (WHERE c.status='Used')::int AS "usedCores",
      count(c.id) FILTER (WHERE c.status='Booked')::int AS "bookedCores",
      count(c.id) FILTER (WHERE c.status='Available')::int AS "idleCores",
      GeometryType(a.geometry) AS "geometryType",NULL::jsonb AS geometry,
      CASE WHEN $2::text IS NOT NULL AND a.asset_type='asset' THEN a.attributes || jsonb_build_object(
        '__atlasClosureActions', COALESCE((SELECT jsonb_agg(action ORDER BY action->>'id') FROM (
          SELECT DISTINCT ON (e.connection_group_id) jsonb_build_object(
            'id',e.connection_group_id,'action',e.closure_action,
            'cable', cable.name,'core',core.core_number,'side',e.side,'direction',e.route_physical_side,
            'peerCable',peer_cable.name,'peerCore',peer.core_number
          ) AS action FROM network_core_end_connections e
          JOIN network_cores core ON core.id=e.core_id JOIN network_assets cable ON cable.id=core.asset_id
          LEFT JOIN network_cores peer ON peer.id=e.peer_core_id LEFT JOIN network_assets peer_cable ON peer_cable.id=peer.asset_id
          WHERE e.node_asset_id=a.id AND e.closure_action IS NOT NULL
          ORDER BY e.connection_group_id,e.id
        ) closure_actions),'[]'::jsonb)) ELSE a.attributes END AS attributes,a.created_at AS "createdAt"
      FROM network_assets a LEFT JOIN network_core_booking_status c ON c.asset_id=a.id
      WHERE ($2::text IS NULL OR a.id=$2)
        AND ($1='' OR a.name ILIKE '%'||$1||'%' OR a.area ILIKE '%'||$1||'%')
      GROUP BY a.id ORDER BY a.name`,
      [search, id ?? null]
    );
    const pattern = new RegExp((await this.getCableNamePattern()).pattern);
    return rows.map((asset) => ({
      ...asset,
      nameValid: pattern.test(asset.name),
    }));
  }
  async listAssetImports() {
    const { rows } = await this.db.query(`WITH legacy_imports AS (
        SELECT DISTINCT ON (created_at) created_at, entity_id
        FROM audit_logs
        WHERE action='NETWORK_IMPORTED' AND entity_type='NETWORK_IMPORT'
          AND details->>'source'='kml/kmz'
        ORDER BY created_at,id
      ), imported_assets AS MATERIALIZED (
        SELECT COALESCE(a.attributes->>'__atlasImportId', legacy.entity_id) AS import_id,
          a.attributes, Box2D(a.geometry) AS asset_bounds
        FROM network_assets a
        LEFT JOIN legacy_imports legacy ON legacy.created_at=a.created_at
          AND a.source='kml' AND a.attributes->>'__atlasImportId' IS NULL
        WHERE a.attributes->>'__atlasImportId' IS NOT NULL OR a.source='kml'
      ), asset_imports AS (
        SELECT DISTINCT import_id FROM imported_assets WHERE import_id IS NOT NULL
      ), recent_imports AS MATERIALIZED (
        SELECT l.entity_id AS id, l.details, l.created_at AS "createdAt",
          u.name AS "actorName", u.email AS "actorEmail"
        FROM audit_logs l JOIN asset_imports imports ON imports.import_id=l.entity_id
        LEFT JOIN "user" u ON u.id=l.actor_id
        WHERE l.action='NETWORK_IMPORTED' AND l.entity_type='NETWORK_IMPORT'
          AND l.entity_id IS NOT NULL
        ORDER BY l.created_at DESC LIMIT 50
      ), asset_rows AS MATERIALIZED (
        SELECT a.import_id, a.asset_bounds,
          COALESCE(NULLIF(btrim(a.attributes->>'Company'),''),
            NULLIF(btrim(a.attributes->>'company'),''),
            substring(upper(i.details->>'fileName') FROM '^RTFTTH_([A-Z0-9]+)_')) AS company,
          NULLIF(a.attributes->>'__atlasProvinceCode','') AS province_code,
          CASE WHEN i.details->'folderPaths' IS NULL OR i.details->>'ftthFolderCount' IS NULL
            THEN NULLIF(a.attributes->>'folderPath','') END AS folder_path
        FROM imported_assets a
        JOIN recent_imports i ON a.import_id=i.id
      ), folder_paths AS (
        SELECT DISTINCT r.import_id,
          array_to_string((string_to_array(r.folder_path, '/'))[1:p.ordinality], ' / ') AS path,
          p.folder
        FROM (SELECT DISTINCT import_id, folder_path FROM asset_rows WHERE folder_path IS NOT NULL) r
        CROSS JOIN LATERAL unnest(string_to_array(r.folder_path, '/')) WITH ORDINALITY AS p(folder, ordinality)
      ), asset_summary AS (
        SELECT r.import_id,
          CASE WHEN count(r.asset_bounds) > 0 THEN jsonb_build_array(
            min(ST_XMin(r.asset_bounds)), min(ST_YMin(r.asset_bounds)),
            max(ST_XMax(r.asset_bounds)), max(ST_YMax(r.asset_bounds))
          ) END AS bounds,
          COALESCE(jsonb_agg(DISTINCT r.company ORDER BY r.company) FILTER (WHERE r.company IS NOT NULL), '[]'::jsonb) AS companies,
          COALESCE(jsonb_agg(DISTINCT r.province_code ORDER BY r.province_code) FILTER (WHERE r.province_code IS NOT NULL), '[]'::jsonb) AS "provinceCodes"
        FROM asset_rows r GROUP BY r.import_id
      ), folder_summary AS (
        SELECT import_id, jsonb_agg(DISTINCT path ORDER BY path) AS "folderPaths",
          count(DISTINCT path) FILTER (WHERE folder ILIKE '%ftth%')::int AS "ftthFolderCount"
        FROM folder_paths GROUP BY import_id
      )
      SELECT i.id, COALESCE(i.details->>'fileName', 'Map Package') AS name,
        COALESCE((i.details->>'importedCount')::int, 0) AS "importedCount",
        COALESCE((i.details->>'segmentCount')::int, 0) AS "segmentCount",
        COALESCE(s.companies, '[]'::jsonb) AS companies,
        COALESCE(s."provinceCodes", '[]'::jsonb) AS "provinceCodes",
        s.bounds,
        COALESCE((i.details->>'ftthFolderCount')::int, f."ftthFolderCount", 0) AS "ftthFolderCount",
        COALESCE(i.details->'folderPaths', f."folderPaths", '[]'::jsonb) AS "folderPaths",
        i."createdAt", i."actorName", i."actorEmail"
      FROM recent_imports i
      LEFT JOIN asset_summary s ON s.import_id=i.id
      LEFT JOIN folder_summary f ON f.import_id=i.id
      ORDER BY i."createdAt" DESC`);
    return rows;
  }
  async listAssetPage(
    search = "",
    page = 1,
    pageSize = 50,
    coreFilter = "all",
    provinceCode?: string,
    importId?: string,
    assetType = "all",
    cableFamily = "all",
    cableStatus = "all",
    networkKind = "all"
  ) {
    const filter = search.trim();
    const terms = filter.toLowerCase().split(/[\s_-]+/u).filter(Boolean);
    const provinceCondition = provinceMatch(4);
    const conditions = `($1='' OR NOT EXISTS (
        SELECT 1 FROM unnest($2::text[]) AS term(value)
        WHERE strpos(lower(concat_ws(' ',a.id,a.name,a.area,a.cable_type,a.asset_type,a.pole,a.odc,a.odp,a.attributes::text)),term.value)=0
      ))
      AND ($3 IN ('all','points') OR a.asset_type='segment')
      AND ($3<>'points' OR a.asset_type<>'segment')
      AND ($3<>'filled' OR a.total_cores>0)
      AND ($3<>'empty' OR a.total_cores=0)
      AND ($4::text IS NULL OR ${provinceCondition})
      AND ($5::text IS NULL OR ${assetImportId}=ANY(string_to_array($5, ',')))
      AND ($6='all' OR ($6='cables' AND a.asset_type='segment') OR ($6='network' AND a.asset_type<>'segment'))
      AND ($7='all' OR CASE
        WHEN upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%FEEDER%' OR upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%FDR%' THEN 'feeder'
        WHEN upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%BACKBONE%' OR position('BB_' in upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')))>0 THEN 'backbone'
        WHEN upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%SUB-DISTRIBUSI%' OR upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%SUB DISTRIBUSI%' OR upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%BRENCH%' THEN 'sub-distribusi'
        WHEN upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')) LIKE '%DISTRIBUSI%' OR position('DST_' in upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')))>0 OR position('DTB_' in upper(concat_ws(' ',a.cable_type,a.name,a.attributes->>'routeType')))>0 THEN 'distribusi'
        ELSE 'lainnya' END=$7)
      AND ($8='all' OR ($8='available' AND EXISTS(SELECT 1 FROM network_core_booking_status c WHERE c.asset_id=a.id AND c.status='Available'))
        OR ($8='unavailable' AND NOT EXISTS(SELECT 1 FROM network_core_booking_status c WHERE c.asset_id=a.id AND c.status='Available')))
      AND ($9='all' OR CASE
        WHEN upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%ODC%' THEN 'odc'
        WHEN upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%ODP%' THEN 'odp'
        WHEN upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%CLOSURE%' OR upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%JC%' THEN 'closure'
        WHEN upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%TIANG%' OR upper(concat_ws(' ',a.attributes->>'assetKind',a.name)) LIKE '%POLE%' THEN 'tiang'
        ELSE 'lainnya' END=$9)`;
    const [{ rows: countRows }, { rows }] = await Promise.all([
      this.db.query<{
        total: number;
      }>(
        `SELECT count(*)::int AS total FROM network_assets a
        WHERE ${conditions}`,
        [
          filter,
          terms,
          coreFilter,
          provinceCode ?? null,
          importId ?? null,
          assetType,
          cableFamily,
          cableStatus,
          networkKind,
        ]
      ),
      this.db.query<AssetRecord>(
        `WITH page AS (
          SELECT a.id,a.name FROM network_assets a
          WHERE ${conditions}
          ORDER BY a.name,a.id LIMIT $10 OFFSET $11
        )
        SELECT a.id,a.name,a.area,a.asset_type AS "assetType",a.source,a.cable_type AS "cableType",
          a.installation,a.road_side AS side,a.pole,a.pole_height AS "poleHeight",a.odc,a.odp,a.total_cores AS "totalCores",
          count(c.id) FILTER (WHERE c.status='Used')::int AS "usedCores",
          count(c.id) FILTER (WHERE c.status='Booked')::int AS "bookedCores",
          count(c.id) FILTER (WHERE c.status='Available')::int AS "idleCores",
          GeometryType(a.geometry) AS "geometryType",NULL::jsonb AS geometry,a.attributes - '__mancore' AS attributes,a.created_at AS "createdAt"
        FROM page p JOIN network_assets a ON a.id=p.id LEFT JOIN network_core_booking_status c ON c.asset_id=a.id
        GROUP BY a.id ORDER BY a.name,a.id`,
        [
          filter,
          terms,
          coreFilter,
          provinceCode ?? null,
          importId ?? null,
          assetType,
          cableFamily,
          cableStatus,
          networkKind,
          pageSize,
          (page - 1) * pageSize,
        ]
      ),
    ]);
    const pattern = new RegExp((await this.getCableNamePattern()).pattern);
    return {
      items: rows.map((asset) => ({
        ...asset,
        nameValid: pattern.test(asset.name),
      })),
      page,
      pageSize,
      total: countRows[0].total,
    };
  }
  async mapBounds(provinceCode?: string, importId?: string) {
    const provinceCondition = provinceMatch(1);
    const { rows } = await this.db.query(
      `SELECT ST_XMin(extent) AS west,ST_YMin(extent) AS south,ST_XMax(extent) AS east,ST_YMax(extent) AS north
      FROM (SELECT ST_Extent(geometry) AS extent FROM network_assets a ${mapImportJoin}
        WHERE ($1::text IS NULL OR ${provinceCondition})
        AND ($2::text IS NULL OR ${mapImportId}=ANY(string_to_array($2, ',')))) bounds`,
      [provinceCode ?? null, importId ?? null]
    );
    const { west, south, east, north } = rows[0];
    return { bounds: west === null ? null : [west, south, east, north] };
  }
  async listKmzProvinces() {
    const { rows: assets } =
      await this.db.query<KmzProvinceAsset>(`SELECT id,name,COALESCE(area,'') AS area,
        COALESCE(attributes->>'folderPath','') AS "folderPath"
      FROM network_assets WHERE source='kml' AND attributes ? 'folderPath' AND COALESCE(attributes->>'__atlasProvinceSource','') <> 'geometry-boundary'`);
    const { rows: regions } =
      await this.db.query<RegionName>(`SELECT p.code AS "provinceCode",btrim(p.name) AS name,4 AS level FROM indonesia_provinces p
      UNION ALL SELECT c.province_code,btrim(c.name),3 FROM indonesia_cities c
      UNION ALL SELECT c.province_code,btrim(d.name),2 FROM indonesia_districts d JOIN indonesia_cities c ON c.code=d.city_code
      UNION ALL SELECT c.province_code,btrim(s.name),1 FROM indonesia_subdistricts s
        JOIN indonesia_districts d ON d.code=s.district_code JOIN indonesia_cities c ON c.code=d.city_code`);
    const assetGroups = new Map<string, KmzProvinceAsset[]>();
    const folderNamesByGroup = new Map<string, Set<string>>();
    for (const asset of assets) {
      const group = kmzGroup(asset.folderPath);
      if (!group) {
        continue;
      }
      const key = normalizeRegionText(group);
      const groupAssets = assetGroups.get(key) ?? [];
      groupAssets.push(asset);
      assetGroups.set(key, groupAssets);
      const folders = folderNamesByGroup.get(key) ?? new Set<string>();
      folders.add(asset.folderPath);
      folderNamesByGroup.set(key, folders);
    }
    const { rows: boundaries } = await this.db.query<{
      folderPath: string;
      village: string;
    }>(`SELECT DISTINCT
        COALESCE(attributes->>'folderPath','') AS "folderPath",
        btrim(split_part(name,' · ',3)) AS village
      FROM network_assets WHERE source='kml' AND attributes->>'folderPath' ILIKE '%FULL BOUNDRY%' AND name LIKE '% · % · %'`);
    const villagesByGroup = new Map<string, Set<string>>();
    for (const boundary of boundaries) {
      const group = normalizeRegionText(kmzGroup(boundary.folderPath));
      const village = normalizeRegionText(boundary.village);
      if (!(group && village)) {
        continue;
      }
      const villages = villagesByGroup.get(group) ?? new Set<string>();
      villages.add(village);
      villagesByGroup.set(group, villages);
    }
    const regionsByName = new Map<string, RegionName[]>();
    for (const region of regions) {
      const normalized = normalizeRegionText(region.name);
      if (!normalized) {
        continue;
      }
      const matches = regionsByName.get(normalized) ?? [];
      matches.push(region);
      regionsByName.set(normalized, matches);
    }
    const subdistrictsByName = new Map(
      [...regionsByName.entries()].map(([name, matches]) => [
        name,
        matches.filter((region) => region.level === 1),
      ])
    );
    const provinceByGroup = new Map<
      string,
      {
        code: string;
        source: string;
      }
    >();
    for (const [group, groupAssets] of assetGroups) {
      const areaNames = [
        ...new Set(
          groupAssets
            .map((asset) => normalizeRegionText(asset.area))
            .filter(Boolean)
        ),
      ];
      const villages = [...(villagesByGroup.get(group) ?? [])];
      const votes = new Map<string, number>();
      for (const village of villages) {
        const matches = subdistrictsByName.get(village) ?? [];
        const codes = new Set(matches.map((region) => region.provinceCode));
        if (codes.size === 1) {
          const code = [...codes][0];
          votes.set(code, (votes.get(code) ?? 0) + 1);
        }
      }
      const voteRanking = [...votes.entries()].sort(
        (left, right) => right[1] - left[1]
      );
      const [winner, winnerVotes] = voteRanking[0] ?? [];
      const runnerUpVotes = voteRanking[1]?.[1] ?? 0;
      if (
        winner &&
        winnerVotes >= 3 &&
        winnerVotes >= runnerUpVotes + 2 &&
        winnerVotes / villages.length >= 0.6
      ) {
        provinceByGroup.set(group, {
          code: winner,
          source: "village-boundary-consensus",
        });
        continue;
      }
      const areaCandidates = areaNames.flatMap(
        (area) => regionsByName.get(area) ?? []
      );
      const areaCodes = new Set(
        areaCandidates.map((region) => region.provinceCode)
      );
      if (areaCodes.size === 1 && areaCandidates.length) {
        provinceByGroup.set(group, {
          code: [...areaCodes][0],
          source: "kmz-area-hierarchy",
        });
        continue;
      }
      const exactFolderNames = new Set<string>([group]);
      for (const folderPath of folderNamesByGroup.get(group) ?? []) {
        for (const folder of folderPath.split("/")) {
          const cleaned = folder.replace(/^\s*POP\s+/iu, "").trim();
          for (const part of [cleaned, ...cleaned.split(/\s*[-–—,;|]\s*/u)]) {
            const normalized = normalizeRegionText(part);
            if (normalized) {
              exactFolderNames.add(normalized);
            }
          }
        }
      }
      const candidates = [...exactFolderNames]
        .flatMap((name) => regionsByName.get(name) ?? [])
        .filter((region) => region.level >= 2);
      if (!candidates.length) {
        continue;
      }
      const bestLevel = Math.max(...candidates.map((region) => region.level));
      const bestCandidates = candidates.filter(
        (region) => region.level === bestLevel
      );
      const codes = new Set(
        bestCandidates.map((region) => region.provinceCode)
      );
      if (codes.size === 1) {
        provinceByGroup.set(group, {
          code: [...codes][0],
          source: "kmz-folder-hierarchy",
        });
      }
    }
    const updatesByValue = new Map<
      string,
      {
        code: string;
        source: string;
        ids: string[];
      }
    >();
    const unresolvedIds: string[] = [];
    for (const [group, groupAssets] of assetGroups) {
      const assignment = provinceByGroup.get(group);
      if (assignment) {
        const key = `${assignment.code}:${assignment.source}`;
        const update = updatesByValue.get(key) ?? { ...assignment, ids: [] };
        update.ids.push(...groupAssets.map((asset) => asset.id));
        updatesByValue.set(key, update);
      } else {
        unresolvedIds.push(...groupAssets.map((asset) => asset.id));
      }
    }
    for (const { code, source, ids } of updatesByValue.values()) {
      await this.db.query(
        `UPDATE network_assets SET attributes=COALESCE(attributes,'{}'::jsonb)||jsonb_build_object('__atlasProvinceCode',$2,'__atlasProvinceSource',$3)
        WHERE id=ANY($1::text[]) AND (attributes->>'__atlasProvinceCode' IS DISTINCT FROM $2 OR attributes->>'__atlasProvinceSource' IS DISTINCT FROM $3)`,
        [ids, code, source]
      );
    }
    if (unresolvedIds.length) {
      await this.db.query(
        `UPDATE network_assets SET attributes=COALESCE(attributes,'{}'::jsonb)-'__atlasProvinceCode'-'__atlasProvinceSource'
      WHERE id=ANY($1::text[]) AND attributes ? '__atlasProvinceCode'`,
        [unresolvedIds]
      );
    }
    // Coordinates are authoritative when folder names do not identify a province.
    const provinceNames = regions.filter((region) => region.level === 4);
    const spatialProvinces = provinceBoundaries.features.flatMap((feature) => {
      const name = normalizeRegionText(
        (
          {
            "DI. ACEH": "Aceh",
            "DKI JAKARTA": "Daerah Khusus Ibukota Jakarta",
            "NUSATENGGARA BARAT": "Nusa Tenggara Barat",
            PROBANTEN: "Banten",
          } as Record<string, string>
        )[feature.properties.Propinsi] ?? feature.properties.Propinsi
      );
      const province = provinceNames.find(
        (region) => normalizeRegionText(region.name) === name
      );
      return province
        ? [{ code: province.provinceCode, geometry: feature.geometry }]
        : [];
    });
    await this.db.query(
      `WITH boundaries AS MATERIALIZED (
      SELECT value->>'code' AS code, ST_SetSRID(ST_GeomFromGeoJSON(value->'geometry'),4326) AS geometry
      FROM jsonb_array_elements($1::jsonb)
    ), assigned AS (
      SELECT DISTINCT ON (a.id) a.id,b.code FROM network_assets a JOIN boundaries b
        ON a.geometry && b.geometry AND ST_Covers(b.geometry,ST_PointOnSurface(a.geometry))
      WHERE a.source='kml' ORDER BY a.id,b.code
    ) UPDATE network_assets a SET attributes=COALESCE(a.attributes,'{}'::jsonb)||jsonb_build_object('__atlasProvinceCode',assigned.code,'__atlasProvinceSource','geometry-boundary')
      FROM assigned WHERE a.id=assigned.id AND (a.attributes->>'__atlasProvinceCode' IS DISTINCT FROM assigned.code OR a.attributes->>'__atlasProvinceSource' IS DISTINCT FROM 'geometry-boundary')`,
      [JSON.stringify(spatialProvinces)]
    );
    const { rows: spatialGroups } = await this.db.query<{
      id: string;
      folderPath: string;
      code: string | null;
    }>(
      `SELECT id,attributes->>'folderPath' AS "folderPath",attributes->>'__atlasProvinceCode' AS code FROM network_assets WHERE source='kml' AND attributes ? 'folderPath'`
    );
    const groupCodes = new Map<string, Set<string>>();
    for (const asset of spatialGroups) {
      if (!asset.code) {
        continue;
      }
      const group = normalizeRegionText(kmzGroup(asset.folderPath));
      const codes = groupCodes.get(group) ?? new Set<string>();
      codes.add(asset.code);
      groupCodes.set(group, codes);
    }
    for (const asset of spatialGroups) {
      if (asset.code) {
        continue;
      }
      const codes = groupCodes.get(
        normalizeRegionText(kmzGroup(asset.folderPath))
      );
      if (codes?.size !== 1) {
        continue;
      }
      await this.db.query(
        `UPDATE network_assets SET attributes=attributes||jsonb_build_object('__atlasProvinceCode',$2::text,'__atlasProvinceSource','kmz-group-spatial-consensus') WHERE id=$1`,
        [asset.id, [...codes][0]]
      );
    }
    const { rows } =
      await this.db.query(`SELECT p.code,btrim(p.name) AS name,count(DISTINCT a.id)::int AS "assetCount",
        count(DISTINCT a.attributes->>'folderPath')::int AS "folderCount",
        ST_XMin(ST_Extent(a.geometry)) AS west,ST_YMin(ST_Extent(a.geometry)) AS south,
        ST_XMax(ST_Extent(a.geometry)) AS east,ST_YMax(ST_Extent(a.geometry)) AS north
      FROM indonesia_provinces p JOIN network_assets a ON a.attributes->>'__atlasProvinceCode'=p.code AND a.source='kml'
      GROUP BY p.code,p.name ORDER BY p.name`);
    const { rows: unresolved } =
      await this.db.query(`SELECT count(*)::int AS "assetCount",count(DISTINCT attributes->>'folderPath')::int AS "folderCount"
      FROM network_assets WHERE source='kml' AND attributes ? 'folderPath' AND NOT (attributes ? '__atlasProvinceCode')`);
    return {
      items: rows.map(({ west, south, east, north, ...province }) => ({
        ...province,
        bounds: west === null ? null : [west, south, east, north],
      })),
      unassigned: unresolved[0] ?? { assetCount: 0, folderCount: 0 },
    };
  }
  async listKmzProvinceBoundaries() {
    const { rows } =
      await this.db.query<KmzProvinceBoundary>(`SELECT a.attributes->>'__atlasProvinceCode' AS "provinceCode",btrim(p.name) AS "provinceName",
        ST_AsGeoJSON(ST_SimplifyPreserveTopology(a.geometry,0.0005),5)::json AS geometry
      FROM network_assets a JOIN indonesia_provinces p ON p.code=a.attributes->>'__atlasProvinceCode'
      WHERE a.source='kml' AND a.attributes->>'folderPath' ~* 'FULL[ _]BOUNDRY|FULL[ _]BOUNDARY'
        AND GeometryType(a.geometry) IN ('POLYGON','MULTIPOLYGON')
      ORDER BY p.name,a.name`);
    return {
      features: rows.map(({ provinceCode, provinceName, geometry }) => ({
        geometry,
        properties: { provinceCode, provinceName },
        type: "Feature",
      })),
      type: "FeatureCollection",
    };
  }
  async getKmzIcon(id: string) {
    const { rows } = await this.db.query<{
      mimeType: string;
      content: Buffer;
    }>(
      'SELECT mime_type AS "mimeType",content FROM network_kml_icons WHERE id=$1',
      [id]
    );
    const icon = rows[0];
    if (!icon) {
      throw new NotFoundException("Ikon KMZ tidak ditemukan.");
    }
    return { data: icon.content.toString("base64"), mimeType: icon.mimeType };
  }
  async listMapAssets(
    bounds: [number, number, number, number],
    zoom = 16,
    provinceCode?: string,
    importId?: string,
    company?: string,
    geometryOnly = false,
    province?: string,
    installation?: string,
    segmentsOnly = false,
    includePoints = true,
    overview = false
  ) {
    // Display geometry only; original geometry stays available for editing and exports.
    const tolerance = zoom >= 16 ? 0 : 360 / (512 * 2 ** zoom);
    const coreColumns = geometryOnly ? "" : `
      count(c.id) FILTER (WHERE c.status='Used')::int AS "usedCores",
      count(c.id) FILTER (WHERE c.status='Booked')::int AS "bookedCores",
      count(c.id) FILTER (WHERE c.status='Available')::int AS "idleCores",`;
    const mapOnly = geometryOnly && segmentsOnly;
    const mapAttributes = mapOnly
      ? `jsonb_strip_nulls(jsonb_build_object(
          'name',a.attributes->'name','folderPath',a.attributes->'folderPath',
          'ID_Aset',a.attributes->'ID_Aset','ID Aset',a.attributes->'ID Aset',
          '__mancoreSummary',a.attributes->'__mancoreSummary',
          '__kmlStyle',a.attributes->'__kmlStyle','Spesifikasi',a.attributes->'Spesifikasi',
          'Splitter',a.attributes->'Splitter','Tipe Perangkat',a.attributes->'Tipe Perangkat',
          'assetKind',a.attributes->'assetKind','routeType',a.attributes->'routeType',
          'lineColor',a.attributes->'lineColor','source',a.attributes->'source'
        ))`
      : "(a.attributes - '__mancore')";
    const assetColumns = overview
      ? `a.id,a.name,a.asset_type AS "assetType",a.cable_type AS "cableType",
        ST_AsGeoJSON(ST_Simplify(a.geometry,$5::float8,true),6)::json AS geometry,
        jsonb_build_object('routeType',a.attributes->'routeType') AS attributes`
      : mapOnly
      ? `a.id,a.name,a.asset_type AS "assetType",a.source,a.cable_type AS "cableType",
        a.total_cores AS "totalCores",
        ST_AsGeoJSON(CASE WHEN $5::float8 > 0 THEN ST_SimplifyPreserveTopology(a.geometry,$5::float8) ELSE a.geometry END,6)::json AS geometry,
        ${mapAttributes} AS attributes`
      : `a.id,a.name,a.area,a.asset_type AS "assetType",a.source,a.cable_type AS "cableType",
        a.installation,a.road_side AS side,a.pole,a.pole_height AS "poleHeight",a.odc,a.odp,a.total_cores AS "totalCores",
        ${coreColumns}
        ST_AsGeoJSON(CASE WHEN $5::float8 > 0 THEN ST_SimplifyPreserveTopology(a.geometry,$5::float8) ELSE a.geometry END,6)::json AS geometry,
        GeometryType(a.geometry) AS "geometryType",${mapAttributes} AS attributes,a.created_at AS "createdAt"`;
    const coreJoin = geometryOnly ? "" : "LEFT JOIN network_core_booking_status c ON c.asset_id=a.id";
    const grouping = geometryOnly ? "" : "GROUP BY a.id";
    const sql = `SELECT ${assetColumns}
      FROM network_assets a ${coreJoin} ${mapImportJoin}
      LEFT JOIN indonesia_provinces p ON $9::text IS NOT NULL AND p.code=a.attributes->>'__atlasProvinceCode'
      LEFT JOIN LATERAL (
        SELECT l.details->>'fileName' AS file_name
        FROM audit_logs l
        WHERE $8::text IS NOT NULL
          AND l.action='NETWORK_IMPORTED' AND l.entity_type='NETWORK_IMPORT'
          AND l.details->>'source'='kml/kmz' AND l.entity_id=${assetImportId}
        ORDER BY l.id LIMIT 1
      ) package_import ON true
      WHERE a.geometry && ST_MakeEnvelope($1,$2,$3,$4,4326)
        AND ST_Intersects(a.geometry,ST_MakeEnvelope($1,$2,$3,$4,4326))
        AND ($6::text IS NULL OR ${provinceMatch(6)})
        AND ($7::text IS NULL OR ${mapImportId}=ANY(string_to_array($7, ',')))
        AND ($8::text IS NULL OR CASE WHEN $8='__unassigned__'
          THEN ${assetCompany} IS NULL
          ELSE lower(${assetCompany})=lower($8) END)
        AND ($9::text IS NULL OR ${dashboardProvince}=$9)
        AND ($10::text IS NULL OR (${dashboardInstallation})=$10)
        AND (NOT $11::boolean OR a.asset_type='segment')
        AND ($12::boolean OR GeometryType(a.geometry) NOT IN ('POINT','MULTIPOINT'))
      ${grouping} ${overview ? "" : "ORDER BY a.name"}`;
    const params = [...bounds, tolerance, provinceCode ?? null, importId ?? null, company ?? null, province?.trim() || null, installation?.trim() || null, segmentsOnly, includePoints];
    const { rows } = overview
      ? await this.db.transaction(async (client) => {
          await client.query("SET LOCAL jit = off");
          return client.query<AssetRecord>(sql, params);
        })
      : await this.db.query<AssetRecord>(sql, params);
    if (geometryOnly) {
      return rows;
    }
    const pattern = new RegExp((await this.getCableNamePattern()).pattern);
    return rows.map((asset) => ({
      ...asset,
      nameValid: pattern.test(asset.name),
    }));
  }
  async createPointAsset(
    body: {
      name?: unknown;
      kind?: unknown;
      longitude?: unknown;
      latitude?: unknown;
      area?: unknown;
      poleHeight?: unknown;
    },
    userId: string
  ) {
    const kinds = ["OLT", "JOINT_CLOSURE", "HANDHOLE", "ODC", "ODP", "POLE"];
    const kind = typeof body.kind === "string" ? body.kind : "";
    const longitude = body.longitude;
    const latitude = body.latitude;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const area = typeof body.area === "string" ? body.area.trim() : "";
    const poleHeight =
      body.poleHeight === "7 m" || body.poleHeight === "9 m"
        ? body.poleHeight
        : null;
    if (!kinds.includes(kind)) {
      throw new BadRequestException({
        message: "Jenis aset FTTH tidak valid.",
      });
    }
    if (kind === "POLE" && !poleHeight) {
      throw new BadRequestException({
        message: "Tinggi tiang harus 7 m atau 9 m.",
      });
    }
    if (!name || name.length > 150) {
      throw new BadRequestException({
        message: "Nama aset wajib diisi, maksimal 150 karakter.",
      });
    }
    if (area.length > 300) {
      throw new BadRequestException({
        message: "Wilayah maksimal 300 karakter.",
      });
    }
    if (
      typeof longitude !== "number" ||
      typeof latitude !== "number" ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      Math.abs(longitude) > 180 ||
      Math.abs(latitude) > 90
    ) {
      throw new BadRequestException({ message: "Koordinat aset tidak valid." });
    }
    const id = randomUUID();
    const category =
      kind === "JOINT_CLOSURE" ? "JC" : kind === "HANDHOLE" ? "HANDHOLE" : kind;
    const attributes = {
      assetKind: kind,
      folderPath: `FTTH / ${category}`,
      source: "address-analysis",
    };
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO network_assets(id,name,asset_type,source,area,cable_type,installation,road_side,pole,pole_height,attributes,geometry,source_geometry)
        VALUES($1,$2,'asset','managed',$3,'Fiber Optic','Aerial','Kiri',$4,$5,$6::jsonb,ST_SetSRID(ST_MakePoint($7,$8),4326),$9::jsonb)`,
        [
          id,
          name,
          area,
          kind === "POLE" ? name : "",
          poleHeight,
          JSON.stringify(attributes),
          longitude,
          latitude,
          JSON.stringify({ coordinates: [longitude, latitude], type: "Point" }),
        ]
      );
      await audit(client, userId, "FTTH_ASSET_CREATED", "ASSET", id, {
        area,
        kind,
        latitude,
        longitude,
        poleHeight,
      });
    });
    return { area, id, kind, latitude, longitude, name, poleHeight };
  }
  async saveFtthDesign(
    input: unknown,
    userId: string,
    areaInput: unknown,
    sourceInput?: {
      analysisId?: unknown;
      row?: unknown;
    }
  ) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 500) {
      throw new BadRequestException({
        message: "Desain harus memiliki 1–500 fitur.",
      });
    }
    const area = typeof areaInput === "string" ? areaInput.trim() : "";
    if (area.length > 300) {
      throw new BadRequestException({
        message: "Wilayah maksimal 300 karakter.",
      });
    }
    const sourceAnalysisId =
      typeof sourceInput?.analysisId === "string" ? sourceInput.analysisId : "";
    const sourceRow = Number(sourceInput?.row);
    if (
      (!sourceAnalysisId && sourceInput?.row !== undefined) ||
      (sourceInput?.row !== undefined &&
        (!Number.isInteger(sourceRow) || sourceRow < 1))
    ) {
      throw new BadRequestException({
        message: "Asal draft analisis tidak valid.",
      });
    }
    const kinds = [
      "OLT",
      "JOINT_CLOSURE",
      "HANDHOLE",
      "ODC",
      "ODP",
      "POLE",
      "ROUTE",
    ];
    const designId = randomUUID();
    const features = input.map((value) => {
      if (!value || typeof value !== "object") {
        throw new BadRequestException({ message: "Fitur desain tidak valid." });
      }
      const feature = value as {
        kind?: unknown;
        name?: unknown;
        poleHeight?: unknown;
        routeType?: unknown;
        designAnchor?: unknown;
        geometry?: unknown;
      };
      const kind = String(feature.kind ?? "");
      const name = String(feature.name ?? "").trim();
      const poleHeight =
        feature.poleHeight === "7 m" || feature.poleHeight === "9 m"
          ? feature.poleHeight
          : null;
      const geometry = feature.geometry as
        | {
            type?: unknown;
            coordinates?: unknown;
          }
        | undefined;
      if (
        !(kinds.includes(kind) && name) ||
        name.length > 150 ||
        !geometry ||
        !["Point", "LineString"].includes(String(geometry.type)) ||
        !Array.isArray(geometry.coordinates)
      ) {
        throw new BadRequestException({
          message: "Jenis, nama, atau geometri desain tidak valid.",
        });
      }
      const coordinates = geometry.coordinates as unknown[];
      const points = geometry.type === "Point" ? [coordinates] : coordinates;
      if (
        (geometry.type === "Point" && coordinates.length < 2) ||
        (geometry.type === "LineString" &&
          (coordinates.length < 2 || coordinates.length > 2000)) ||
        points.some(
          (point) =>
            !Array.isArray(point) ||
            point.length < 2 ||
            typeof point[0] !== "number" ||
            typeof point[1] !== "number" ||
            !Number.isFinite(point[0]) ||
            !Number.isFinite(point[1]) ||
            Math.abs(point[0]) > 180 ||
            Math.abs(point[1]) > 90
        )
      ) {
        throw new BadRequestException({
          message: "Koordinat desain tidak valid.",
        });
      }
      if ((kind === "ROUTE") !== (geometry.type === "LineString")) {
        throw new BadRequestException({
          message:
            "Fitur kabel harus berupa jalur garis; aset perangkat harus berupa titik.",
        });
      }
      if (
        feature.designAnchor === true &&
        (kind === "ROUTE" || geometry.type !== "Point")
      ) {
        throw new BadRequestException({
          message: "Titik pusat radius desain harus berupa aset titik.",
        });
      }
      if (kind === "POLE" && !poleHeight) {
        throw new BadRequestException({
          message: "Setiap tiang draft harus memiliki tinggi 7 m atau 9 m.",
        });
      }
      const routeType =
        kind === "ROUTE" &&
        (feature.routeType === "FEEDER" || feature.routeType === "DISTRIBUTION")
          ? feature.routeType
          : null;
      if (kind === "ROUTE" && !routeType) {
        throw new BadRequestException({
          message: "Jenis jalur FTTH harus feeder atau distribusi.",
        });
      }
      const category =
        kind === "JOINT_CLOSURE"
          ? "JC"
          : kind === "HANDHOLE"
            ? "HANDHOLE"
            : kind;
      const attributes = {
        assetKind: kind,
        coverageRadiusMeters:
          feature.designAnchor === true || kind === "OLT" ? 500 : undefined,
        designAnchor: feature.designAnchor === true || undefined,
        folderPath: `FTTH Draft / ${designId} / ${category}`,
        ftthDesignId: designId,
        lineColor:
          routeType === "FEEDER"
            ? "#ff0000"
            : routeType === "DISTRIBUTION"
              ? "#a000ff"
              : undefined,
        poleHeight,
        routeType,
        source: "ftth-design",
      };
      return {
        attributes: JSON.stringify(attributes),
        designAnchor: feature.designAnchor === true,
        geometry,
        geometryJson: JSON.stringify({ coordinates, type: geometry.type }),
        id: randomUUID(),
        kind,
        name,
        poleHeight,
        routeType,
      };
    });
    const historyId = await this.db.transaction(async (client) => {
      if (sourceAnalysisId) {
        const { rows: parent } = await client.query(
          "SELECT h.analysis_type,h.result,j.id AS job_id FROM analysis_history h LEFT JOIN analysis_bulk_jobs j ON j.history_id=h.id WHERE h.id=$1 AND h.user_id=$2 AND h.analysis_type IN ('ADDRESS','BULK') FOR UPDATE OF h",
          [sourceAnalysisId, userId]
        );
        if (!parent.length) {
          throw new NotFoundException({
            message: "Riwayat analisis tidak ditemukan.",
          });
        }
        if (
          parent[0].analysis_type === "ADDRESS" &&
          sourceInput?.row !== undefined
        ) {
          throw new BadRequestException({
            message: "Analisis alamat tunggal tidak memakai nomor baris.",
          });
        }
        if (parent[0].analysis_type === "BULK") {
          if (!Number.isInteger(sourceRow) || sourceRow < 1) {
            throw new BadRequestException({
              message: "Nomor baris analisis massal tidak valid.",
            });
          }
          const asyncRow = parent[0].job_id
            ? await client.query(
                "SELECT 1 FROM analysis_bulk_job_rows WHERE job_id=$1 AND row_number=$2 AND status='OK'",
                [parent[0].job_id, sourceRow]
              )
            : { rows: [] };
          if (
            !asyncRow.rows.length &&
            !(
              Array.isArray(parent[0].result?.rows) &&
              parent[0].result.rows.some(
                (row: { row?: number }) => Number(row.row) === sourceRow
              )
            )
          ) {
            throw new NotFoundException({
              message:
                "Baris analisis massal tidak ditemukan atau belum berhasil.",
            });
          }
        }
      }
      for (const feature of features) {
        const isRoute = feature.kind === "ROUTE";
        await client.query(
          `INSERT INTO network_assets(id,name,asset_type,source,area,cable_type,installation,road_side,pole_height,attributes,geometry,source_geometry)
          VALUES($1,$2,$3,'managed',$4,'Fiber Optic','Aerial','Kiri',$5,$6::jsonb,ST_SetSRID(ST_GeomFromGeoJSON($7),4326),$7::jsonb)`,
          [
            feature.id,
            feature.name,
            isRoute ? "segment" : "asset",
            area,
            feature.poleHeight,
            feature.attributes,
            feature.geometryJson,
          ]
        );
      }
      await client.query(
        `INSERT INTO network_asset_relations(segment_id,asset_id,kind)
        SELECT route.id, point.id, point.attributes->>'assetKind'
        FROM network_assets route
        JOIN network_assets point ON point.attributes->>'ftthDesignId'=route.attributes->>'ftthDesignId'
          AND point.attributes->>'assetKind' IN ('POLE','ODC','ODP')
          AND ST_DWithin(route.geometry::geography,point.geometry::geography,1)
        WHERE route.attributes->>'ftthDesignId'=$1 AND route.attributes->>'assetKind'='ROUTE'
        ON CONFLICT DO NOTHING`,
        [designId]
      );
      const historyTitle = `Draft FTTH · ${area || "Lokasi analisis"}`.slice(
        0,
        300
      );
      const historyInput = {
        area,
        designId,
        ...(sourceAnalysisId ? { sourceAnalysisId, sourceRow } : {}),
      };
      const historyResult = {
        assetCount: features.filter((feature) => feature.kind !== "ROUTE")
          .length,
        designId,
        features: features.map(
          ({ kind, name, poleHeight, routeType, designAnchor, geometry }) => ({
            designAnchor,
            geometry,
            kind,
            name,
            poleHeight,
            routeType,
          })
        ),
        routeCount: features.filter((feature) => feature.kind === "ROUTE")
          .length,
        savedCount: features.length,
      };
      const { rows: historyRows } = await client.query(
        `INSERT INTO analysis_history(user_id,analysis_type,title,input,result)
        VALUES($1,'FTTH_DESIGN',$2,$3::jsonb,$4::jsonb) RETURNING id`,
        [
          userId,
          historyTitle,
          JSON.stringify(historyInput),
          JSON.stringify(historyResult),
        ]
      );
      await audit(
        client,
        userId,
        "FTTH_DESIGN_CREATED",
        "FTTH_DESIGN",
        features[0].id,
        {
          featureCount: features.length,
          kinds: [...new Set(features.map((feature) => feature.kind))],
        }
      );
      return historyRows[0].id as string;
    });
    return { designId, historyId, savedCount: features.length };
  }
  async assetGeometry(id: string) {
    const { rows } = await this.db.query(
      `SELECT COALESCE(source_geometry,ST_AsGeoJSON(geometry)::jsonb) AS geometry,
        attributes->>'__atlasProvinceCode' AS "provinceCode" FROM network_assets WHERE id=$1`,
      [id]
    );
    if (!rows.length) {
      throw new NotFoundException({ message: "Aset tidak ditemukan." });
    }
    return rows[0];
  }
  async updateAsset(
    id: string,
    body: Record<string, unknown>,
    userId: string,
    cableOnly = false
  ) {
    if (
      cableOnly &&
      Object.keys(body).some(
        (key) =>
          !["area", "cableType", "totalCores", "installation", "side"].includes(
            key
          )
      )
    ) {
      throw new ForbiddenException({
        message: "Hanya detail kabel yang dapat diubah.",
      });
    }
    const validInstallation = ["Aerial", "Burial"].includes(
      String(body.installation)
    );
    const validSide = ["Kiri", "Kanan"].includes(String(body.side));
    const total = Number(body.totalCores);
    if (body.installation !== undefined && !validInstallation) {
      throw new BadRequestException({
        message: "Metode instalasi harus Aerial atau Burial.",
      });
    }
    if (body.side !== undefined && !validSide) {
      throw new BadRequestException({
        message: "Sisi jalan harus Kiri atau Kanan.",
      });
    }
    if (
      body.poleHeight !== undefined &&
      body.poleHeight !== null &&
      !["7 m", "9 m"].includes(String(body.poleHeight))
    ) {
      throw new BadRequestException({
        message: "Tinggi tiang harus 7 m atau 9 m.",
      });
    }
    if (
      body.totalCores !== undefined &&
      (!Number.isInteger(total) || total < 0 || total > 4096)
    ) {
      throw new BadRequestException({
        message: "Jumlah core harus bilangan bulat 0–4096.",
      });
    }
    for (const key of ["name", "area", "cableType", "pole", "odc", "odp"]) {
      if (
        body[key] !== undefined &&
        (typeof body[key] !== "string" || String(body[key]).length > 500)
      ) {
        throw new BadRequestException({
          message: "Informasi aset harus berupa teks maksimal 500 karakter.",
        });
      }
    }
    await this.db.transaction(async (client) => {
      const { rows: locked } = await client.query(
        "SELECT id,asset_type FROM network_assets WHERE id=$1 FOR UPDATE",
        [id]
      );
      if (!locked.length) {
        throw new NotFoundException({ message: "Aset tidak ditemukan." });
      }
      if (cableOnly && locked[0].asset_type !== "segment") {
        throw new ForbiddenException({
          message: "Hanya detail kabel yang dapat diubah.",
        });
      }
      if (body.totalCores !== undefined && locked[0].asset_type !== "segment") {
        throw new BadRequestException({
          message: "Kapasitas core hanya dapat diatur pada segmen kabel.",
        });
      }
      await client.query(
        `UPDATE network_assets SET
        name=COALESCE($2,name), area=COALESCE($3,area), cable_type=COALESCE($4,cable_type),
        installation=CASE WHEN $5 THEN $6 ELSE installation END, road_side=CASE WHEN $7 THEN $8 ELSE road_side END,
        pole=COALESCE($9,pole), pole_height=CASE WHEN $10 THEN $11 ELSE pole_height END,
        odc=COALESCE($12,odc), odp=COALESCE($13,odp), updated_at=now()
        WHERE id=$1`,
        [
          id,
          body.name ?? null,
          body.area ?? null,
          body.cableType ?? null,
          body.installation !== undefined,
          validInstallation ? body.installation : "Aerial",
          body.side !== undefined,
          validSide ? body.side : "Kiri",
          body.pole ?? null,
          body.poleHeight !== undefined,
          body.poleHeight ?? null,
          body.odc ?? null,
          body.odp ?? null,
        ]
      );
      if (body.totalCores !== undefined) {
        await this.setCoreCount(client, id, total);
        await allocateWaiting(client, id, userId);
      }
      await audit(client, userId, "ASSET_UPDATED", "ASSET", id, {
        fields: Object.keys(body),
      });
    });
    return (await this.listAssets()).find((asset) => asset.id === id);
  }
  async listRelations(segmentId: string) {
    const { rows: segment } = await this.db.query(
      "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment'",
      [segmentId]
    );
    if (!segment.length) {
      throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    const { rows } = await this.db.query(
      `SELECT r.asset_id AS "assetId",r.kind,a.name,a.area,a.pole_height AS "poleHeight"
      FROM network_asset_relations r JOIN network_assets a ON a.id=r.asset_id
      WHERE r.segment_id=$1 ORDER BY r.kind,a.name,a.id`,
      [segmentId]
    );
    return rows;
  }
  async saveRelations(segmentId: string, input: unknown, userId: string) {
    if (!Array.isArray(input) || input.length > 1000) {
      throw new BadRequestException({
        message: "Relasi harus berupa daftar, maksimal 1.000 aset.",
      });
    }
    const relations = input.map((entry) => {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.assetId !== "string" ||
        !["POLE", "ODC", "ODP"].includes(entry.kind)
      ) {
        throw new BadRequestException({
          message:
            "Relasi harus memiliki assetId dan jenis POLE, ODC, atau ODP.",
        });
      }
      return { assetId: entry.assetId as string, kind: entry.kind as string };
    });
    if (
      new Set(relations.map((entry) => `${entry.kind}:${entry.assetId}`))
        .size !== relations.length
    ) {
      throw new BadRequestException({
        message: "Relasi aset tidak boleh duplikat.",
      });
    }
    await this.db.transaction(async (client) => {
      const { rows: segment } = await client.query(
        "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment' FOR UPDATE",
        [segmentId]
      );
      if (!segment.length) {
        throw new NotFoundException({ message: "Segmen tidak ditemukan." });
      }
      const ids = [...new Set(relations.map((entry) => entry.assetId))].sort();
      if (ids.length) {
        const { rows: points } = await client.query(
          "SELECT id FROM network_assets WHERE id=ANY($1::text[]) AND asset_type='asset' AND GeometryType(geometry)='POINT' ORDER BY id FOR UPDATE",
          [ids]
        );
        if (points.length !== ids.length) {
          throw new BadRequestException({
            message:
              "Pilih aset titik yang masih tersedia; segmen dan boundary tidak dapat dijadikan relasi.",
          });
        }
      }
      await client.query(
        "DELETE FROM network_asset_relations WHERE segment_id=$1",
        [segmentId]
      );
      for (const entry of relations) {
        await client.query(
          "INSERT INTO network_asset_relations(segment_id,asset_id,kind) VALUES($1,$2,$3)",
          [segmentId, entry.assetId, entry.kind]
        );
      }
      await audit(
        client,
        userId,
        "ASSET_RELATIONS_UPDATED",
        "ASSET",
        segmentId,
        { relations }
      );
    });
    return this.listRelations(segmentId);
  }
  async listCores(assetId: string) {
    const { rows: segment } = await this.db.query(
      "SELECT id,total_cores AS \"totalCores\" FROM network_assets WHERE id=$1 AND asset_type='segment'",
      [assetId]
    );
    if (!segment.length) {
      throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    const totalCores = Number(segment[0].totalCores);
    if (Number.isInteger(totalCores) && totalCores > 0) {
      // Older KMZ imports stored capacity before per-core rows were materialized.
      // Fill only missing rows; existing statuses and connections remain untouched.
      await this.db.query(
        `INSERT INTO network_cores(asset_id,core_number)
         SELECT $1,n FROM generate_series(1,$2::integer) n
         ON CONFLICT (asset_id,core_number) DO NOTHING`,
        [assetId, totalCores]
      );
    }
    const { rows } = await this.db.query(
      `SELECT c.core_number AS "coreNumber",booking_status.status,
        CASE WHEN nea.segment_id IS NULL AND ea.id IS NULL THEN NULL ELSE jsonb_build_object(
          'nodeAssetId',COALESCE(ea.node_asset_id,nea.node_asset_id),'nodeAssetName',COALESCE(na.name,ena.name),
          'nodeAssetType',na.attributes->>'Tipe Perangkat','longitude',ST_X(na.geometry)::float8,'latitude',ST_Y(na.geometry)::float8,
          'verificationStatus',nea.verification_status,'endpointSource',nea.source,'endpointNote',nea.note,
          'connectionType',ea.connection_type,'closureAction',ea.closure_action,'peerSegmentId',pa.asset_id,'peerSegmentName',pas.name,
          'peerCoreNumber',pa.core_number,'peerSide',ea.peer_side,'peerRouteMeasureM',ea.peer_route_measure_m,'peerRoutePhysicalSide',ea.peer_route_physical_side,
          'connectionGroupId',ea.connection_group_id,'portReference',ea.port_reference,
          'connectionVerificationStatus',ea.verification_status,'connectionSource',ea.source,'connectionNote',ea.note
        ) END AS "endA",
        CASE WHEN neb.segment_id IS NULL AND eb.id IS NULL THEN NULL ELSE jsonb_build_object(
          'nodeAssetId',COALESCE(eb.node_asset_id,neb.node_asset_id),'nodeAssetName',COALESCE(nb.name,enb.name),
          'nodeAssetType',nb.attributes->>'Tipe Perangkat','longitude',ST_X(nb.geometry)::float8,'latitude',ST_Y(nb.geometry)::float8,
          'verificationStatus',neb.verification_status,'endpointSource',neb.source,'endpointNote',neb.note,
          'connectionType',eb.connection_type,'closureAction',eb.closure_action,'peerSegmentId',pb.asset_id,'peerSegmentName',pbs.name,
          'peerCoreNumber',pb.core_number,'peerSide',eb.peer_side,'peerRouteMeasureM',eb.peer_route_measure_m,'peerRoutePhysicalSide',eb.peer_route_physical_side,
          'connectionGroupId',eb.connection_group_id,'portReference',eb.port_reference,
          'connectionVerificationStatus',eb.verification_status,'connectionSource',eb.source,'connectionNote',eb.note
        ) END AS "endB",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id',middle.id,'nodeAssetId',middle.node_asset_id,'nodeAssetName',middleNode.name,
            'nodeAssetType',middleNode.attributes->>'Tipe Perangkat','routeMeasureM',middle.route_measure_m,
            'routePhysicalSide',middle.route_physical_side,
            'connectionType',middle.connection_type,'closureAction',middle.closure_action,'peerSegmentId',middlePeer.asset_id,
            'peerSegmentName',middlePeerAsset.name,'peerCoreNumber',middlePeer.core_number,
            'peerSide',middle.peer_side,'peerRouteMeasureM',middle.peer_route_measure_m,
            'peerRoutePhysicalSide',middle.peer_route_physical_side,
            'connectionGroupId',middle.connection_group_id,'portReference',middle.port_reference,
            'verificationStatus',middle.verification_status,'source',middle.source,'note',middle.note
          ) ORDER BY middle.route_measure_m,middle.node_asset_id)
          FROM network_core_end_connections middle
          JOIN network_assets middleNode ON middleNode.id=middle.node_asset_id
          LEFT JOIN network_cores middlePeer ON middlePeer.id=middle.peer_core_id
          LEFT JOIN network_assets middlePeerAsset ON middlePeerAsset.id=middlePeer.asset_id
          WHERE middle.core_id=c.id AND middle.side='R'
        ),'[]'::jsonb) AS "midspanConnections",
        c.connected_asset_id AS "legacyConnectedAssetId",c.connected_side AS "legacyConnectedSide",legacy.name AS "legacyConnectedAssetName",
        b.id AS "bookingId",b.customer,b.pic_customer AS "picCustomer",b.pic_presales AS "picPresales",b.expires_at AS "expiresAt",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('bookingId',section.booking_id,'customer',section_booking.customer,
          'status',section.status,'startMeters',section.start_m,'endMeters',section.end_m)
          ORDER BY section.start_m,section.end_m,section.booking_id)
          FROM booking_core_sections section JOIN bookings section_booking ON section_booking.id=section.booking_id
          WHERE section.core_id=c.id AND section.status IN ('Booked','Used')),'[]'::jsonb) AS "sectionBookings"
      FROM network_cores c LEFT JOIN booking_cores bc ON bc.core_id=c.id LEFT JOIN bookings b ON b.id=bc.booking_id
      LEFT JOIN network_core_booking_status booking_status ON booking_status.id=c.id
      LEFT JOIN network_assets legacy ON legacy.id=c.connected_asset_id
      LEFT JOIN network_segment_endpoints nea ON nea.segment_id=c.asset_id AND nea.side='A'
      LEFT JOIN network_assets na ON na.id=nea.node_asset_id
      LEFT JOIN network_core_end_connections ea ON ea.core_id=c.id AND ea.side='A'
      LEFT JOIN network_assets ena ON ena.id=ea.node_asset_id
      LEFT JOIN network_cores pa ON pa.id=ea.peer_core_id
      LEFT JOIN network_assets pas ON pas.id=pa.asset_id
      LEFT JOIN network_segment_endpoints neb ON neb.segment_id=c.asset_id AND neb.side='B'
      LEFT JOIN network_assets nb ON nb.id=neb.node_asset_id
      LEFT JOIN network_core_end_connections eb ON eb.core_id=c.id AND eb.side='B'
      LEFT JOIN network_assets enb ON enb.id=eb.node_asset_id
      LEFT JOIN network_cores pb ON pb.id=eb.peer_core_id
      LEFT JOIN network_assets pbs ON pbs.id=pb.asset_id
      WHERE c.asset_id=$1 ORDER BY c.core_number`,
      [assetId]
    );
    return rows;
  }

  async coreInventory(assetId: string) {
    return this.db.transaction(async client => {
      const { rows } = await client.query(
        `SELECT total_cores AS "totalCores" FROM network_assets WHERE id=$1 AND asset_type='segment' FOR UPDATE`, [assetId]);
      if (!rows[0]) throw new NotFoundException("Kabel tidak ditemukan.");
      await client.query(`INSERT INTO network_cores(asset_id,core_number)
        SELECT $1,n FROM generate_series(1,$2::integer) n ON CONFLICT(asset_id,core_number) DO NOTHING`,
        [assetId, rows[0].totalCores]);
      return inventory(client, assetId);
    });
  }

  async traceCore(assetId: string, coreNumber: number, circuitId?: string, startSide?: string, upstream = false, odpPort?: string) {
    if (!Number.isInteger(coreNumber) || coreNumber < 1) throw new BadRequestException("Nomor core tidak valid.");
    if ((startSide && startSide !== "A" && startSide !== "B") || (circuitId && circuitId.length > 100)) {
      throw new BadRequestException("Pilihan penelusuran core tidak valid.");
    }
    return this.db.transaction(async client => {
      const loadCore = async (segmentId: string, number: number): Promise<TraceCoreNode | null> => {
        const { rows } = await client.query(`SELECT a.id AS "assetId",COALESCE(NULLIF(NULLIF(btrim(a.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(a.attributes->>'ID Aset'),''),'-'),a.name) AS "assetName",a.total_cores AS "totalCores",
          a.core_revision AS revision,a.attributes,a.name AS "mapName",a.source,ST_Length(a.geometry::geography) AS "lengthMeters",
          ST_AsGeoJSON(a.geometry)::json AS geometry,c.id AS "coreId",c.core_number AS "coreNumber",
          COALESCE(s.status,c.status,'Available') AS status,
          COALESCE((SELECT jsonb_agg(jsonb_build_object('side',endpoint.side,'assetId',endpoint.node_asset_id,
            'name',endpoint_node.name,'longitude',ST_X(endpoint_node.geometry),'latitude',ST_Y(endpoint_node.geometry)) ORDER BY endpoint.side)
            FROM network_segment_endpoints endpoint JOIN network_assets endpoint_node ON endpoint_node.id=endpoint.node_asset_id
            WHERE endpoint.segment_id=a.id),'[]'::jsonb) AS endpoints,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'id',e.id,'connectionGroupId',e.connection_group_id,'side',e.side,
            'routeMeasureM',e.route_measure_m,'routePhysicalSide',e.route_physical_side,
            'connectionType',e.connection_type,'closureAction',e.closure_action,'nodeAssetId',e.node_asset_id,'nodeAssetName',n.name,
            'longitude',ST_X(n.geometry),'latitude',ST_Y(n.geometry),'portReference',e.port_reference,'portPatch',e.port_patch,
            'closureMancore',CASE WHEN a.attributes->'__mancore'->>'kind'='wholesale' THEN n.attributes->'__mancore' END,
            'peerAttributes',CASE WHEN a.attributes->'__mancore'->>'kind'='wholesale' THEN pa.attributes END,
            'verificationStatus',e.verification_status,'peerAssetId',p.asset_id,'peerAssetName',COALESCE(NULLIF(NULLIF(btrim(pa.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(pa.attributes->>'ID Aset'),''),'-'),pa.name),
            'peerCoreId',p.id,'peerCoreNumber',p.core_number,'peerSide',e.peer_side,
            'peerRouteMeasureM',e.peer_route_measure_m,'peerRoutePhysicalSide',e.peer_route_physical_side,
            'reciprocalRecorded',EXISTS(SELECT 1 FROM network_core_end_connections reciprocal
              WHERE reciprocal.connection_group_id=e.connection_group_id
                AND reciprocal.core_id=e.peer_core_id AND reciprocal.peer_core_id=e.core_id
                AND reciprocal.node_asset_id=e.node_asset_id AND reciprocal.side=e.peer_side
                AND reciprocal.peer_side=e.side
                AND reciprocal.route_measure_m IS NOT DISTINCT FROM e.peer_route_measure_m
                AND reciprocal.peer_route_measure_m IS NOT DISTINCT FROM e.route_measure_m
                AND reciprocal.route_physical_side IS NOT DISTINCT FROM e.peer_route_physical_side
                AND reciprocal.peer_route_physical_side IS NOT DISTINCT FROM e.route_physical_side)
          ) ORDER BY e.side,e.route_measure_m,e.id)
            FROM network_core_end_connections e JOIN network_assets n ON n.id=e.node_asset_id
            LEFT JOIN network_cores p ON p.id=e.peer_core_id LEFT JOIN network_assets pa ON pa.id=p.asset_id
            WHERE e.core_id=c.id),'[]'::jsonb) AS connections
          FROM network_assets a JOIN network_cores c ON c.asset_id=a.id
          LEFT JOIN network_core_booking_status s ON s.id=c.id
          WHERE a.id=$1 AND a.asset_type='segment' AND c.core_number=$2`, [segmentId, number]);
        const asset = rows[0];
        if (!asset) return null;
        const config = readTubeConfig(asset.attributes ?? {});
        const mancore = mancorePortRecord(asset.attributes ?? {},config,number);
        const physical = (asset.connections as (TraceCoreNode["connections"][number] & {
          closureMancore?: unknown; peerAttributes?: Record<string, unknown>;
        })[]).map(({ closureMancore, peerAttributes, ...edge }) => {
          if (!closureMancore || !peerAttributes || !edge.peerCoreNumber || !mancore?.segment) return edge;
          const peerConfig = readTubeConfig(peerAttributes);
          const peer = mancorePortRecord(peerAttributes, peerConfig, edge.peerCoreNumber);
          if (!peer?.segment) return edge;
          const spliceLoss = measuredSpliceLoss({ __mancore: closureMancore },
            { segment: mancore.segment, number, config },
            { segment: peer.segment, number: edge.peerCoreNumber, config: peerConfig },
            mancore.circuitId ?? circuitId);
          return { ...edge, spliceLoss };
        });
        const patchedCircuit = [...new Set(physical.flatMap(connection => connection.portPatch?.circuitId ? [connection.portPatch.circuitId] : []))];
        const ftth = asset.attributes?.__mancore?.kind === "ftth";
        const uplink = ftth ? await readOltUplink(client, uplinkAssetKey(segmentId, asset.attributes), number) : null;
        const imported = (Array.isArray(asset.attributes?.__mancoreImportedEdges) ? asset.attributes.__mancoreImportedEdges : []) as
          (TraceCoreNode["connections"][number] & { number: number })[];
        const candidates = imported.filter(edge => edge.number === number);
        const { rows: blocked } = candidates.length ? await client.query<{ id: string }>(`
          SELECT edge.id FROM jsonb_to_recordset($1::jsonb) AS edge(
            id text,side text,"nodeAssetId" text,"routePhysicalSide" text,"peerAssetId" text,"peerCoreNumber" integer,
            "peerSide" text,"peerRoutePhysicalSide" text)
          WHERE EXISTS (SELECT 1 FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
            WHERE ((c.id=$2 AND e.side=edge.side AND (e.side<>'R' OR
              (e.node_asset_id=edge."nodeAssetId" AND (e.route_physical_side IS NULL OR e.route_physical_side=edge."routePhysicalSide"))))
              OR (c.asset_id=edge."peerAssetId" AND c.core_number=edge."peerCoreNumber" AND e.side=edge."peerSide" AND
                (e.side<>'R' OR (e.node_asset_id=edge."nodeAssetId" AND
                  (e.route_physical_side IS NULL OR e.route_physical_side=edge."peerRoutePhysicalSide"))))))`,
          [JSON.stringify(candidates),asset.coreId]) : {rows:[]};
        const blockedIds = new Set(blocked.map(edge => edge.id));
        const uplinkConnection = uplink ? [{
          id: `olt:${segmentId}:${number}`, side: uplink.side, connectionType: "device_port" as const,
          nodeAssetId: uplink.otbKey, nodeAssetName: `${uplink.otbName} · Port ${uplink.otbPort} → ${uplink.splitter} / ${uplink.output} → ${uplink.olt} / PON ${uplink.pon}`,
          portReference: uplink.otbPort, verificationStatus: "confirmed", reciprocalRecorded: true,
        }] : [];
        return { ...asset, config, ...tubeReference(number, config),
          circuitId: mancore?.circuitId ?? (patchedCircuit.length === 1 ? patchedCircuit[0] : undefined),
          origin: ftth ? mancore?.reference : undefined,
          mancoreKind: asset.attributes?.__mancore?.kind,
          uplink,
          wholesale: asset.attributes?.__mancore?.kind === "wholesale" ?
            {nodeA:mancore?.nodeA,nodeB:mancore?.nodeB,otbA:mancore?.otbA,otbB:mancore?.otbB} : undefined,
          attenuation: mancore?.attenuation,
          connections: [...physical.filter(edge => !uplink || edge.side !== uplink.side || edge.connectionType !== "device_port"),
            ...candidates.filter(edge => !blockedIds.has(edge.id) && edge.side !== uplink?.side),
            ...uplinkConnection,...await traceSplitterConnections(client,asset.coreId,upstream)] } as TraceCoreNode;
      };
      const root = await loadCore(assetId, coreNumber);
      if (!root) throw new NotFoundException("Core pada kabel tidak ditemukan.");
      if (upstream && root.wholesale) throw new BadRequestException("Trace balik ini khusus jalur FTTH.");
      const odpPorts = upstream ? (await traceSplitterConnections(client,root.coreId,false,true))
        .filter(edge => edge.splitter?.kind === "odp" && edge.splitter.port != null) : [];
      const selectedPort = odpPorts.find(edge => edge.id === odpPort);
      if (odpPort && !selectedPort) throw new BadRequestException("Port ODP tidak tercatat pada core ini.");
      const { rows: [asset] } = await client.query("SELECT attributes FROM network_assets WHERE id=$1",[assetId]);
      const { rows: coreRows } = await client.query<{ number: number; circuitIds: string[] }>(`
        SELECT c.core_number AS number, COALESCE(array_agg(DISTINCT e.port_patch->>'circuitId')
          FILTER (WHERE e.port_patch ? 'circuitId'),'{}') AS "circuitIds"
        FROM network_cores c LEFT JOIN network_core_end_connections e ON e.core_id=c.id
        WHERE c.asset_id=$1 GROUP BY c.core_number ORDER BY c.core_number
      `,[assetId]);
      const config = readTubeConfig(asset.attributes ?? {});
      const circuits = coreRows.flatMap(row => {
        const kmz = mancorePortRecord(asset.attributes,config,row.number)?.circuitId;
        return [...new Set([...(kmz ? [kmz] : []),...row.circuitIds])].map(id => ({id,coreNumber:row.number}));
      });
      const activeCircuit = circuitId?.trim() || root.circuitId;
      if (activeCircuit && !circuits.some(item => item.coreNumber === coreNumber && item.id.toUpperCase() === activeCircuit.toUpperCase())) {
        throw new BadRequestException("Circuit tidak tercatat pada core yang dipilih.");
      }
      const result = await buildCoreTrace(root,loadCore,{states:100,hops:20},
        {circuitId:activeCircuit,startSide:startSide as "A" | "B" | undefined,upstream,odpPort:selectedPort});
      const importId = asset.attributes?.__atlasImportId;
      const kmzWholesale = activeCircuit && root.wholesale && typeof importId === "string"
        ? await wholesaleKmzEvidence(client, importId, activeCircuit) : undefined;
      const kmzWholesaleEndpoints = activeCircuit && root.wholesale && typeof importId === "string"
        ? await wholesaleKmzEndpoints(client, assetId, importId, root.wholesale) : undefined;
      return { ...result,circuitId:activeCircuit ?? null,circuits,kmzWholesale,kmzWholesaleEndpoints,
        odpPorts: odpPorts.map(edge => ({ id: edge.id, name: edge.nodeAssetName, splitter: edge.splitter!.number, port: edge.splitter!.port })) };
    });
  }

  getTubeTemplate() {
    return mancoreTubeConfig;
  }

  listWholesaleCircuits() {
    return this.db.transaction(listWholesaleCircuits);
  }

  async configureCoreTubes(assetId: string, input: Record<string, unknown>, userId: string) {
    return configureTubes(this.db, assetId, input, userId);
  }

  async inspectCores(assetId: string, input: { coreNumbers?: number[]; expectedRevision?: number }, userId: string) {
    return markInspected(this.db, assetId, input, userId);
  }

  async searchEndpointAssets(assetId: string, side: string, search = "") {
    if (!["A", "B"].includes(side)) throw new BadRequestException("Pilih Ujung A atau B.");
    const { rows } = await this.db.query(
      `SELECT point.id,point.name,ST_X(point.geometry) AS longitude,ST_Y(point.geometry) AS latitude,
        round(ST_DistanceSphere(point.geometry,CASE $2 WHEN 'A' THEN ST_StartPoint(c.geometry) ELSE ST_EndPoint(c.geometry) END)::numeric,1) AS distance
       FROM network_assets c JOIN network_assets point ON point.asset_type='asset' AND GeometryType(point.geometry)='POINT'
       WHERE c.id=$1 AND GeometryType(c.geometry)='LINESTRING'
        AND upper(COALESCE(point.attributes->>'Tipe Perangkat',point.attributes->>'Perangkat',point.attributes->>'Tipe_Perangkat'))=ANY(ARRAY['OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'])
        AND ST_DistanceSphere(point.geometry,CASE $2 WHEN 'A' THEN ST_StartPoint(c.geometry) ELSE ST_EndPoint(c.geometry) END)<=25
        AND (point.name ILIKE '%' || $3 || '%' OR point.id=$3) ORDER BY distance,point.name LIMIT 100`,
      [assetId, side, search.slice(0, 120)]);
    return rows;
  }

  async listCoreEndpoints(assetId: string) {
    const { rows: segment } = await this.db.query(
      "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment' AND GeometryType(geometry)='LINESTRING'",
      [assetId]
    );
    if (!segment.length) {
      throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    const [{ rows }, candidates] = await Promise.all([
      this.db.query(
        `SELECT endpoint.side,endpoint.node_asset_id AS "nodeAssetId",node.name AS "nodeAssetName",
          node.attributes->>'Tipe Perangkat' AS "nodeAssetType",ST_X(node.geometry)::float8 AS longitude,
          ST_Y(node.geometry)::float8 AS latitude,endpoint.verification_status AS "verificationStatus",
          endpoint.source,endpoint.note,endpoint.updated_at AS "updatedAt"
         FROM network_segment_endpoints endpoint
         JOIN network_assets node ON node.id=endpoint.node_asset_id
         WHERE endpoint.segment_id=$1 ORDER BY endpoint.side`,
        [assetId]
      ),
      this.listCoreDestinations(assetId),
    ]);
    return (["A", "B"] as const).map((side) => ({
      side,
      endpoint: rows.find((row) => row.side === side) ?? null,
      candidates: candidates.filter((candidate) => candidate.side === side),
    }));
  }
  getCoreCorridor(assetId: string) {
    return this.db.transaction(client => getCoreCorridor(client, assetId));
  }

  planCoreCorridor(assetId: string, from: string, destinationId: string, to: string) {
    return this.db.transaction(client => planCoreCorridor(client, assetId, from, destinationId, to));
  }

  saveCoreCorridor(assetId: string, actorId: string, body: unknown) {
    return this.db.transaction(client => saveCoreCorridor(client, assetId, actorId, body));
  }

  getOdcSplitters(feederId: string, odcId: string) {
    return this.db.transaction(client => getOdcSplitters(client, feederId, odcId));
  }

  saveOdcSplitters(feederId: string, odcId: string, actorId: string, body: unknown) {
    return this.db.transaction(client => saveOdcSplitters(client, feederId, odcId, actorId, body));
  }

  getOdpSplitters(cableId: string, odpId: string) {
    return this.db.transaction(client => getOdpSplitters(client, cableId, odpId));
  }

  getOltUplink(assetId: string, coreNumber: number) {
    return this.db.transaction(client => getOltUplink(client, assetId, coreNumber));
  }

  saveOltUplink(assetId: string, coreNumber: number, actorId: string, body: unknown) {
    return this.db.transaction(client => saveOltUplink(client, assetId, coreNumber, actorId, body));
  }

  saveOdpSplitters(cableId: string, odpId: string, actorId: string, body: unknown) {
    return this.db.transaction(client => saveOdpSplitters(client, cableId, odpId, actorId, body));
  }

  async listCoreRouteNodes(assetId: string) {
    const { rows: segments } = await this.db.query(
      "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment' AND GeometryType(geometry)='LINESTRING'",
      [assetId]
    );
    if (!segments.length) {
      throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    const { rows } = await this.db.query(
      `WITH segment AS (
        SELECT id,geometry,attributes->>'Company' AS company,
          attributes->>'Distribution ID' AS distribution_id,
          ST_Length(geometry::geography) AS route_length_m
        FROM network_assets WHERE id=$1
      ), candidates AS (
        SELECT point.id,point.name,point.attributes->>'Tipe Perangkat' AS type,
          ST_X(point.geometry) AS longitude, ST_Y(point.geometry) AS latitude,
          round((ST_LineLocatePoint(segment.geometry,
            ST_ClosestPoint(segment.geometry,point.geometry))*segment.route_length_m)::numeric,2) AS "routeMeasureM",
          round(ST_DistanceSphere(point.geometry,segment.geometry)::numeric,1) AS "distanceToRoute",
          segment.route_length_m AS "routeLengthM",
          (NULLIF(btrim(segment.distribution_id),'') IS NOT NULL AND
            NULLIF(btrim(point.attributes->>'Distribution ID'),'')=NULLIF(btrim(segment.distribution_id),'')) AS "matchesDistribution",
          (NULLIF(btrim(segment.company),'') IS NOT NULL AND
            lower(btrim(point.attributes->>'Company'))=lower(btrim(segment.company))) AS "matchesCompany"
        FROM segment JOIN network_assets point ON point.asset_type='asset'
          AND GeometryType(point.geometry)='POINT' AND point.geometry && ST_Expand(segment.geometry,0.001)
        WHERE upper(COALESCE(NULLIF(point.attributes->>'Tipe Perangkat',''),NULLIF(point.attributes->>'Perangkat',''),point.attributes->>'Tipe_Perangkat'))=ANY(ARRAY[
            'OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'
          ])
          AND ST_DistanceSphere(point.geometry,segment.geometry)<=25
      )
      SELECT * FROM candidates
      WHERE "routeMeasureM">25 AND "routeMeasureM"<"routeLengthM"-25
      ORDER BY "matchesDistribution" DESC,"matchesCompany" DESC,"routeMeasureM",name`,
      [assetId]
    );
    return rows;
  }
  async listCoreDestinations(assetId: string) {
    const { rows: segments } = await this.db.query(
      "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment' AND GeometryType(geometry)='LINESTRING'",
      [assetId]
    );
    if (!segments.length) {
      throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    const { rows } = await this.db.query(
      `WITH segment AS (
        SELECT id,geometry,attributes->>'Company' AS company,
          attributes->>'Distribution ID' AS distribution_id
        FROM network_assets
        WHERE id=$1 AND asset_type='segment' AND GeometryType(geometry)='LINESTRING'
      ), ends AS (
        SELECT s.id,s.geometry,s.company,s.distribution_id,'A'::text AS side,
          ST_StartPoint(s.geometry) AS point
        FROM segment s
        UNION ALL
        SELECT s.id,s.geometry,s.company,s.distribution_id,'B'::text,
          ST_EndPoint(s.geometry)
        FROM segment s
      )
      SELECT p.id,p.name,p.attributes->>'Tipe Perangkat' AS type,e.side,
        round(ST_DistanceSphere(p.geometry,e.point)::numeric,1) AS "distanceFromEndpoint",
        round(ST_DistanceSphere(p.geometry,e.geometry)::numeric,1) AS "distanceToRoute",
        ST_X(p.geometry)::float8 AS longitude,ST_Y(p.geometry)::float8 AS latitude,
        (NULLIF(btrim(e.distribution_id),'') IS NOT NULL AND NULLIF(btrim(p.attributes->>'Distribution ID'),'')=NULLIF(btrim(e.distribution_id),'')) AS "matchesDistribution",
        (NULLIF(btrim(e.company),'') IS NOT NULL AND lower(btrim(p.attributes->>'Company'))=lower(btrim(e.company))) AS "matchesCompany"
      FROM ends e JOIN network_assets p
        ON p.asset_type='asset' AND GeometryType(p.geometry)='POINT'
      WHERE p.geometry && ST_Expand(e.geometry,0.001)
        AND ST_DistanceSphere(p.geometry,e.point)<=25
        AND upper(p.attributes->>'Tipe Perangkat')=ANY(ARRAY['OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'])
      ORDER BY e.side,(NULLIF(btrim(e.distribution_id),'') IS NOT NULL AND NULLIF(btrim(p.attributes->>'Distribution ID'),'')=NULLIF(btrim(e.distribution_id),'')) DESC,
        (NULLIF(btrim(e.company),'') IS NOT NULL AND lower(btrim(p.attributes->>'Company'))=lower(btrim(e.company))) DESC,
        ST_DistanceSphere(p.geometry,e.point),p.name`,
      [assetId]
    );
    return rows;
  }

  async listCoreConnectionPeers(
    assetId: string,
    side: string,
    nodeAssetId: string,
    routeMeasureM?: number
  ) {
    if (
      !["A", "B", "R"].includes(side) ||
      !nodeAssetId ||
      (side === "R" && (!Number.isFinite(routeMeasureM) || Number(routeMeasureM) <= 25))
    ) {
      throw new BadRequestException({ message: "Titik sambungan kabel tidak valid." });
    }
    const { rows } = await this.db.query(
      `WITH source AS (
        SELECT segment.id AS segment_id,segment.geometry AS segment_geometry,
          ST_Length(segment.geometry::geography) AS route_length_m,
          node.id AS node_asset_id,node.geometry AS node_geometry,
          segment.attributes->>'Company' AS company,segment.attributes->>'Distribution ID' AS distribution_id
        FROM network_assets segment
        JOIN network_assets node ON node.id=$3 AND node.asset_type='asset' AND GeometryType(node.geometry)='POINT'
          AND upper(COALESCE(NULLIF(node.attributes->>'Tipe Perangkat',''),NULLIF(node.attributes->>'Perangkat',''),node.attributes->>'Tipe_Perangkat'))=ANY(ARRAY['OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'])
        WHERE segment.id=$1 AND segment.asset_type='segment' AND GeometryType(segment.geometry)='LINESTRING'
          AND CASE $2 WHEN 'A' THEN ST_DistanceSphere(node.geometry,ST_StartPoint(segment.geometry))<=25
            WHEN 'B' THEN ST_DistanceSphere(node.geometry,ST_EndPoint(segment.geometry))<=25
            ELSE ST_DistanceSphere(node.geometry,segment.geometry)<=25
              AND $4::numeric>25 AND $4::numeric<ST_Length(segment.geometry::geography)-25
              AND abs($4::numeric-(ST_LineLocatePoint(segment.geometry,
                ST_ClosestPoint(segment.geometry,node.geometry))*ST_Length(segment.geometry::geography)))<=1.5 END
      ), peer_positions AS (
        SELECT peer.id AS segment_id,COALESCE(NULLIF(NULLIF(btrim(peer.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(peer.attributes->>'ID Aset'),''),'-'),peer.name) AS name,peer.total_cores,peer.attributes->>'Company' AS company,
          peer.attributes->>'Distribution ID' AS distribution_id,endpoint.side,
          NULL::numeric AS route_measure_m,source.node_asset_id,
          peerEndpoint.node_asset_id AS recorded_node_asset_id
        FROM source
        JOIN network_assets peer ON peer.asset_type='segment' AND peer.id<>source.segment_id
          AND GeometryType(peer.geometry)='LINESTRING' AND peer.total_cores>0
          AND peer.geometry && ST_Expand(source.node_geometry,0.001)
        CROSS JOIN LATERAL (VALUES
          ('A'::text,ST_StartPoint(peer.geometry)),('B'::text,ST_EndPoint(peer.geometry))
        ) endpoint(side,point)
        LEFT JOIN network_segment_endpoints peerEndpoint
          ON peerEndpoint.segment_id=peer.id AND peerEndpoint.side=endpoint.side
        WHERE ST_DistanceSphere(source.node_geometry,endpoint.point)<=25
          AND (peerEndpoint.segment_id IS NULL OR peerEndpoint.node_asset_id=source.node_asset_id)
        UNION ALL
        SELECT peer.id,COALESCE(NULLIF(NULLIF(btrim(peer.attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(peer.attributes->>'ID Aset'),''),'-'),peer.name),peer.total_cores,peer.attributes->>'Company',
          peer.attributes->>'Distribution ID','R'::text,
          round((ST_LineLocatePoint(peer.geometry,
            ST_ClosestPoint(peer.geometry,source.node_geometry))*ST_Length(peer.geometry::geography))::numeric,2),
          source.node_asset_id,NULL::text
        FROM source JOIN network_assets peer ON peer.asset_type='segment'
          AND peer.id<>source.segment_id AND GeometryType(peer.geometry)='LINESTRING'
          AND peer.total_cores>0 AND peer.geometry && ST_Expand(source.node_geometry,0.001)
        WHERE ST_DistanceSphere(source.node_geometry,peer.geometry)<=25
          AND ST_LineLocatePoint(peer.geometry,ST_ClosestPoint(peer.geometry,source.node_geometry))*
            ST_Length(peer.geometry::geography)>25
          AND ST_LineLocatePoint(peer.geometry,ST_ClosestPoint(peer.geometry,source.node_geometry))*
            ST_Length(peer.geometry::geography)<ST_Length(peer.geometry::geography)-25
      )
      SELECT peerPosition.segment_id AS "peerSegmentId",peerPosition.name AS "peerSegmentName",
        peerPosition.side AS "peerSide",peerPosition.route_measure_m AS "peerRouteMeasureM",
        peerCore.core_number AS "peerCoreNumber",
        (SELECT status FROM network_core_booking_status WHERE id=peerCore.id) AS "peerStatus",
        existing.connection_type AS "existingConnectionType",existing.peer_core_id AS "existingPeerCoreId",
        existing.peer_side AS "existingPeerSide",existing.connection_group_id AS "connectionGroupId",
        connectedCore.asset_id AS "connectedSegmentId",connectedCore.core_number AS "connectedCoreNumber",
        existing.peer_side AS "connectedSide",existing.peer_route_measure_m AS "connectedRouteMeasureM",
        (SELECT attributes->'__tubeConfig' FROM network_assets WHERE id=peerPosition.segment_id) AS "peerConfig",
        (SELECT core_revision FROM network_assets WHERE id=peerPosition.segment_id) AS "peerRevision",
        (SELECT COALESCE(NULLIF(NULLIF(btrim(attributes->>'ID_Aset'),''),'-'),NULLIF(NULLIF(btrim(attributes->>'ID Aset'),''),'-'),name) FROM network_assets WHERE id=connectedCore.asset_id) AS "connectedSegmentName",
        (SELECT attributes->'__tubeConfig' FROM network_assets WHERE id=connectedCore.asset_id) AS "connectedConfig",
        COALESCE((SELECT jsonb_agg(booking) FROM (
          SELECT b.id AS "bookingId",b.customer,bs.status FROM booking_core_sections bs JOIN bookings b ON b.id=bs.booking_id
            WHERE bs.core_id IN (peerCore.id,connectedCore.id) AND bs.status IN ('Booked','Used')
          UNION SELECT b.id,b.customer,b.status FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
            WHERE bc.core_id IN (peerCore.id,connectedCore.id) AND b.status IN ('Booked','Used')) booking),'[]'::jsonb) AS "affectedBookings",
        (existing.id IS NOT NULL) AS "isOccupied",
        peerPosition.recorded_node_asset_id AS "recordedNodeAssetId",
        (NULLIF(btrim(peerPosition.distribution_id),'') IS NOT NULL AND
          NULLIF(btrim(peerPosition.distribution_id),'')=NULLIF(btrim(source.distribution_id),'')) AS "matchesDistribution",
        (NULLIF(btrim(peerPosition.company),'') IS NOT NULL AND
          lower(btrim(peerPosition.company))=lower(btrim(source.company))) AS "matchesCompany"
      FROM source
      JOIN peer_positions peerPosition ON true
      JOIN network_cores peerCore ON peerCore.asset_id=peerPosition.segment_id
      LEFT JOIN LATERAL (
        SELECT e.* FROM network_core_end_connections e
        WHERE e.core_id=peerCore.id AND e.side=peerPosition.side AND e.node_asset_id=source.node_asset_id
        ORDER BY e.id LIMIT 1
      ) existing ON true
      LEFT JOIN network_cores connectedCore ON connectedCore.id=existing.peer_core_id
      ORDER BY "matchesDistribution" DESC,"matchesCompany" DESC,
        peerPosition.name,peerPosition.side,peerPosition.route_measure_m,peerCore.core_number`,
      [assetId, side, nodeAssetId, routeMeasureM ?? null]
    );
    if (!rows.length) {
      const { rows: segment } = await this.db.query(
        "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment'",
        [assetId]
      );
      if (!segment.length) throw new NotFoundException({ message: "Segmen tidak ditemukan." });
    }
    return rows;
  }

  async listCoreMappings(segmentId: string) {
    const { rows: segment } = await this.db.query("SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment'", [segmentId]);
    if (!segment.length) throw new NotFoundException({ message: "Kabel tidak ditemukan." });
    const { rows } = await this.db.query(
      `SELECT m.id,m.source,m.note,m.created_at AS "createdAt",m.node_asset_id AS "nodeAssetId",n.name AS "nodeName",
        a.asset_id AS "cableAId",ca.name AS "cableAName",a.core_number AS "coreA",
        b.asset_id AS "cableBId",cb.name AS "cableBName",b.core_number AS "coreB",m.splitter_input AS "splitterInput"
       FROM network_core_mappings m JOIN network_assets n ON n.id=m.node_asset_id
       JOIN network_cores a ON a.id=m.core_a_id JOIN network_assets ca ON ca.id=a.asset_id
       LEFT JOIN network_cores b ON b.id=m.core_b_id LEFT JOIN network_assets cb ON cb.id=b.asset_id
       WHERE a.asset_id=$1 OR b.asset_id=$1 ORDER BY n.name,a.core_number,m.id`, [segmentId]);
    return rows;
  }

  async createCoreMapping(segmentId: string, input: Record<string, unknown>, userId: string) {
    const node = input?.nodeAssetId;
    const core = input?.coreNumber;
    const peer = input?.peerSegmentId;
    const peerCore = input?.peerCoreNumber;
    const source = input?.source;
    const splitter = typeof input?.splitterInput === "string" ? input.splitterInput.trim() : "";
    const note = typeof input?.note === "string" ? input.note.trim() : "";
    const isSplice = typeof peer === "string" && peer.length > 0;
    if (typeof node !== "string" || !node || !Number.isSafeInteger(core) || Number(core) < 1 || !["Survei lapangan", "Data operasional", "Dokumen inventaris"].includes(String(source)) || note.length > 500 || (!isSplice && peer != null && peer !== "") || (isSplice ? peer === segmentId || !Number.isSafeInteger(peerCore) || Number(peerCore) < 1 || !!splitter : !splitter || splitter.length > 80 || peerCore != null)) {
      throw new BadRequestException({ message: "Data sambungan core tidak valid." });
    }
    try {
      const mappingId = await this.db.transaction(async (client) => {
        const assetIds = [...new Set([segmentId, ...(isSplice ? [peer as string] : []), node as string])];
        const { rows: lockedAssets } = await client.query(
          "SELECT id,asset_type AS \"assetType\" FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE",
          [assetIds]
        );
        if (lockedAssets.length !== assetIds.length || lockedAssets.some((asset) => assetIds.includes(asset.id) && asset.id !== node && asset.assetType !== "segment")) {
          throw new BadRequestException({ message: "Kabel atau titik sambungan tidak ditemukan." });
        }
        const { rows: nodes } = await client.query(`SELECT id,lower(concat_ws(' ',name,attributes->>'folderPath',attributes->>'assetKind',attributes->>'Tipe Perangkat')) AS label FROM network_assets WHERE id=$1 AND asset_type='asset' AND GeometryType(geometry)='POINT'`, [node]);
        if (!nodes.length) throw new BadRequestException({ message: "Pilih titik terminasi yang tersedia." });
        if (!isSplice && !/(^|[^a-z0-9])(odp|fat|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)/u.test(nodes[0].label)) throw new BadRequestException({ message: "Masukan splitter harus berada pada ODP." });
        const ids = isSplice ? [segmentId, peer] : [segmentId];
        const { rows: cables } = await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) AND asset_type='segment' ORDER BY id", [ids]);
        if (cables.length !== ids.length) throw new BadRequestException({ message: "Kabel tidak ditemukan." });
        const { rows: cores } = await client.query("SELECT id,asset_id AS \"assetId\",core_number AS \"coreNumber\" FROM network_cores WHERE (asset_id=$1 AND core_number=$2) OR (asset_id=$3 AND core_number=$4) ORDER BY id FOR UPDATE", [segmentId, core, isSplice ? peer : segmentId, isSplice ? peerCore : core]);
        const first = cores.find((row) => row.assetId === segmentId && row.coreNumber === core);
        const second = isSplice ? cores.find((row) => row.assetId === peer && row.coreNumber === peerCore) : null;
        if (!first || (isSplice && !second)) throw new BadRequestException({ message: "Nomor core tidak ditemukan pada kabel yang dipilih." });
        const coreIds = [Number(first.id), ...(second ? [Number(second.id)] : [])];
        const { rows: allocated } = await client.query(
          `SELECT 1 FROM booking_core_sections
           WHERE core_id=ANY($1::bigint[]) AND status IN ('Booked','Used') LIMIT 1`,
          [coreIds]
        );
        if (allocated.length) throw new ConflictException({ message: "Core memiliki alokasi booking aktif dan sambungannya tidak dapat diubah." });
        const ordered = second ? [Number(first.id), Number(second.id)].sort((a, b) => a - b) : [Number(first.id), null];
        const { rows: occupied } = await client.query(`SELECT id FROM network_core_mappings WHERE node_asset_id=$1 AND (core_a_id=ANY($2::bigint[]) OR core_b_id=ANY($2::bigint[])) LIMIT 1`, [node, ordered.filter((value) => value !== null)]);
        if (occupied.length) throw new ConflictException({ message: "Salah satu core sudah memiliki sambungan pada titik ini." });
        if (!isSplice) {
          const { rows: inputTaken } = await client.query("SELECT id FROM network_core_mappings WHERE node_asset_id=$1 AND lower(splitter_input)=lower($2) LIMIT 1", [node, splitter]);
          if (inputTaken.length) throw new ConflictException({ message: "Masukan splitter tersebut sudah tercatat." });
        }
        const { rows } = await client.query(`INSERT INTO network_core_mappings(node_asset_id,core_a_id,core_b_id,splitter_input,source,note,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [node, ordered[0], ordered[1], isSplice ? null : splitter, source, note, userId]);
        await audit(client, userId, "CORE_MAPPING_CREATED", "ASSET", segmentId, { mappingId: rows[0].id, nodeAssetId: node, coreNumber: core, peerSegmentId: isSplice ? peer : null, peerCoreNumber: isSplice ? peerCore : null, splitterInput: isSplice ? null : splitter, source });
        return rows[0].id;
      });
      return { id: mappingId };
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new ConflictException({ message: "Sambungan ini atau masukan splitter tersebut sudah tercatat." });
      throw error;
    }
  }

  async deleteCoreMapping(segmentId: string, mappingId: string, userId: string) {
    if (!/^[0-9a-f-]{36}$/iu.test(mappingId)) throw new BadRequestException({ message: "ID sambungan tidak valid." });
    return this.db.transaction(async (client) => {
      const { rows: snapshot } = await client.query(
        `SELECT m.core_a_id AS "coreAId",m.core_b_id AS "coreBId"
         FROM network_core_mappings m JOIN network_cores a ON a.id=m.core_a_id
         WHERE m.id=$1 AND (a.asset_id=$2 OR EXISTS (
           SELECT 1 FROM network_cores b WHERE b.id=m.core_b_id AND b.asset_id=$2
         ))`, [mappingId, segmentId]
      );
      if (!snapshot.length) throw new NotFoundException({ message: "Sambungan tidak ditemukan pada kabel ini." });
      const coreIds = [snapshot[0].coreAId, snapshot[0].coreBId].filter((id) => id !== null);
      const { rows: cableIds } = await client.query(
        "SELECT DISTINCT asset_id AS id FROM network_cores WHERE id=ANY($1::bigint[]) ORDER BY asset_id",
        [coreIds]
      );
      await client.query("SELECT id FROM network_assets WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE", [cableIds.map((row) => row.id)]);
      const { rows: mapping } = await client.query(
        `SELECT m.id,m.node_asset_id AS "nodeAssetId",m.core_a_id AS "coreAId",m.core_b_id AS "coreBId"
         FROM network_core_mappings m JOIN network_cores a ON a.id=m.core_a_id
         WHERE m.id=$1 AND (a.asset_id=$2 OR EXISTS (
           SELECT 1 FROM network_cores b WHERE b.id=m.core_b_id AND b.asset_id=$2
         )) FOR UPDATE OF m`, [mappingId, segmentId]
      );
      if (!mapping.length) throw new NotFoundException({ message: "Sambungan tidak ditemukan pada kabel ini." });
      const { rows: allocated } = await client.query(
        `SELECT 1 FROM booking_core_sections WHERE core_id=ANY($1::bigint[])
         AND status IN ('Booked','Used') LIMIT 1`,
        [[mapping[0].coreAId, mapping[0].coreBId].filter((id) => id !== null)]
      );
      if (allocated.length) throw new ConflictException({ message: "Core memiliki alokasi booking aktif dan sambungannya tidak dapat dihapus." });
      const { rows } = await client.query(
        "DELETE FROM network_core_mappings WHERE id=$1 RETURNING id,node_asset_id AS \"nodeAssetId\"", [mappingId]
      );
      if (!rows.length) throw new NotFoundException({ message: "Sambungan tidak ditemukan pada kabel ini." });
      await audit(client, userId, "CORE_MAPPING_DELETED", "ASSET", segmentId, rows[0]);
      return { id: rows[0].id };
    });
  }

  async verifyCoreUsage(
    assetId: string,
    source: string | undefined,
    note: string | undefined,
    userId: string,
    coreStatuses: CoreStatusUpdate[] = [],
    segmentEndpoints: SegmentEndpointUpdate = {},
    options: CoreEditOptions = {}
  ) {
    const allowedSources = [
      "Survei lapangan",
      "Data operasional",
      "Dokumen inventaris",
    ];
    const cleanNote = String(note ?? "")
      .trim()
      .slice(0, 500);
    if (!allowedSources.includes(String(source))) {
      throw new BadRequestException({ message: "Pilih sumber verifikasi." });
    }
    if (options.replaceGroupIds !== undefined &&
        (!Array.isArray(options.replaceGroupIds) || options.replaceGroupIds.length > 128 ||
          options.replaceGroupIds.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)))) {
      throw new BadRequestException("Referensi sambungan pengganti tidak valid.");
    }
    const connectionFieldsValid = (connection: CoreEndConnectionInput) => {
      if (connection === null) return true;
      if (!connection || typeof connection !== "object") return false;
      if (connection.connectionType === "splice") {
        return typeof connection.peerSegmentId === "string" &&
          connection.peerSegmentId.length > 0 &&
          Number.isInteger(connection.peerCoreNumber) &&
          Number(connection.peerCoreNumber) > 0 &&
          ["A", "B", "R"].includes(connection.peerSide) &&
          (connection.peerRoutePhysicalSide == null ||
            (connection.peerSide === "R" && ["toward_A", "toward_B"].includes(connection.peerRoutePhysicalSide))) &&
          (connection.peerSide === "R"
            ? Number.isFinite(connection.peerRouteMeasureM) && Number(connection.peerRouteMeasureM) > 25
            : connection.peerRouteMeasureM === undefined) &&
          connection.peerSegmentId !== assetId;
      }
      if (connection.connectionType === "device_port") {
        return typeof connection.portReference === "string" &&
          connection.portReference.trim().length > 0 &&
          connection.portReference.trim().length <= 100;
      }
      return connection.connectionType === "termination";
    };
    const endConnectionFieldsValid = (entry: CoreStatusUpdate) =>
      entry.endConnections === undefined ||
      (!!entry.endConnections &&
        typeof entry.endConnections === "object" &&
        Object.entries(entry.endConnections).every(([side, connection]) =>
          (side === "A" || side === "B") && connectionFieldsValid(connection)
        ));
    const midspanConnectionsValid = (entry: CoreStatusUpdate) =>
      entry.midspanConnections === undefined ||
      (Array.isArray(entry.midspanConnections) &&
        entry.midspanConnections.every((item) =>
          !!item &&
          typeof item.nodeAssetId === "string" &&
          item.nodeAssetId.length > 0 &&
          Number.isFinite(item.routeMeasureM) &&
          item.routeMeasureM > 25 &&
          (item.routePhysicalSide == null || ["toward_A", "toward_B"].includes(item.routePhysicalSide)) &&
          item.connection !== null &&
          connectionFieldsValid(item.connection)
        ) &&
        new Set(
          entry.midspanConnections.map(
            (item) => `${item.nodeAssetId}:${Number(item.routeMeasureM).toFixed(2)}`
          )
        ).size === entry.midspanConnections.length);
    const endpointUpdatesValid =
      segmentEndpoints &&
      typeof segmentEndpoints === "object" &&
      Object.entries(segmentEndpoints).every(
        ([side, nodeAssetId]) =>
          (side === "A" || side === "B") &&
          (nodeAssetId === null ||
            (typeof nodeAssetId === "string" && nodeAssetId.length > 0))
      );
    if (
      !Array.isArray(coreStatuses) ||
      coreStatuses.some(
        (entry) =>
          !entry ||
          typeof entry !== "object" ||
          !Number.isInteger(entry.coreNumber) ||
          entry.coreNumber < 1 ||
          !["Available", "Used", "Booked"].includes(entry.status) ||
          !endConnectionFieldsValid(entry) ||
          !midspanConnectionsValid(entry) ||
          (entry.updateSingleMidspan !== undefined && (entry.updateSingleMidspan !== true ||
            entry.midspanConnections?.length !== 1))
      ) ||
      new Set(coreStatuses.map(({ coreNumber }) => coreNumber)).size !== coreStatuses.length ||
      !endpointUpdatesValid
    ) {
      throw new BadRequestException({
        message: "Perubahan status core tidak valid.",
      });
    }
    try {
      return await this.db.transaction(async (client) => {
        const referencedSegmentIds = coreStatuses.flatMap((entry) => {
          const peers = [
            ...Object.values(entry.endConnections ?? {}),
            ...(entry.midspanConnections ?? []).map((item) => item.connection),
          ];
          return peers.flatMap((connection) =>
            connection?.connectionType === "splice"
              ? [connection.peerSegmentId]
              : []
          );
        });
        const { rows: oldPeers } = await client.query(
          `SELECT DISTINCT p.asset_id AS id FROM network_core_end_connections e
           JOIN network_cores c ON c.id=e.core_id JOIN network_cores p ON p.id=e.peer_core_id
           WHERE c.asset_id=$1 OR e.connection_group_id=ANY($2::uuid[])`,
          [assetId, options.replaceGroupIds ?? []]);
        const segmentIdsToLock = [...new Set([assetId, ...referencedSegmentIds, ...oldPeers.map(peer => peer.id)])];
        const { rows: assets } = await client.query(
          `SELECT id,total_cores,core_revision,attributes FROM network_assets
           WHERE id=ANY($1::text[]) AND asset_type='segment' AND GeometryType(geometry)='LINESTRING'
           ORDER BY id FOR UPDATE`,
          [segmentIdsToLock]
        );
        if (assets.length !== segmentIdsToLock.length) {
          throw new NotFoundException({ message: "Segmen tidak ditemukan." });
        }
        const sourceSegment = assets.find((asset) => asset.id === assetId);
        if (!sourceSegment) {
          throw new NotFoundException({ message: "Segmen tidak ditemukan." });
        }
        if (options.expectedRevision !== undefined && sourceSegment.core_revision !== options.expectedRevision) {
          throw new ConflictException("Data kabel berubah. Muat ulang sebelum menyimpan.");
        }
        for (const peerId of referencedSegmentIds) {
          const peer = assets.find(asset => asset.id === peerId);
          if (options.expectedRevision !== undefined && options.peerRevisions?.[peerId] !== peer?.core_revision) {
            throw new ConflictException("Data kabel tujuan berubah. Muat ulang pilihan tujuan sebelum menyimpan.");
          }
        }
        if (Object.keys(segmentEndpoints).length && !options.admin) {
          throw new ForbiddenException("Hanya admin yang dapat mengubah aset ujung kabel.");
        }
        const total = Number(sourceSegment.total_cores);
        const requestedNumbers = coreStatuses.map(({ coreNumber }) => coreNumber);
        const { rows: currentCores } = await client.query(
          `SELECT id,core_number AS "coreNumber",status FROM network_cores
           WHERE asset_id=$1 AND core_number=ANY($2::int[]) ORDER BY id FOR UPDATE`,
          [assetId, requestedNumbers]
        );
        const currentByNumber = new Map(currentCores.map((core) => [core.coreNumber, core]));
        if (currentByNumber.size !== coreStatuses.length) {
          const missing = coreStatuses.find((entry) => !currentByNumber.has(entry.coreNumber));
          throw new NotFoundException({ message: `Core ${missing?.coreNumber ?? ""} tidak ditemukan.` });
        }

        const changedConnections: {
          coreId: number;
          coreNumber: number;
          side: CorePosition;
          nodeAssetId?: string;
          routeMeasureM?: number;
          routePhysicalSide?: "toward_A" | "toward_B" | null;
          connection: Exclude<CoreEndConnectionInput, null> | null;
        }[] = [];
        for (const entry of coreStatuses) {
          const current = currentByNumber.get(entry.coreNumber)!;
          if (entry.status === "Booked" && current.status !== "Booked") throw new BadRequestException("Status dibooking ditetapkan melalui booking.");
          const editsConnection = entry.endConnections !== undefined || entry.midspanConnections !== undefined;
          const { rows: activeSource } = await client.query(
            "SELECT 1 FROM network_core_booking_status WHERE id=$1 AND status IN ('Booked','Used')", [current.id]);
          if ((editsConnection || current.status !== entry.status) && activeSource.length && (!options.admin || !cleanNote)) {
            throw new ForbiddenException("Perubahan sambungan core aktif memerlukan admin dan alasan perubahan.");
          }
          if (entry.endConnections) {
            for (const side of ["A", "B"] as const) {
              if (Object.hasOwn(entry.endConnections, side)) {
                changedConnections.push({
                  coreId: Number(current.id),
                  coreNumber: entry.coreNumber,
                  side,
                  connection: entry.endConnections[side] ?? null,
                });
              }
            }
          }
          if (entry.midspanConnections !== undefined) {
            if (!entry.updateSingleMidspan) changedConnections.push({
              coreId: Number(current.id),
              coreNumber: entry.coreNumber,
              side: "R",
              connection: null,
            });
            for (const midspan of entry.midspanConnections) {
              changedConnections.push({
                coreId: Number(current.id),
                coreNumber: entry.coreNumber,
                side: "R",
                nodeAssetId: midspan.nodeAssetId,
                routeMeasureM: Number(midspan.routeMeasureM),
                routePhysicalSide: midspan.routePhysicalSide ?? null,
                connection: midspan.connection,
              });
            }
          }
          if (current.status !== entry.status) {
            const { rows: allocated } = await client.query(
              `SELECT 1 FROM booking_core_sections WHERE core_id=$1 AND status IN ('Booked','Used')
               UNION ALL SELECT 1 FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
                 WHERE bc.core_id=$1 AND b.status IN ('Booked','Used') LIMIT 1`,
              [current.id]
            );
            if (allocated.length) {
              throw new ConflictException({ message: "Core memiliki alokasi booking aktif dan tidak dapat diubah." });
            }
            await client.query(
              "UPDATE network_cores SET status=$3 WHERE asset_id=$1 AND core_number=$2",
              [assetId, entry.coreNumber, entry.status]
            );
            await audit(client, userId, "CORE_STATUS_CHANGED", "CORE", `${assetId}:${entry.coreNumber}`, {
              assetId,
              coreNumber: entry.coreNumber,
              status: entry.status,
            });
            if (entry.status === "Available") await allocateWaiting(client, assetId, userId);
          }
        }

        const oldGroupIds = new Set<string>();
        const affectedCoreIds = new Set<number>(currentCores.map(core => Number(core.id)));
        const replacementEndpoints = options.replaceGroupIds?.length
          ? (await client.query("SELECT side,node_asset_id FROM network_segment_endpoints WHERE segment_id=$1", [assetId])).rows
          : [];
        for (const groupId of options.replaceGroupIds ?? []) {
          const { rows: occupied } = await client.query(
            `SELECT e.core_id,e.peer_core_id,c.asset_id,c.core_number,e.side,e.node_asset_id
             FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
             WHERE e.connection_group_id=$1 FOR UPDATE OF e`, [groupId]);
          if (!occupied.length) throw new ConflictException("Sambungan tujuan berubah. Muat ulang sebelum mengganti.");
          const matchesTarget = occupied.some(row => changedConnections.some(change => {
            const target = change.connection;
            const nodeId = change.side === "R" ? change.nodeAssetId :
              replacementEndpoints.find(endpoint => endpoint.side === change.side)?.node_asset_id;
            return target?.connectionType === "splice" && target.peerSegmentId === row.asset_id &&
              target.peerCoreNumber === row.core_number && target.peerSide === row.side &&
              nodeId === row.node_asset_id;
          }));
          if (!matchesTarget) throw new BadRequestException("Sambungan pengganti harus sesuai core dan posisi tujuan yang dipilih.");
          const { rows: occupiedStatus } = await client.query(
            "SELECT 1 FROM network_core_booking_status WHERE id=ANY($1::bigint[]) AND status IN ('Booked','Used')",
            [occupied.flatMap(row => [row.core_id, row.peer_core_id].filter(Boolean))]);
          if (occupiedStatus.length && (!options.admin || !cleanNote)) throw new ForbiddenException("Penggantian sambungan aktif memerlukan admin dan alasan.");
          oldGroupIds.add(groupId);
          for (const row of occupied) {
            affectedCoreIds.add(Number(row.core_id));
            if (row.peer_core_id) affectedCoreIds.add(Number(row.peer_core_id));
          }
        }
        for (const { coreId, side, nodeAssetId } of changedConnections) {
          const { rows: allocated } = await client.query(
            `SELECT 1 FROM network_core_booking_status core
             WHERE core.status IN ('Booked','Used') AND (
               core.id=$1 OR core.id IN (
                 SELECT peer_core_id FROM network_core_end_connections
                 WHERE core_id=$1 AND side=$2 AND peer_core_id IS NOT NULL
                   AND ($3::text IS NULL OR node_asset_id=$3)
               )
             ) LIMIT 1`,
            [coreId, side, side === "R" ? nodeAssetId ?? null : null]
          );
          if (allocated.length && (!options.admin || !cleanNote)) {
            throw new ForbiddenException("Sambungan memiliki booking aktif. Admin wajib mengisi alasan perubahan.");
          }
          const { rows } = await client.query(
            `SELECT connection_group_id AS "groupId" FROM network_core_end_connections WHERE core_id=$1 AND side=$2
               AND ($3::text IS NULL OR node_asset_id=$3) FOR UPDATE`,
            [coreId, side, side === "R" ? nodeAssetId ?? null : null]
          );
          for (const row of rows) {
            if (row.groupId) oldGroupIds.add(row.groupId);
          }
        }
        if (oldGroupIds.size) {
          const { rows: previousConnections } = await client.query(
            "SELECT * FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [[...oldGroupIds]]);
          if (previousConnections.some(connection => connection.source === "Editor ruas core")) {
            throw new ConflictException("Sambungan ini dikelola lewat Pilih ruas core. Ubah pasangan dari editor ruas.");
          }
          await audit(client, userId, "CORE_CONNECTIONS_PREVIOUS", "ASSET", assetId, { connections: previousConnections });
          const { rows: affected } = await client.query(
            "SELECT core_id,peer_core_id FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [[...oldGroupIds]]);
          for (const row of affected) {
            affectedCoreIds.add(Number(row.core_id));
            if (row.peer_core_id) affectedCoreIds.add(Number(row.peer_core_id));
          }
          await client.query(
            "DELETE FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])",
            [[...oldGroupIds]]
          );
        }

        for (const side of ["A", "B"] as const) {
          if (!Object.hasOwn(segmentEndpoints, side)) continue;
          const nodeAssetId = segmentEndpoints[side];
          const { rows: currentEndpoint } = await client.query(
            "SELECT node_asset_id AS \"nodeAssetId\" FROM network_segment_endpoints WHERE segment_id=$1 AND side=$2 FOR UPDATE",
            [assetId, side]
          );
          if ((currentEndpoint[0]?.nodeAssetId ?? null) !== nodeAssetId) {
            const { rows: activeSections } = await client.query(
              `SELECT 1 FROM network_core_booking_status core
               WHERE core.status IN ('Booked','Used') AND (core.asset_id=$1 OR core.id IN (
                 SELECT e.peer_core_id FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
                 WHERE c.asset_id=$1 AND e.side=$2 AND e.peer_core_id IS NOT NULL)) LIMIT 1`,
              [assetId, side]
            );
            if (activeSections.length && (!options.admin || !cleanNote)) {
              throw new ConflictException({ message: `Ujung ${side} tidak dapat diubah selama kabel memiliki alokasi booking aktif.` });
            }
          }
          if ((currentEndpoint[0]?.nodeAssetId ?? null) !== nodeAssetId && options.reviewedEndpoints) {
            const { rows: attachedGroups } = await client.query(
              `SELECT e.connection_group_id AS id FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
               WHERE c.asset_id=$1 AND e.side=$2`, [assetId, side]);
            const groups = attachedGroups.map(row => row.id);
            const { rows: previousConnections } = await client.query(
              "SELECT * FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [groups]);
            if (previousConnections.length) {
              await audit(client, userId, "CABLE_ENDPOINT_CONNECTIONS_PREVIOUS", "ASSET", assetId, { side, connections: previousConnections });
            }
            const { rows: attachedCores } = await client.query(
              "SELECT core_id FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [groups]);
            for (const row of attachedCores) affectedCoreIds.add(Number(row.core_id));
            await client.query("DELETE FROM network_core_end_connections WHERE connection_group_id=ANY($1::uuid[])", [groups]);
          }
          if (nodeAssetId === null) {
            const { rows: attached } = await client.query(
              `SELECT 1 FROM network_core_end_connections connection
               JOIN network_cores core ON core.id=connection.core_id
               WHERE core.asset_id=$1 AND connection.side=$2 LIMIT 1`,
              [assetId, side]
            );
            if (attached.length) {
              throw new ConflictException({
                message: `Hapus sambungan core pada Ujung ${side} sebelum menghapus titik ujung kabel.`,
              });
            }
            await client.query(
              "DELETE FROM network_segment_endpoints WHERE segment_id=$1 AND side=$2",
              [assetId, side]
            );
            await audit(client, userId, "CABLE_ENDPOINT_CLEARED", "ASSET", assetId, { side });
            continue;
          }

          const { rows: node } = await client.query(
            `SELECT point.id FROM network_assets segment JOIN network_assets point
              ON point.id=$3 AND point.asset_type='asset' AND GeometryType(point.geometry)='POINT'
              WHERE segment.id=$1 AND segment.asset_type='segment'
                AND upper(COALESCE(NULLIF(point.attributes->>'Tipe Perangkat',''),NULLIF(point.attributes->>'Perangkat',''),point.attributes->>'Tipe_Perangkat'))=ANY(ARRAY['OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'])
                AND CASE $2 WHEN 'A' THEN ST_DistanceSphere(point.geometry,ST_StartPoint(segment.geometry))<=25
                  ELSE ST_DistanceSphere(point.geometry,ST_EndPoint(segment.geometry))<=25 END`,
            [assetId, side, nodeAssetId]
          );
          if (!node.length) {
            throw new BadRequestException({
              message: `Titik Ujung ${side} harus berupa aset jaringan yang berada maksimal 25 meter dari ujung kabel.`,
            });
          }
          if ((currentEndpoint[0]?.nodeAssetId ?? null) !== nodeAssetId) {
            const { rows: attached } = await client.query(
              `SELECT 1 FROM network_core_end_connections connection
               JOIN network_cores core ON core.id=connection.core_id
               WHERE core.asset_id=$1 AND connection.side=$2 LIMIT 1`,
              [assetId, side]
            );
            if (attached.length) {
              throw new ConflictException({
                message: `Ujung ${side} sudah memiliki sambungan core. Hapus sambungan tersebut sebelum mengganti titik ujung.`,
              });
            }
          }
          await client.query(
            `INSERT INTO network_segment_endpoints
              (segment_id,side,node_asset_id,verification_status,source,note,created_by,updated_at)
             VALUES($1,$2,$3,'confirmed',$4,$5,$6,now())
             ON CONFLICT(segment_id,side) DO UPDATE SET node_asset_id=EXCLUDED.node_asset_id,
               verification_status='confirmed',source=EXCLUDED.source,note=EXCLUDED.note,
               created_by=EXCLUDED.created_by,updated_at=now()`,
            [assetId, side, nodeAssetId, source, cleanNote, userId]
          );
          await audit(client, userId, "CABLE_ENDPOINT_CONFIRMED", "ASSET", assetId, {
            side,
            nodeAssetId,
            source,
          });
        }

        for (const change of changedConnections) {
          if (!change.connection) continue;
          let sourcePosition: {
            nodeAssetId: string;
            nodeName: string;
            routeMeasureM: number | null;
          } | undefined;
          if (change.side === "R") {
            const { rows } = await client.query(
              `SELECT point.id AS "nodeAssetId",point.name AS "nodeName"
               FROM network_assets segment JOIN network_assets point
                 ON point.id=$3 AND point.asset_type='asset' AND GeometryType(point.geometry)='POINT'
               WHERE segment.id=$1 AND segment.asset_type='segment'
                 AND upper(COALESCE(NULLIF(point.attributes->>'Tipe Perangkat',''),NULLIF(point.attributes->>'Perangkat',''),point.attributes->>'Tipe_Perangkat'))=ANY(ARRAY['OLT','POP','OTB','ODC','ODP','CLOSURE','SLACK / COIL','TIANG','POLE'])
                 AND ST_DistanceSphere(point.geometry,segment.geometry)<=25
                 AND $2::numeric>25
                 AND $2::numeric<ST_Length(segment.geometry::geography)-25
                 AND abs($2::numeric-(ST_LineLocatePoint(segment.geometry,
                   ST_ClosestPoint(segment.geometry,point.geometry))*ST_Length(segment.geometry::geography)))<=1.5
               FOR UPDATE OF segment,point`,
              [assetId, change.routeMeasureM, change.nodeAssetId]
            );
            if (!rows.length) {
              throw new BadRequestException({
                message: `Titik sambungan Core ${change.coreNumber} harus berada maksimal 25 meter dari jalur dan lebih dari 25 meter dari kedua ujung kabel.`,
              });
            }
            sourcePosition = {
              ...rows[0],
              routeMeasureM: Number(change.routeMeasureM),
            };
          } else {
            const { rows } = await client.query(
              `SELECT endpoint.node_asset_id AS "nodeAssetId",node.name AS "nodeName"
               FROM network_segment_endpoints endpoint
               JOIN network_assets node ON node.id=endpoint.node_asset_id
               WHERE endpoint.segment_id=$1 AND endpoint.side=$2
                 AND endpoint.verification_status='confirmed' FOR UPDATE OF endpoint`,
              [assetId, change.side]
            );
            sourcePosition = rows[0]
              ? { ...rows[0], routeMeasureM: null }
              : undefined;
          }
          if (!sourcePosition) {
            throw new BadRequestException({
              message: change.side === "R"
                ? `Pilih aset dan posisi di sepanjang jalur untuk Core ${change.coreNumber}.`
                : `Tentukan dan simpan titik Ujung ${change.side} kabel sebelum mencatat sambungan Core ${change.coreNumber}.`,
            });
          }
          const connection = change.connection;
          if (connection.connectionType === "splice") {
            const { rows: peer } = await client.query(
              `SELECT peer.id AS "segmentId",peer.name AS "segmentName",peerCore.id AS "coreId",
                  peerCore.core_number AS "coreNumber",peerCore.status,
                  CASE WHEN $3='R' THEN round((ST_LineLocatePoint(peer.geometry,
                    ST_ClosestPoint(peer.geometry,node.geometry))*ST_Length(peer.geometry::geography))::numeric,2)
                    ELSE NULL END AS "peerRouteMeasureM"
               FROM network_assets peer
               JOIN network_assets node ON node.id=$5 AND node.asset_type='asset' AND GeometryType(node.geometry)='POINT'
               LEFT JOIN network_segment_endpoints peerEnd ON peerEnd.segment_id=peer.id
                 AND peerEnd.side=$3 AND $3 IN ('A','B')
               JOIN network_cores peerCore ON peerCore.asset_id=peer.id AND peerCore.core_number=$2
               WHERE peer.id=$1 AND peer.id<>$4 AND peer.asset_type='segment'
                 AND (peerEnd.node_asset_id IS NULL OR peerEnd.node_asset_id=$5 OR $3='R')
                 AND CASE $3
                   WHEN 'A' THEN ST_DistanceSphere(node.geometry,ST_StartPoint(peer.geometry))<=25
                   WHEN 'B' THEN ST_DistanceSphere(node.geometry,ST_EndPoint(peer.geometry))<=25
                   ELSE ST_DistanceSphere(node.geometry,peer.geometry)<=25
                     AND $6::numeric>25
                     AND $6::numeric<ST_Length(peer.geometry::geography)-25
                     AND abs($6::numeric-(ST_LineLocatePoint(peer.geometry,
                       ST_ClosestPoint(peer.geometry,node.geometry))*ST_Length(peer.geometry::geography)))<=1.5
                 END
               FOR UPDATE OF peer,peerCore`,
              [connection.peerSegmentId, connection.peerCoreNumber, connection.peerSide, assetId,
                sourcePosition.nodeAssetId, connection.peerSide === "R" ? connection.peerRouteMeasureM : null]
            );
            if (!peer.length) {
              throw new BadRequestException({
                message: `Posisi kabel tujuan Core ${change.coreNumber} tidak berada pada titik sambungan ${sourcePosition.nodeName}.`,
              });
            }
            const peerCoreId = Number(peer[0].coreId);
            affectedCoreIds.add(peerCoreId);
            const { rows: activePeerSection } = await client.query(
              `SELECT 1 FROM booking_core_sections
               WHERE core_id=$1 AND status IN ('Booked','Used') LIMIT 1`,
              [peerCoreId]
            );
            if ((activePeerSection.length || peer[0].status !== "Available") && (!options.admin || !cleanNote)) {
              throw new ConflictException({ message: `Core ${connection.peerCoreNumber} pada kabel tujuan memiliki alokasi booking aktif dan tidak dapat disambungkan ulang.` });
            }
            if (connection.peerSide !== "R") {
              await client.query(
                `INSERT INTO network_segment_endpoints
                  (segment_id,side,node_asset_id,verification_status,source,note,created_by,updated_at)
                 VALUES($1,$2,$3,'confirmed',$4,$5,$6,now())
                 ON CONFLICT(segment_id,side) DO UPDATE SET
                   verification_status='confirmed',source=EXCLUDED.source,note=EXCLUDED.note,
                   created_by=EXCLUDED.created_by,updated_at=now()`,
                [connection.peerSegmentId, connection.peerSide, sourcePosition.nodeAssetId, source, cleanNote, userId]
              );
            }
            const { rows: occupiedPeer } = await client.query(
              `SELECT 1 FROM network_core_end_connections
               WHERE core_id=$1 AND side=$2 AND node_asset_id=$3
               LIMIT 1 FOR UPDATE`,
              [peerCoreId, connection.peerSide, sourcePosition.nodeAssetId]
            );
            if (occupiedPeer.length) {
              throw new ConflictException({
                message: `${connection.peerSide === "R" ? "Titik jalur" : `Ujung ${connection.peerSide}`} Core ${connection.peerCoreNumber} pada kabel tujuan sudah tersambung.`,
              });
            }
            const groupId = randomUUID();
            await client.query(
              `INSERT INTO network_core_end_connections
                (connection_group_id,connection_type,core_id,side,node_asset_id,route_measure_m,
                 peer_core_id,peer_side,peer_route_measure_m,verification_status,source,note,created_by,route_physical_side,peer_route_physical_side)
               VALUES($1,'splice',$2,$3,$4,$5,$6,$7,$8,'confirmed',$9,$10,$11,$12,$13),
                     ($1,'splice',$6,$7,$4,$8,$2,$3,$5,'confirmed',$9,$10,$11,$13,$12)`,
              [groupId, change.coreId, change.side, sourcePosition.nodeAssetId, sourcePosition.routeMeasureM,
                peerCoreId, connection.peerSide,
                connection.peerSide === "R" ? Number(peer[0].peerRouteMeasureM) : null,
                source, cleanNote, userId, change.routePhysicalSide ?? null, connection.peerRoutePhysicalSide ?? null]
            );
            await audit(client, userId, "CORE_SPLICE_RECORDED", "CORE", `${assetId}:${change.coreNumber}:${change.side}`, {
              connectionGroupId: groupId,
              nodeAssetId: sourcePosition.nodeAssetId,
              sourceCoreNumber: change.coreNumber,
              sourceSide: change.side,
              sourceRouteMeasureM: sourcePosition.routeMeasureM,
              peerSegmentId: connection.peerSegmentId,
              peerCoreNumber: connection.peerCoreNumber,
              peerSide: connection.peerSide,
              peerRouteMeasureM: connection.peerSide === "R" ? Number(peer[0].peerRouteMeasureM) : null,
              source,
            });
          } else {
            const groupId = randomUUID();
            await client.query(
              `INSERT INTO network_core_end_connections
                (connection_group_id,connection_type,core_id,side,node_asset_id,route_measure_m,
                 port_reference,verification_status,source,note,created_by,route_physical_side)
               VALUES($1,$2,$3,$4,$5,$6,$7,'confirmed',$8,$9,$10,$11)`,
              [groupId, connection.connectionType, change.coreId, change.side,
                sourcePosition.nodeAssetId, sourcePosition.routeMeasureM,
                connection.connectionType === "device_port" ? connection.portReference.trim() : null,
                source, cleanNote, userId, change.routePhysicalSide ?? null]
            );
            await audit(client, userId, "CORE_END_RECORDED", "CORE", `${assetId}:${change.coreNumber}:${change.side}`, {
              connectionGroupId: groupId,
              connectionType: connection.connectionType,
              nodeAssetId: sourcePosition.nodeAssetId,
              coreNumber: change.coreNumber,
              side: change.side,
              routeMeasureM: sourcePosition.routeMeasureM,
              portReference: connection.connectionType === "device_port" ? connection.portReference.trim() : null,
              source,
            });
          }
        }

      if (changedConnections.length || Object.keys(segmentEndpoints).length || coreStatuses.length) {
        const { rows: ownAffected } = await client.query(
          `SELECT id FROM network_cores WHERE asset_id=$1 AND
            ($2::boolean OR core_number=ANY($3::int[]))`,
          [assetId, Object.keys(segmentEndpoints).length > 0, requestedNumbers]);
        for (const core of ownAffected) affectedCoreIds.add(Number(core.id));
        await client.query("DELETE FROM network_core_inspections WHERE core_id=ANY($1::bigint[])", [[...affectedCoreIds]]);
        const { rows: affectedAssets } = await client.query(
          "SELECT DISTINCT asset_id AS id FROM network_cores WHERE id=ANY($1::bigint[])", [[...affectedCoreIds]]);
        for (const affected of affectedAssets) {
          await client.query(
            `UPDATE network_assets SET attributes=COALESCE(attributes,'{}') || jsonb_build_object(
              '__coreUsageVerified',false,
              '__coreUsageVerification',COALESCE(attributes->'__coreUsageVerification','{}') ||
                '{"verified":false,"reviewRequired":true}'::jsonb),core_revision=core_revision+1,updated_at=now() WHERE id=$1`, [affected.id]);
        }
      }
      if (options.finalize === false) {
        await audit(client, userId, "CORE_CONNECTIONS_SAVED", "ASSET", assetId, {
          source, note: cleanNote, affectedCoreIds: [...affectedCoreIds], replacedGroups: [...oldGroupIds],
        });
        return { assetId, saved: true };
      }
      const { rows: invalidConnections } = await client.query(
        `SELECT 1 FROM network_core_end_connections e JOIN network_cores c ON c.id=e.core_id
         WHERE c.asset_id=$1 AND e.verification_status<>'confirmed' LIMIT 1`, [assetId]);
      if (invalidConnections.length) throw new BadRequestException("Periksa kembali sambungan yang belum dikonfirmasi.");
      const { rows: counts } = await client.query(
        `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='Available')::int AS available,
        count(*) FILTER (WHERE status='Used')::int AS used,
        count(*) FILTER (WHERE status='Booked')::int AS booked
        FROM network_core_booking_status WHERE asset_id=$1`,
        [assetId]
      );
      if (!total || counts[0].total !== total) {
        throw new ConflictException({
          message:
            "Daftar core belum lengkap. Lengkapi jumlah core sebelum verifikasi.",
        });
      }
      const verification = {
        reviewRequired: false,
        availableCores: counts[0].available,
        bookedCores: counts[0].booked,
        note: cleanNote,
        source,
        totalCores: total,
        usedCores: counts[0].used,
        verified: true,
        verifiedAt: new Date().toISOString(),
        verifiedBy: userId,
      };
      await audit(client, userId, "CORE_VERIFICATION_PREVIOUS", "ASSET", assetId, {
        previous: sourceSegment.attributes?.__coreUsageVerification ?? null,
      });
      await client.query(
        `UPDATE network_assets SET attributes=jsonb_set(COALESCE(attributes,'{}'::jsonb),'{__coreUsageVerification}',$2::jsonb,true),core_revision=core_revision+1,updated_at=now() WHERE id=$1`,
        [assetId, JSON.stringify(verification)]
      );
      await audit(
        client,
        userId,
        "CORE_USAGE_VERIFIED",
        "ASSET",
        assetId,
        verification
      );
      const notified = new Set<string>();
      for (const segmentId of segmentIdsToLock) await allocateWaiting(client, segmentId, userId, notified);
      return { assetId, ...verification };
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ConflictException({ message: "Sambungan pada ujung core tersebut baru saja berubah. Muat ulang data dan coba lagi." });
      }
      throw error;
    }
  }
  private async setCoreCount(
    client: PoolClient,
    assetId: string,
    total: number
  ) {
    await client.query("SELECT id FROM network_assets WHERE id=$1 FOR UPDATE", [
      assetId,
    ]);
    const { rows: connected } = await client.query(
      `SELECT c.core_number FROM network_cores c
       WHERE c.asset_id=$1 AND c.core_number>$2
         AND (EXISTS (SELECT 1 FROM network_core_end_connections e WHERE e.core_id=c.id OR e.peer_core_id=c.id)
           OR EXISTS (SELECT 1 FROM booking_core_sections section WHERE section.core_id=c.id))
       LIMIT 1`,
      [assetId, total]
    );
    if (connected.length) {
      throw new ConflictException({ message: "Kapasitas tidak dapat dikurangi karena core yang akan dihapus masih memiliki catatan sambungan." });
    }
    const { rows: mapped } = await client.query(
      `SELECT c.core_number FROM network_cores c JOIN network_core_mappings m ON c.id IN (m.core_a_id,m.core_b_id) WHERE c.asset_id=$1 AND c.core_number>$2 LIMIT 1`,
      [assetId, total]
    );
    if (mapped.length) throw new ConflictException({ message: "Kapasitas tidak dapat dikurangi karena core yang akan dihapus masih memiliki catatan sambungan." });
    const { rows: active } = await client.query(
      `SELECT core.id FROM network_cores core LEFT JOIN network_core_booking_status effective ON effective.id=core.id
       WHERE core.asset_id=$1 AND core.core_number > $2 AND effective.status <> 'Available' LIMIT 1`,
      [assetId, total]
    );
    if (active.length) {
      throw new ConflictException({
        message:
          "Kapasitas tidak dapat dikurangi karena nomor core yang akan dihapus masih Used atau Booked.",
      });
    }
    await client.query(
      `DELETE FROM network_cores WHERE asset_id=$1 AND core_number > $2 AND status='Available'`,
      [assetId, total]
    );
    await client.query(
      "INSERT INTO network_cores(asset_id,core_number) SELECT $1,n FROM generate_series(1,$2) n ON CONFLICT DO NOTHING",
      [assetId, total]
    );
    await client.query(
      "UPDATE network_assets SET total_cores=$2,updated_at=now() WHERE id=$1",
      [assetId, total]
    );
  }
  async setCoreStatus(
    assetId: string,
    coreNumber: number,
    status: string | undefined,
    userId: string
  ) {
    if (
      !Number.isInteger(coreNumber) ||
      coreNumber < 1 ||
      !["Available", "Used"].includes(String(status))
    ) {
      throw new BadRequestException({
        message: "Status core harus Available atau Used.",
      });
    }
    return this.db.transaction(async (client) => {
      const { rows: segment } = await client.query(
        "SELECT id FROM network_assets WHERE id=$1 AND asset_type='segment' FOR UPDATE",
        [assetId]
      );
      if (!segment.length) {
        throw new NotFoundException({ message: "Segmen tidak ditemukan." });
      }
      const { rows } = await client.query(
        "SELECT id,status FROM network_cores WHERE asset_id=$1 AND core_number=$2 FOR UPDATE",
        [assetId, coreNumber]
      );
      if (!rows.length) {
        throw new NotFoundException({ message: "Core tidak ditemukan." });
      }
      if (rows[0].status === "Booked") {
        throw new ConflictException({
          message: "Core yang sedang dibooking tidak dapat diubah.",
        });
      }
      const { rows: allocated } = await client.query(
        `SELECT 1 FROM booking_core_sections WHERE core_id=$1 AND status IN ('Booked','Used')
               UNION ALL SELECT 1 FROM booking_cores bc JOIN bookings b ON b.id=bc.booking_id
                 WHERE bc.core_id=$1 AND b.status IN ('Booked','Used') LIMIT 1`,
        [rows[0].id]
      );
      if (allocated.length && rows[0].status !== status) {
        throw new ConflictException({ message: "Core memiliki alokasi booking aktif dan tidak dapat diubah." });
      }
      await client.query(
        "UPDATE network_cores SET status=$3 WHERE asset_id=$1 AND core_number=$2",
        [assetId, coreNumber, status]
      );
      await client.query(
        `UPDATE network_assets SET attributes=attributes-'__coreUsageVerified' || jsonb_build_object('__coreUsageVerification',COALESCE(attributes->'__coreUsageVerification','{}'::jsonb) || '{"verified":false,"reviewRequired":true}'::jsonb),updated_at=now() WHERE id=$1`,
        [assetId]
      );
      await client.query("DELETE FROM network_core_inspections WHERE core_id=$1", [rows[0].id]);
      await audit(
        client,
        userId,
        "CORE_STATUS_CHANGED",
        "CORE",
        `${assetId}:${coreNumber}`,
        { assetId, coreNumber, status }
      );
      if (status === "Available") {
        await allocateWaiting(client, assetId, userId);
      }
      const { rows: current } = await client.query(
        "SELECT status FROM network_cores WHERE asset_id=$1 AND core_number=$2",
        [assetId, coreNumber]
      );
      return { assetId, coreNumber, status: current[0].status };
    });
  }
  async dashboard(company?: string, page = 1, pageSize = 10, province?: string, installation?: string, view: "full" | "summary" | "segments" = "full") {
    const verified = "(a.source='managed' OR a.attributes->'__coreUsageVerification'->>'verified'='true' OR a.attributes->>'__coreUsageVerified'='true')";
    const segmentsOnly = view === "segments";
    const selectedCompany = company?.trim() || null;
    const unassignedCompany = selectedCompany === "__unassigned__";
    const companyValue = unassignedCompany ? null : selectedCompany;
    const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
    const safePageSize = Number.isFinite(pageSize)
      ? Math.max(1, Math.min(50, Math.floor(pageSize)))
      : 10;
    const offset = (safePage - 1) * safePageSize;
    const [assets, bookings, activity, companyData] = await Promise.all([
      view === "full" ? this.db.query(`SELECT (SELECT count(*)::int FROM network_assets WHERE asset_type='segment') AS segments,
       COALESCE((SELECT sum(total_cores)::int FROM network_assets WHERE asset_type='segment'),0) AS "totalCores",
       (SELECT count(*)::int FROM network_core_booking_status c JOIN network_assets a ON a.id=c.asset_id WHERE a.asset_type='segment' AND c.status='Used') AS "usedCores",
       (SELECT count(*)::int FROM network_core_booking_status c JOIN network_assets a ON a.id=c.asset_id WHERE a.asset_type='segment' AND c.status='Booked') AS "bookedCores"`) : undefined,
      view === "full" ? this.booking.listBookings() : undefined,
      view === "summary" ? this.db.query(`SELECT
        (SELECT count(*)::int FROM bookings b
          WHERE b.status='Waiting List') AS "waitingCount",
        COALESCE((SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent."requestedAt" DESC,recent.id DESC) FROM (
          SELECT b.id,b.customer,b.cores,b.status,b.requested_at AS "requestedAt"
          FROM bookings b
          ORDER BY b.requested_at DESC,b.id DESC LIMIT 4
        ) recent),'[]'::jsonb) AS "recentBookings"`) : undefined,
      this.db.transaction(async (client) => {
        await client.query("SET LOCAL jit = off");
        return client.query(
        `WITH legacy_imports AS (
          SELECT DISTINCT ON (created_at) created_at, entity_id
          FROM audit_logs
          WHERE action='NETWORK_IMPORTED' AND entity_type='NETWORK_IMPORT'
            AND details->>'source'='kml/kmz'
          ORDER BY created_at,id
        ), package_names AS (
          SELECT DISTINCT ON (entity_id) entity_id, details->>'fileName' AS file_name
          FROM audit_logs
          WHERE action='NETWORK_IMPORTED' AND entity_type='NETWORK_IMPORT'
            AND details->>'source'='kml/kmz'
          ORDER BY entity_id,id
        ), core_usage AS (
          SELECT asset_id,
            count(*) FILTER (WHERE status='Used')::int AS "usedCores",
            count(*) FILTER (WHERE status='Booked')::int AS "bookedCores",
            count(*) FILTER (WHERE status='Available')::int AS "idleCores"
          FROM network_core_booking_status
          JOIN network_assets a ON a.id=asset_id AND a.asset_type='segment' AND ${verified}
          GROUP BY asset_id
        ), base AS ${segmentsOnly ? "NOT MATERIALIZED" : "MATERIALIZED"} (
          SELECT a.id,a.name,
            COALESCE(
              NULLIF(btrim(a.area),''),NULLIF(btrim(a.attributes->>'Region'),''),
              NULLIF(btrim(a.attributes->>'region'),''),NULLIF(btrim(a.attributes->>'Wilayah'),''),
              NULLIF(btrim(a.attributes->>'wilayah'),''),NULLIF(btrim(a.attributes->>'Kota'),''),
              NULLIF(btrim(a.attributes->>'kota'),''),
              CASE WHEN ${dashboardProvince}<>'Provinsi belum dicatat'
                THEN 'Provinsi · ' || ${dashboardProvince}
                ELSE 'Wilayah belum dicatat' END
            ) AS area,
            ${dashboardProvince} AS province,
            a.cable_type AS "cableType",
            ${dashboardInstallation} AS installation,
            ${segmentsOnly && !selectedCompany ? "NULL::text" : assetCompany} AS company,
            COALESCE(ST_Length(a.geometry::geography),0)::float8 AS "lengthMeters",
            COALESCE(${verified},false) AS verified,
            a.total_cores AS "totalCores"
            ${segmentsOnly ? "" : `,
            CASE WHEN ${verified} THEN COALESCE(c."usedCores",0) ELSE 0 END AS "usedCores",
            CASE WHEN ${verified} THEN COALESCE(c."bookedCores",0) ELSE 0 END AS "bookedCores",
            CASE WHEN ${verified} THEN COALESCE(c."idleCores",0) ELSE 0 END AS "idleCores"`}
          FROM network_assets a
          LEFT JOIN indonesia_provinces p ON p.code=a.attributes->>'__atlasProvinceCode'
          ${segmentsOnly ? "" : "LEFT JOIN core_usage c ON c.asset_id=a.id"}
          ${segmentsOnly && !selectedCompany ? "" : `LEFT JOIN legacy_imports legacy ON legacy.created_at=a.created_at
            AND a.source='kml' AND a.attributes->>'__atlasImportId' IS NULL
          LEFT JOIN package_names package_import
            ON package_import.entity_id=COALESCE(a.attributes->>'__atlasImportId',legacy.entity_id)`}
          WHERE a.asset_type='segment'
        ), company_totals AS (
          SELECT company,count(*)::int AS "segmentCount",sum("lengthMeters")::float8 AS "lengthMeters"
          FROM base GROUP BY company
        ), company_segments AS (
          SELECT * FROM base
          WHERE CASE
            WHEN $1::boolean THEN company IS NULL
            WHEN $2::text IS NULL THEN true
            ELSE lower(company)=lower($2)
          END
        ), province_segments AS (
          SELECT * FROM company_segments WHERE ($3::text IS NULL OR province=$3)
        ), filtered AS ${segmentsOnly ? "NOT MATERIALIZED" : "MATERIALIZED"} (
          SELECT * FROM province_segments WHERE ($4::text IS NULL OR installation=$4)
        ), area_totals AS (
          SELECT area,province,count(*)::int AS "segmentCount",sum("lengthMeters")::float8 AS "lengthMeters"
          FROM filtered GROUP BY area,province
        )
        SELECT
          ${segmentsOnly ? `
            COALESCE((SELECT jsonb_agg(to_jsonb(items) ORDER BY items."lengthMeters" DESC,items.name,items.id) FROM (
              SELECT page.id,page.name,page.area,page.province,page."cableType",page.installation,
                page."lengthMeters",page."totalCores",usage."usedCores",usage."bookedCores",usage."idleCores"
              FROM (SELECT * FROM filtered ORDER BY "lengthMeters" DESC,name,id LIMIT $5 OFFSET $6) page
              CROSS JOIN LATERAL (
                SELECT count(*) FILTER (WHERE status='Used')::int AS "usedCores",
                  count(*) FILTER (WHERE status='Booked')::int AS "bookedCores",
                  count(*) FILTER (WHERE status='Available')::int AS "idleCores"
                FROM network_core_booking_status WHERE page.verified AND asset_id=page.id
              ) usage
            ) items),'[]'::jsonb) AS "segmentItems"
          ` : `
          (SELECT count(*)::int FROM company_totals WHERE company IS NOT NULL) AS "companyCount",
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'value',COALESCE(company,'__unassigned__'),
            'name',COALESCE(company,'Tanpa perusahaan'),
            'segmentCount',"segmentCount",
            'lengthMeters',"lengthMeters"
          ) ORDER BY company NULLS LAST) FROM company_totals),'[]'::jsonb) AS companies,
          (SELECT jsonb_build_object(
            'segmentCount',count(*)::int,
            'lengthMeters',COALESCE(sum("lengthMeters"),0)::float8,
            'provinceCount',count(DISTINCT NULLIF(province,'Provinsi belum dicatat'))::int,
            'areaCount',count(DISTINCT NULLIF(area,'Wilayah belum dicatat'))::int,
            'totalCores',COALESCE(sum("totalCores"),0)::int,
            'verifiedCores',COALESCE(sum("totalCores") FILTER (WHERE verified),0)::int,
            'unverifiedCores',COALESCE(sum("totalCores") FILTER (WHERE NOT verified),0)::int,
            'usedCores',COALESCE(sum("usedCores"),0)::int,
            'bookedCores',COALESCE(sum("bookedCores"),0)::int,
            'idleCores',COALESCE(sum("idleCores"),0)::int
          ) FROM filtered) AS "companySummary",
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
            'area',area,'province',province,'segmentCount',"segmentCount",'lengthMeters',"lengthMeters"
          ) ORDER BY "segmentCount" DESC,"lengthMeters" DESC,area)
            FROM (SELECT * FROM area_totals ORDER BY "segmentCount" DESC,"lengthMeters" DESC,area LIMIT 8) areas),'[]'::jsonb) AS regions,
          ARRAY(SELECT DISTINCT province FROM base ORDER BY province) AS provinces,
          ARRAY(SELECT DISTINCT installation FROM province_segments ORDER BY installation) AS installations,
          (SELECT count(*)::int FROM filtered) AS "segmentTotal"
          ${view === "summary" ? "" : `,
          COALESCE((SELECT jsonb_agg(to_jsonb(segments)) FROM (
            SELECT id,name,area,province,"cableType",installation,"lengthMeters","totalCores","usedCores","bookedCores","idleCores"
            FROM filtered ORDER BY "lengthMeters" DESC,name,id LIMIT $5 OFFSET $6
          ) segments),'[]'::jsonb) AS "segmentItems"`}
          `}`,
        [unassignedCompany, companyValue, province?.trim() || null, installation?.trim() || null, ...(view === "summary" ? [] : [safePageSize, offset])]
        );
      }),
    ]);
    if (segmentsOnly) return { ...companyData.rows[0], page: safePage, pageSize: safePageSize };
    if (activity) return { ...companyData.rows[0], ...activity.rows[0] };
    return {
      ...assets?.rows[0],
      recentBookings: bookings?.slice(0, 4),
      ...companyData.rows[0],
      page: safePage,
      pageSize: safePageSize,
      waitingCount: bookings?.filter((item) => item.status === "Waiting List")
        .length,
    };
  }
  async networkUsageReport() {
    const { rows } =
      await this.db.query(`SELECT a.id,a.name,a.area,a.cable_type AS "cableType",a.total_cores AS "totalCores",
      count(c.id) FILTER (WHERE c.status='Used')::int AS "usedCores",
      count(c.id) FILTER (WHERE c.status='Available')::int AS "availableCores",
      count(c.id) FILTER (WHERE c.status='Booked')::int AS "bookedCores",
      (SELECT count(*)::int FROM bookings b WHERE b.status='Waiting List' AND (EXISTS (SELECT 1 FROM booking_segments bs WHERE bs.booking_id=b.id AND bs.segment_id=a.id) OR (b.segment_id=a.id AND NOT EXISTS (SELECT 1 FROM booking_segments bs WHERE bs.booking_id=b.id)))) AS "waitingList",
      a.installation,a.road_side AS side,a.pole,a.pole_height AS "poleHeight",a.odc,a.odp,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('assetId',linked.id,'kind',r.kind,'name',linked.name,'poleHeight',linked.pole_height) ORDER BY r.kind,linked.name)
        FROM network_asset_relations r JOIN network_assets linked ON linked.id=r.asset_id WHERE r.segment_id=a.id),'[]'::jsonb) AS "relatedAssets"
      FROM network_assets a LEFT JOIN network_core_booking_status c ON c.asset_id=a.id
      WHERE a.asset_type='segment' GROUP BY a.id ORDER BY a.area,a.name`);
    return rows;
  }
  async getCableNamePattern() {
    const { rows } = await this.db.query(
      "SELECT value FROM app_settings WHERE key='cable_name_pattern'"
    );
    return {
      pattern: String(rows[0]?.value ?? "^AT-[A-Z]{3}-[A-Z]{3}-FO-[0-9]{3}$"),
    };
  }
  async setCableNamePattern(pattern: string, userId: string) {
    if (!pattern || pattern.length > 200) {
      throw new BadRequestException({
        message: "Pola nama kabel wajib diisi (maksimal 200 karakter).",
      });
    }
    try {
      // biome-ignore lint/correctness/noUnusedInstantiation: the constructor throws on invalid syntax, which is the check
      new RegExp(pattern);
    } catch {
      throw new BadRequestException({
        message: "Pola nama kabel bukan regular expression yang valid.",
      });
    }
    await this.db.query(
      "INSERT INTO app_settings(key,value) VALUES('cable_name_pattern',$1::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
      [JSON.stringify(pattern)]
    );
    await this.db.query(
      "INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'CABLE_NAME_PATTERN_UPDATED','SETTING','cable_name_pattern',$2::jsonb)",
      [userId, JSON.stringify({ pattern })]
    );
    return { pattern };
  }
  async nearbyTerminations(
    longitude: number,
    latitude: number,
    allowExpand2km = false
  ) {
    const { rows } = await this.db.query<{
      id: string;
      name: string;
      type: string;
      attributes: Record<string, unknown>;
      longitude: number;
      latitude: number;
      distance: number;
    }>(
      `WITH points AS (
        SELECT a.id, a.name, a.geometry, a.attributes,
          CASE
            WHEN label ~ '(^|[^a-z0-9])olt([^a-z0-9]|$)' THEN 'OLT'
            WHEN label ~ '(^|[^a-z0-9])otb([^a-z0-9]|$)' THEN 'OTB'
            WHEN label ~ '(^|[^a-z0-9])odc([^a-z0-9]|$)' THEN 'ODC'
            WHEN label ~ '(^|[^a-z0-9])(odp|fat|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)' THEN 'ODP'
            WHEN label ~ '(^|[^a-z0-9])(closure|cs[-_ ]?[0-9]+c)([^a-z0-9]|$)' THEN 'Closure'
            WHEN label ~ '(^|[^a-z0-9])(slack|coil|slk[-_ ]?[0-9]+)([^a-z0-9]|$)' THEN 'Slack / Coil'
          END AS type
        FROM network_assets a
        CROSS JOIN LATERAL (SELECT lower(concat_ws(' ',a.name,a.attributes->>'folderPath',a.attributes->>'assetKind',a.attributes->>'Tipe Perangkat',a.attributes->>'tipe_perangkat')) AS label) labels
        WHERE a.asset_type='asset' AND GeometryType(a.geometry)='POINT'
          AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
      ), selected AS (
        SELECT *, ST_Distance(geometry::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) AS distance
        FROM points WHERE type IS NOT NULL
          AND ST_DWithin(geometry::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,$3)
      )
      SELECT id,name,type,attributes,ST_X(geometry) AS longitude,ST_Y(geometry) AS latitude,distance
      FROM selected ORDER BY distance,id`,
      [longitude, latitude, allowExpand2km ? 2000 : 1000]
    );
    const radius =
      [500, 1000, ...(allowExpand2km ? [2000] : [])].find((r) =>
        rows.some((row) => row.distance <= r)
      ) ?? (allowExpand2km ? 2000 : 1000);
    const points = rows.filter((row) => row.distance <= radius);
    if (!points.length) {
      return { points: [], searchRadiusMeters: radius };
    }
    const { rows: cables } = await this.db.query<{
      pointId: string;
      id: string;
      name: string;
      totalCores: number;
      recorded: boolean;
      distanceMeters: number;
      verified: boolean;
      used: number;
      booked: number;
      usedNumbers: number[];
      bookedNumbers: number[];
      available: number[];
      geometry: unknown;
    }>(
      `SELECT p.id AS "pointId", c.id,c.name,c.total_cores AS "totalCores",
        (EXISTS(SELECT 1 FROM network_asset_relations r WHERE r.asset_id=p.id AND r.segment_id=c.id) OR EXISTS(SELECT 1 FROM network_core_mappings m JOIN network_cores mc ON mc.id IN (m.core_a_id,m.core_b_id) WHERE m.node_asset_id=p.id AND mc.asset_id=c.id)) AS recorded,
        ST_Distance(p.geometry::geography,c.geometry::geography) AS "distanceMeters",
        COALESCE((c.source='managed' OR c.attributes->'__coreUsageVerification'->>'verified'='true' OR c.attributes->>'__coreUsageVerified'='true'), false) AS verified,
            (SELECT count(*)::int FROM network_core_booking_status x WHERE x.asset_id=c.id AND x.status='Used') AS used,
            (SELECT count(*)::int FROM network_core_booking_status x WHERE x.asset_id=c.id AND x.status='Booked') AS booked,
            (SELECT COALESCE(array_agg(x.core_number ORDER BY x.core_number),ARRAY[]::integer[]) FROM network_core_booking_status x WHERE x.asset_id=c.id AND x.status='Used') AS "usedNumbers",
            (SELECT COALESCE(array_agg(x.core_number ORDER BY x.core_number),ARRAY[]::integer[]) FROM network_core_booking_status x WHERE x.asset_id=c.id AND x.status='Booked') AS "bookedNumbers",
            (SELECT COALESCE(array_agg(x.core_number ORDER BY x.core_number),ARRAY[]::integer[]) FROM network_core_booking_status x WHERE x.asset_id=c.id AND x.status='Available') AS available,
        ST_AsGeoJSON(c.geometry)::json AS geometry
      FROM network_assets p
      JOIN LATERAL (
        SELECT nearby.id FROM network_assets nearby
        WHERE nearby.asset_type='segment'
          AND ST_DWithin(nearby.geometry::geography,p.geometry::geography,20)
        UNION
        SELECT r.segment_id FROM network_asset_relations r WHERE r.asset_id=p.id
        UNION
        SELECT mc.asset_id FROM network_core_mappings m
        JOIN network_cores mc ON mc.id IN (m.core_a_id,m.core_b_id)
        WHERE m.node_asset_id=p.id
      ) candidate ON true
      JOIN network_assets c ON c.id=candidate.id AND c.asset_type='segment'
        AND GeometryType(c.geometry) IN ('LINESTRING','MULTILINESTRING')
      WHERE p.id=ANY($1::text[]) ORDER BY p.id,recorded DESC,"distanceMeters",c.id`,
      [points.map((point) => point.id)]
    );
    const { rows: related } = await this.db.query(
      `SELECT DISTINCT origin.asset_id AS "pointId", other.asset_id AS id, a.name, other.kind, origin.segment_id AS "cableId"
       FROM network_asset_relations origin
       JOIN network_asset_relations other ON other.segment_id=origin.segment_id AND other.asset_id<>origin.asset_id
       JOIN network_assets a ON a.id=other.asset_id
       WHERE origin.asset_id=ANY($1::text[]) ORDER BY origin.asset_id,a.name,other.asset_id`,
      [points.map((point) => point.id)]
    );
    // Endpoint candidates must include terminations outside the search radius.
    const { rows: endpoints } = await this.db.query(
      `WITH points AS (
        SELECT a.id,a.name,a.geometry,lower(concat_ws(' ',a.name,a.attributes->>'folderPath',a.attributes->>'assetKind',a.attributes->>'Tipe Perangkat',a.attributes->>'tipe_perangkat')) AS label
        FROM network_assets a WHERE a.asset_type='asset' AND GeometryType(a.geometry)='POINT' AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
      ), ends AS (
        SELECT c.id, side, CASE WHEN side='start' THEN ST_StartPoint(CASE WHEN GeometryType(c.geometry)='LINESTRING' THEN c.geometry ELSE ST_GeometryN(c.geometry,1) END)
          ELSE ST_EndPoint(CASE WHEN GeometryType(c.geometry)='LINESTRING' THEN c.geometry ELSE ST_GeometryN(c.geometry,ST_NumGeometries(c.geometry)) END) END AS geom
        FROM network_assets c CROSS JOIN (VALUES ('start'),('end')) v(side) WHERE c.id=ANY($1::text[])
      )
      SELECT e.id,e.side,p.id AS "pointId",p.name,ST_Distance(e.geom::geography,p.geometry::geography) AS "distanceMeters"
      FROM ends e JOIN LATERAL (SELECT * FROM points p WHERE p.label ~ '(^|[^a-z0-9])(olt|otb|odc|odp|fat|closure|slack|coil|cs[-_ ]?[0-9]+c|slk[-_ ]?[0-9]+|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)' AND ST_DWithin(e.geom::geography,p.geometry::geography,20) ORDER BY ST_Distance(e.geom::geography,p.geometry::geography),p.id LIMIT 1) p ON true`,
      [[...new Set(cables.map((cable) => cable.id))]]
    );
    return {
      points: points.map((point) => ({
        ...point,
        cables: cables
          .filter((cable) => cable.pointId === point.id)
          .map(({ geometry, pointId, ...cable }) => ({
            ...cable,
            available: cable.verified ? cable.available : null,
            end:
              endpoints.find(
                (end) => end.id === cable.id && end.side === "end"
              ) ?? null,
            start:
              endpoints.find(
                (end) => end.id === cable.id && end.side === "start"
              ) ?? null,
          })),
        relatedDevices: related
          .filter((device) => device.pointId === point.id)
          .map(({ pointId, ...device }) => device),
      })),
      searchRadiusMeters: radius,
    };
  }

  async terminationPatterns(longitude: number, latitude: number) {
    const { rows } = await this.db.query<{ type: string; sampleSize: number; medianMeters: number }>(
      `WITH location AS (SELECT ST_SetSRID(ST_MakePoint($1,$2),4326) AS geom),
       points AS (
         SELECT DISTINCT a.geometry,
           CASE
             WHEN label ~ '(^|[^a-z0-9])olt([^a-z0-9]|$)' THEN 'OLT'
             WHEN label ~ '(^|[^a-z0-9])otb([^a-z0-9]|$)' THEN 'OTB'
             WHEN label ~ '(^|[^a-z0-9])odc([^a-z0-9]|$)' THEN 'ODC'
             WHEN label ~ '(^|[^a-z0-9])(odp|fat|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)' THEN 'ODP'
             WHEN label ~ '(^|[^a-z0-9])(closure|cs[-_ ]?[0-9]+c)([^a-z0-9]|$)' THEN 'Closure'
             WHEN label ~ '(^|[^a-z0-9])(slack|coil|slk[-_ ]?[0-9]+)([^a-z0-9]|$)' THEN 'Slack / Coil'
           END AS type
         FROM network_assets a CROSS JOIN location l CROSS JOIN LATERAL
           (SELECT lower(concat_ws(' ',a.name,a.attributes->>'folderPath',a.attributes->>'assetKind',a.attributes->>'Tipe Perangkat',a.attributes->>'tipe_perangkat')) AS label) labels
         WHERE a.source='kml' AND a.asset_type='asset' AND GeometryType(a.geometry)='POINT'
           AND ST_DWithin(a.geometry::geography,l.geom::geography,2000)
       ), nearest AS (
         SELECT a.type, min(ST_Distance(a.geometry::geography,b.geometry::geography)) AS distance
         FROM points a JOIN points b ON a.type=b.type AND NOT ST_Equals(a.geometry,b.geometry)
           AND ST_DWithin(a.geometry::geography,b.geometry::geography,500)
           AND ST_Distance(a.geometry::geography,b.geometry::geography)>1
         WHERE a.type IS NOT NULL GROUP BY a.type,a.geometry
       )
       SELECT type,count(*)::int AS "sampleSize",percentile_cont(0.5) WITHIN GROUP (ORDER BY distance) AS "medianMeters"
       FROM nearest GROUP BY type`,
      [longitude, latitude]
    );
    return rows;
  }

  async terminationsAlongRoute(geometry: unknown) {
    const { rows } = await this.db.query<{
      id: string;
      name: string;
      type: string;
      longitude: number;
      latitude: number;
      distanceToRouteMeters: number;
      recordedCables: number;
    }>(
      `WITH route AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS geom), points AS (
        SELECT a.id,a.name,a.geometry,
          CASE
            WHEN label ~ '(^|[^a-z0-9])pop([^a-z0-9]|$)' THEN 'POP'
            WHEN label ~ '(^|[^a-z0-9])olt([^a-z0-9]|$)' THEN 'OLT'
            WHEN label ~ '(^|[^a-z0-9])otb([^a-z0-9]|$)' THEN 'OTB'
            WHEN label ~ '(^|[^a-z0-9])odc([^a-z0-9]|$)' THEN 'ODC'
            WHEN label ~ '(^|[^a-z0-9])(odp|fat|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)' THEN 'ODP'
            WHEN label ~ '(^|[^a-z0-9])(closure|cs[-_ ]?[0-9]+c)([^a-z0-9]|$)' THEN 'Closure'
            WHEN label ~ '(^|[^a-z0-9])(slack|coil|slk[-_ ]?[0-9]+)([^a-z0-9]|$)' THEN 'Slack / Coil'
          END AS type
        FROM network_assets a CROSS JOIN LATERAL
          (SELECT lower(concat_ws(' ',a.name,a.attributes->>'folderPath',a.attributes->>'assetKind',a.attributes->>'Tipe Perangkat',a.attributes->>'tipe_perangkat')) AS label) labels
        WHERE a.asset_type='asset' AND GeometryType(a.geometry)='POINT' AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
      )
      SELECT p.id,p.name,p.type,ST_X(p.geometry) AS longitude,ST_Y(p.geometry) AS latitude,
        ST_Distance(p.geometry::geography,r.geom::geography) AS "distanceToRouteMeters",
        (SELECT count(*)::int FROM (
          SELECT rel.segment_id FROM network_asset_relations rel WHERE rel.asset_id=p.id
          UNION SELECT mc.asset_id FROM network_core_mappings m JOIN network_cores mc ON mc.id IN (m.core_a_id,m.core_b_id) WHERE m.node_asset_id=p.id
        ) linked) AS "recordedCables"
      FROM points p CROSS JOIN route r
      WHERE p.type IS NOT NULL AND ST_DWithin(p.geometry::geography,r.geom::geography,20)
      ORDER BY ST_LineLocatePoint(r.geom,p.geometry),p.id LIMIT 100`,
      [JSON.stringify(geometry)]
    );
    return rows;
  }

  async cableEndsAlongRoute(geometry: unknown) {
    const { rows } = await this.db.query<{
      cableId: string;
      cableName: string;
      longitude: number;
      latitude: number;
      distanceMeters: number;
    }>(
      `WITH route AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS geom),
      ends AS (
        SELECT a.id,a.name,ST_StartPoint(part.geom) AS point
        FROM network_assets a CROSS JOIN route r CROSS JOIN LATERAL ST_Dump(ST_CollectionExtract(a.geometry,2)) part
        WHERE a.asset_type='segment' AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
          AND ST_DWithin(a.geometry::geography,r.geom::geography,10)
        UNION ALL
        SELECT a.id,a.name,ST_EndPoint(part.geom) AS point
        FROM network_assets a CROSS JOIN route r CROSS JOIN LATERAL ST_Dump(ST_CollectionExtract(a.geometry,2)) part
        WHERE a.asset_type='segment' AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
          AND ST_DWithin(a.geometry::geography,r.geom::geography,10)
      )
      SELECT e.id AS "cableId",e.name AS "cableName",
        ST_X(e.point) AS longitude,ST_Y(e.point) AS latitude,
        ST_Distance(e.point::geography,r.geom::geography) AS "distanceMeters"
      FROM ends e CROSS JOIN route r
      WHERE e.point IS NOT NULL AND ST_DWithin(e.point::geography,r.geom::geography,10)
        AND NOT ST_DWithin(e.point::geography,ST_StartPoint(r.geom)::geography,20)
        AND NOT ST_DWithin(e.point::geography,ST_EndPoint(r.geom)::geography,20)
      ORDER BY ST_LineLocatePoint(r.geom,e.point),e.id LIMIT 100`,
      [JSON.stringify(geometry)]
    );
    return rows;
  }

  async nearestNetwork(
    longitude: number,
    latitude: number,
    allowExpand2km = false,
    assetId?: string
  ) {
    for (const radius of allowExpand2km ? [500, 1000, 2000] : [500, 1000]) {
      const { rows } = await this.db.query<{
        id: string;
        name: string;
        area: string;
        cableType: string;
        assetType: string;
        totalCores: number;
        attributes: Record<string, unknown>;
        source: string;
        nearestPoint: {
          coordinates: [number, number];
        };
        straightDistanceMeters: number;
        searchRadiusMeters: number;
        geometry: unknown;
      }>(
        `SELECT a.id,a.name,a.area,a.cable_type AS "cableType",a.asset_type AS "assetType",a.total_cores AS "totalCores",a.attributes,a.source,
        ST_AsGeoJSON(a.geometry)::json AS geometry,
        ST_AsGeoJSON(ST_ClosestPoint(a.geometry,ST_SetSRID(ST_MakePoint($1,$2),4326)))::json AS "nearestPoint",
        ST_Distance(a.geometry::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) AS "straightDistanceMeters",
        $3::int AS "searchRadiusMeters"
        FROM network_assets a
        WHERE a.asset_type='asset' AND GeometryType(a.geometry)='POINT'
          AND lower(concat_ws(' ',a.name,a.attributes->>'folderPath',a.attributes->>'assetKind',a.attributes->>'Tipe Perangkat',a.attributes->>'tipe_perangkat')) ~ '(^|[^a-z0-9])(olt|otb|odc|odp|fat|closure|slack|coil|cs[-_ ]?[0-9]+c|slk[-_ ]?[0-9]+|spl[-_ ]?1[:_-][0-9]+)([^a-z0-9]|$)'
          AND COALESCE(a.attributes->>'source','') <> 'ftth-design'
          AND ($4::text IS NULL OR a.id=$4)
          AND ST_DWithin(a.geometry::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,$3)
        ORDER BY         ST_Distance(a.geometry::geography,ST_SetSRID(ST_MakePoint($1,$2),4326)::geography),a.id LIMIT 1`,
        [longitude, latitude, radius, assetId ?? null]
      );
      if (rows[0]) {
        const asset = rows[0];
        const { rows: counts } = await this.db.query(
          `SELECT count(*) FILTER(WHERE status='Used')::int AS used,count(*) FILTER(WHERE status='Booked')::int AS booked,count(*) FILTER(WHERE status='Available')::int AS available FROM network_core_booking_status WHERE asset_id=$1`,
          [asset.id]
        );
        const { rows: connectedCables } = await this.db.query(
          `SELECT a.id,a.name,a.total_cores AS "totalCores",
            COALESCE((a.source='managed' OR a.attributes->'__coreUsageVerification'->>'verified'='true' OR a.attributes->>'__coreUsageVerified'='true'), false) AS verified,
            count(c.id) FILTER (WHERE c.status='Used')::int AS used,
            count(c.id) FILTER (WHERE c.status='Booked')::int AS booked,
            count(c.id) FILTER (WHERE c.status='Available')::int AS available,
            (SELECT count(DISTINCT mc.id)::int FROM network_core_mappings m JOIN network_cores mc ON mc.id IN (m.core_a_id,m.core_b_id) WHERE m.node_asset_id=$1 AND mc.asset_id=a.id) AS "mappedCores"
           FROM network_assets a LEFT JOIN network_core_booking_status c ON c.asset_id=a.id
           WHERE a.asset_type='segment' AND (EXISTS (SELECT 1 FROM network_asset_relations r WHERE r.asset_id=$1 AND r.segment_id=a.id)
             OR EXISTS (SELECT 1 FROM network_core_mappings m JOIN network_cores mc ON mc.id IN (m.core_a_id,m.core_b_id) WHERE m.node_asset_id=$1 AND mc.asset_id=a.id))
           GROUP BY a.id ORDER BY a.name`,
          [asset.id]
        );
        const attributes = asset.attributes ?? {};
        const deviceType =
          Object.entries(attributes).find(([key]) =>
            /^(tipe[ _]?perangkat|assetKind)$/iu.test(key)
          )?.[1] ?? (asset.assetType === "segment" ? "Kabel" : "Aset jaringan");
        const capacityFields = Object.entries(attributes)
          .filter(
            ([key]) =>
              !key.startsWith("__") &&
              /core|port|splitter|spesifikasi|kapasitas/iu.test(key)
          )
          .map(([label, value]) => ({ label, value }));
        const verification =
          attributes.__coreUsageVerification &&
          typeof attributes.__coreUsageVerification === "object"
            ? (attributes.__coreUsageVerification as Record<string, unknown>)
            : null;
        const verified =
          asset.source === "managed" ||
          verification?.verified === true ||
          attributes.__coreUsageVerified === true;
        const full =
          asset.assetType === "segment" &&
          asset.totalCores > 0 &&
          (counts[0]?.used ?? 0) + (counts[0]?.booked ?? 0) >= asset.totalCores;
        const chamber = /handhole|manhole|^(HH|MH)$/iu.test(String(deviceType));
        const recommendation = full
          ? "CORE_FULL"
          : chamber && !connectedCables.length
            ? "NO_CABLE_RELATION"
            : asset.assetType === "segment" &&
                verified &&
                asset.totalCores > 0 &&
                counts[0]?.available > 0
              ? "CAPACITY_AVAILABLE"
              : "SURVEY_REQUIRED";
        const recommendationReason = full
          ? "Core tercatat penuh. Titik ini tidak direkomendasikan untuk sambungan baru."
          : chamber && !connectedCables.length
            ? "Aset akses kabel belum memiliki relasi kabel. Titik sambung perlu diperiksa."
            : recommendation === "CAPACITY_AVAILABLE"
              ? "Core tersedia tercatat dan diprioritaskan di antara kandidat dalam radius pencarian. Kelayakan fisik tetap perlu diperiksa."
              : "Kapasitas atau pemakaian belum terverifikasi. Jalur kabel merupakan estimasi untuk survei.";
        return {
          ...asset,
          capacity: {
            availableCores: counts[0]?.available ?? 0,
            bookedCores: counts[0]?.booked ?? 0,
            connectedCables: connectedCables.map((cable) => ({
              ...cable,
              used: cable.verified ? cable.used : null,
              booked: cable.verified ? cable.booked : null,
              available: cable.verified ? cable.available : null,
            })),
            deviceType: String(deviceType),
            fields: capacityFields,
            recommendation,
            recommendationReason,
            totalCores:
              asset.assetType === "segment" && asset.totalCores > 0
                ? asset.totalCores
                : null,
            usageVerified:
              asset.source === "managed" ||
              verification?.verified === true ||
              attributes.__coreUsageVerified === true,
            usedCores: counts[0]?.used ?? 0,
            verification:
              verification?.verified === true
                ? {
                    note: verification.note,
                    source: verification.source,
                    verifiedAt: verification.verifiedAt,
                  }
                : null,
          },
        };
      }
    }
    return null;
  }
  async notifications(userId: string) {
    const { rows } = await this.db.query(
      'SELECT id,title,message,booking_id AS "bookingId",read_at AS "readAt",created_at AS "createdAt" FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',
      [userId]
    );
    return rows;
  }
  async markNotificationRead(id: string, userId: string) {
    await this.db.transaction(async (client) => {
      const { rowCount } = await client.query(
        "UPDATE notifications SET read_at=now() WHERE id=$1 AND user_id=$2",
        [id, userId]
      );
      if (!rowCount) {
        throw new NotFoundException({ message: "Notifikasi tidak ditemukan." });
      }
      await audit(client, userId, "NOTIFICATION_READ", "NOTIFICATION", id, {
        read: true,
      });
    });
    return { id, read: true };
  }
}
