import axios, { type AxiosError, type AxiosRequestConfig } from "axios";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorPayload = { message?: string | string[]; code?: string };

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "/api",
  withCredentials: true,
});

apiClient.interceptors.request.use((config) => {
  config.headers.set("Accept", "application/json");
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError<ErrorPayload>) => {
    const payload = error.response?.data;
    const message = Array.isArray(payload?.message)
      ? payload.message.join(", ")
      : (payload?.message ??
        error.message ??
        "Tidak dapat terhubung ke server.");
    const retryAfter = Number(error.response?.headers["x-retry-after"] ?? error.response?.headers["retry-after"]);
    return Promise.reject(new ApiError(
      message,
      error.response?.status ?? 0,
      payload?.code,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined
    ));
  }
);

export async function api<T>(
  path: string,
  options: AxiosRequestConfig = {}
): Promise<T> {
  const response = await apiClient.request<T>({ ...options, url: path });
  return response.data;
}

export const postJson = (data: unknown): AxiosRequestConfig => ({
  method: "POST",
  data,
});

export type NetworkAsset = {
  id: string;
  name: string;
  area: string;
  assetType: string;
  source: "managed" | "kml" | "xlsx";
  cableType: string;
  installation: "Aerial" | "Burial";
  side: "Kiri" | "Kanan";
  pole: string;
  poleHeight: "7 m" | "9 m" | null;
  odc: string;
  odp: string;
  totalCores: number;
  usedCores: number;
  bookedCores: number;
  idleCores: number;
  nameValid?: boolean;
  geometry: Geometry | null;
  geometryType?: string;
  createdAt?: string;
  attributes: Record<string, unknown>;
};
export type NetworkAssetPage = {
  items: NetworkAsset[];
  total: number;
  page: number;
  pageSize: number;
};
export type Booking = {
  id: string;
  customer: string;
  picCustomer: string;
  picCustomerEmail: string;
  picCustomerPhone: string;
  picPresales: string;
  requestedBy: string | null;
  segmentId: string;
  segments: { segmentId: string; name: string; area: string; cores: number; segmentFrom: string; segmentTo: string }[];
  cores: number;
  status:
    | "Pending Approval"
    | "Booked"
    | "Used"
    | "Waiting List"
    | "Rejected"
    | "Released"
    | "Expired";
  requestedAt: string;
  approvedAt: string | null;
  rejectedAt: string | null;
  expiresAt: string | null;
  segmentName: string;
  area: string;
  connectionReviewRequired?: boolean;
  pathRequest?: {
    tubeConfigs?: Record<string, import("./core-reference").TubeConfig>;
    connectionReviewRequired?: boolean;
    startNodeId: string;
    endNodeId: string;
    startName: string;
    needsVerification?: boolean;
    canResubmit?: boolean;
    endName: string;
    intermediateNames?: (string | null)[];
    terminationRecorded?: boolean;
    plannedSplices?: {
      nodeId: string;
      nodeName: string;
      from: { cableId: string; cableName: string; coreNumbers: number[] };
      to: { cableId: string; cableName: string; coreNumbers: number[] };
    }[];
    wholeCableAllocations?: { cableId: string; coreNumber: number }[];
    cableIds: string[];
    cableNames: string[];
    requestedCores: number;
    spanCoreCounts?: number[];
    priceSnapshot?: {
      materialOnly?: boolean;
      cablePlan?: { label: string; meters: number; rateCents: number; totalCents: number; spans?: { name: string; cableCores: number; meters: number; rateCents: number; totalCents: number }[] };
      configured: boolean;
      currency: "IDR";
      unit: "core";
      items: { name: string; unit: string; price: number }[];
      coreRateCents: number;
      allocationCount: number;
      totalCents: number;
      capturedAt: string;
    };
    lengthMeters: number;
    proposedAllocations: { coreId: number; cableId: string; cableName: string; coreNumber: number; startMeters: number; endMeters: number; pathIndex: number }[];
    allocatedSections: { coreId: number; cableId: string; cableName: string; coreNumber: number; startMeters: number; endMeters: number; status: string }[];
  };
};
export type AssetRelation = {
  assetId: string;
  kind: "POLE" | "ODC" | "ODP";
  name: string;
  area?: string;
  poleHeight: "7 m" | "9 m" | null;
};

export const networkQueryKeys = [
  "segments",
  "segment-catalog",
  "bookable-segments",
  "map-assets",
  "network-map-provinces",
  "cores",
  "cable-inventory",
  "core-trace",
  "bookings",
  "dashboard",
  "relations",
  "notifications",
  "audit-trails",
  "network-usage",
] as const;

import type { Geometry } from "geojson";
