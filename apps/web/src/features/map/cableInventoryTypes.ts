import type { TubeConfig } from "../../lib/core-reference";
export type ImpactedBooking = { bookingId: string; customer: string; status: string };
export type CoreConnection = {
  id?: string; side: "A" | "B" | "R"; nodeAssetId: string; nodeAssetName?: string;
  longitude?: number; latitude?: number; routeMeasureM?: number | null;
  routePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionType: "termination" | "device_port" | "splice";
  closureAction?: string | null;
  portReference?: string | null; connectionGroupId?: string; verificationStatus?: string;
  portPatch?: { kind: "terminate" | "spare" | "wholesale" | "dedicated"; port: string; outputPort?: string; circuitId?: string } | null;
  peerSegmentId?: string; peerSegmentName?: string; peerCoreNumber?: number;
  peerSide?: "A" | "B" | "R"; peerRouteMeasureM?: number;
  peerRoutePhysicalSide?: "toward_A" | "toward_B" | null; peerReference?: string;
  peerStatus?: string; peerBookings?: ImpactedBooking[];
};
export type InventoryCore = {
  id: string; coreNumber: number; coreInTube: number; tube: number; tubeColor: string; tubeGroup: number; label: string;
  status: "Available" | "Booked" | "Used"; inventoryStatus: "Available" | "Booked" | "Used";
  connections: CoreConnection[];
  allocations: { bookingId: string | null; customer: string; status: string; startMeters: number; endMeters: number; geometry?: GeoJSON.LineString }[];
  legacyBookings: { bookingId: string; customer: string; status: string }[];
};
export type CableInventory = {
  id: string; name: string; totalCores: number; revision: number; lengthMeters: number;
  config: TubeConfig; geometry: GeoJSON.LineString;
  attributes: Record<string, unknown>;
  endpoints: { side: "A" | "B"; nodeAssetId: string; name: string; longitude: number; latitude: number }[];
  cores: InventoryCore[];
};
