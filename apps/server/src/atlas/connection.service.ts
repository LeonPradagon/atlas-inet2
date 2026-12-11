import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { Database } from "../database/database";
import { type Coordinate, RoutingService } from "../geospatial/routing.service";
import {
  connectionGeometryKey,
  type Leg,
  lineMeters,
  meters,
  TERMINAL_TOLERANCE_METERS,
  type Terminal,
} from "./connection-graph";
import { getConfirmedRouteOptions } from "../booking/booking.service";
import { analyzeCoordinates } from "./address-analysis";
import { AtlasService } from "./atlas.service";
import { buildTerminationPlan, type CoreRequirement } from "./termination-plan";

export type ConnectionPoint = {
  longitude: number;
  latitude: number;
  label?: string;
};
export type ConnectionInput = {
  start: ConnectionPoint;
  end: ConnectionPoint;
  allowExpand2km?: boolean;
  coreRequirement?: CoreRequirement;
};
export function validateConnectionInput(input: ConnectionInput) {
  for (const p of [input?.start, input?.end]) {
    if (
      !p ||
      typeof p.longitude !== "number" ||
      !Number.isFinite(p.longitude) ||
      Math.abs(p.longitude) > 180 ||
      typeof p.latitude !== "number" ||
      !Number.isFinite(p.latitude) ||
      Math.abs(p.latitude) > 90 ||
      (p.label !== undefined &&
        (typeof p.label !== "string" || p.label.length > 500))
    ) {
      throw new BadRequestException("Koordinat A dan B tidak valid.");
    }
  }
  if (
    meters(
      [input.start.longitude, input.start.latitude],
      [input.end.longitude, input.end.latitude]
    ) < 0.01
  ) {
    throw new BadRequestException("Titik A dan B harus berbeda.");
  }
  const r = input.coreRequirement;
  if (
    r !== undefined &&
    (!r ||
      !Number.isInteger(r.services) ||
      r.services < 1 ||
      !Number.isInteger(r.reserve) ||
      r.reserve < 0 ||
      r.services + r.reserve > 4096)
  ) {
    throw new BadRequestException("Kebutuhan core tidak valid.");
  }
  if (
    input.allowExpand2km !== undefined &&
    typeof input.allowExpand2km !== "boolean"
  ) {
    throw new BadRequestException("allowExpand2km harus boolean.");
  }
  return {
    allowExpand2km: input.allowExpand2km === true,
    coreRequirement: r
      ? { reserve: r.reserve, services: r.services }
      : undefined,
    end: {
      label: input.end.label?.trim() || "B",
      latitude: input.end.latitude,
      longitude: input.end.longitude,
    },
    start: {
      label: input.start.label?.trim() || "A",
      latitude: input.start.latitude,
      longitude: input.start.longitude,
    },
  };
}

@Injectable()
export class ConnectionService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(RoutingService) private readonly routing: RoutingService,
    @Inject(AtlasService) private readonly atlas: AtlasService
  ) {}

  async analyze(body: ConnectionInput) {
    const input = validateConnectionInput(body);
    const start: Coordinate = [input.start.longitude, input.start.latitude],
      end: Coordinate = [input.end.longitude, input.end.latitude];
    // Each endpoint uses the same selection and access geometry as single-point analysis.
    const [first, second] = await Promise.all([
      this.analyzePoint(
        input.start,
        input.allowExpand2km,
        input.coreRequirement
      ),
      this.analyzePoint(input.end, input.allowExpand2km, input.coreRequirement),
    ]);
    const terminal = (result: typeof first): Terminal | null => {
      const t = result.routes?.[0]?.destination;
      return t
        ? { id: t.id, name: t.name, coordinate: [t.longitude, t.latitude] }
        : null;
    };
    const source = terminal(first),
      destination = terminal(second);
    const base = {
      ...input,
      address: `${input.start.label} → ${input.end.label}`,
      inputMode: "connection",
      latitude: input.end.latitude,
      longitude: input.end.longitude,
      mode: "connection",
      searchRadiusMeters: input.allowExpand2km ? 2000 : 1000,
      selectionStrategy: "independent_single_point_terminations",
      terminalToleranceMeters: TERMINAL_TOLERANCE_METERS,
    };
    const required = input.coreRequirement
      ? input.coreRequirement.services + input.coreRequirement.reserve : 1;
    const existing = source && destination && source.id !== destination.id
      ? (await getConfirmedRouteOptions(this.db, source.id, destination.id, required)).options
          .filter(option => option.meetsRequest)
          .sort((a, b) => a.lengthMeters - b.lengthMeters)[0]
      : undefined;
    if (!source || !destination || !existing) {
      const direct = await this.routing.previewNetwork([start, end]).catch(() => null);
      if (!direct) return {
        ...base, source, destination, network: null, routes: [], terminationPlan: null,
        status: "ACCESS_ROUTING_UNAVAILABLE",
        message: "Rute jalan untuk usulan tarik kabel tidak tersedia.",
      };

      const distanceMeters = lineMeters(direct.geometry);
      const terminationPlan = buildTerminationPlan(destination?.id ?? "", direct.geometry, distanceMeters, input.coreRequirement);
      const leg: Leg = {
        kind: "new", confirmation: "survey_required", distanceMeters,
        geometry: direct.geometry, name: `${input.start.label} → ${input.end.label}`,
      };
      return {
        ...base, source, destination, network: null, terminationPlan,
        status: "PLANNING_CONNECTION",
        message: "Core Idle yang tersambung dan cukup belum ditemukan. Usulan tarik kabel memerlukan survei.",
        routes: [{
          id: "A" as const, source, destination, legs: [leg], distanceMeters,
          newCableMeters: distanceMeters, existingNetworkMeters: 0, terminationPlan,
          networkConfirmation: "survey_required", capacityConfirmation: "survey_required",
        }],
      };
    }
    const { rows: sections } = await this.db.query<Leg>(`
      SELECT 'existing' AS kind,'recorded' AS confirmation,asset.name,
        part.cable_id AS "segmentId",part.end_m-part.start_m AS "distanceMeters",
        ST_AsGeoJSON(ST_LineSubstring(asset.geometry,
          GREATEST(0, LEAST(1, part.start_m / ST_Length(asset.geometry::geography))),
          GREATEST(0, LEAST(1, part.end_m / ST_Length(asset.geometry::geography)))))::json AS geometry
      FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (cable_id text,start_m float8,end_m float8))
        WITH ORDINALITY AS part
      JOIN network_assets asset ON asset.id=part.cable_id
      ORDER BY part.ordinality
    `, [JSON.stringify(existing.allocations.filter(part => part.pathIndex === 0).map(part => ({
      cable_id: part.cableId, start_m: part.startMeters, end_m: part.endMeters,
    })))]);
    let previous = source.coordinate;
    for (const section of sections) {
      const points = section.geometry.coordinates;
      if (meters(previous, points.at(-1)!) < meters(previous, points[0])) points.reverse();
      previous = points.at(-1)!;
    }
    const paths = [{ source, destination, legs: sections, links: [], recorded: true }];
    const access = (result: typeof first) => {
      if (!("routeGeometry" in result) || !result.routeGeometry) return [];
      return [
        { geometry: result.routeGeometry },
        ...(result.routes ?? []).flatMap((route) =>
          "routeGeometry" in route && route.routeGeometry
            ? [{ geometry: route.routeGeometry }]
            : []
        ),
      ];
    };
    const sourceAccess = access(first);
    // Preserve single-point road routing, including its direction, by reversing its geometry.
    const destinationAccess = access(second).map((route) => ({
      geometry: {
        type: "LineString" as const,
        coordinates: [...route.geometry.coordinates].reverse(),
      },
    }));
    const routeCandidates: Array<{
      path: (typeof paths)[number];
      legs: Leg[];
      distanceMeters: number;
      newCableMeters: number;
      existingNetworkMeters: number;
      unverifiedGapMeters: number;
      terminationPlan: Record<string, unknown>;
      terminalLinks: Array<Record<string, unknown>>;
      roadSnapGaps: Array<Record<string, unknown>>;
      key: string;
    }> = [];
    for (const path of paths) {
      try {
        const combinations = sourceAccess.flatMap((a) =>
          destinationAccess.map((b) => [a, b] as const)
        );
        for (const accesses of combinations) {
          const newLegs: Leg[] = accesses.map((r, i) => ({
            confirmation: "survey_required",
            distanceMeters: lineMeters(r.geometry),
            geometry: r.geometry,
            kind: "new",
            name: i
              ? `${path.destination.name} → B`
              : `A → ${path.source.name}`,
          }));
          const legs = [newLegs[0], ...path.legs, newLegs[1]];
          const key = connectionGeometryKey(
            path.source,
            path.destination,
            legs
          );
          if (routeCandidates.some((candidate) => candidate.key === key)) {
            continue;
          }
          const terminationPlan = {
            ...buildTerminationPlan(
              path.destination.id,
              newLegs[0].geometry,
              newLegs[0].distanceMeters,
              input.coreRequirement
            ),
            cables: newLegs.map((l) => ({
              cores: null,
              distanceMeters: l.distanceMeters,
              geometry: l.geometry,
              type: "Distribusi",
            })),
            inputMode: "connection",
            points: [],
          };
          const gaps = [
            {
              from: start,
              name: "A → road",
              to: newLegs[0].geometry.coordinates[0],
            },
            {
              from: newLegs[0].geometry.coordinates.at(-1)!,
              name: "road → source termination",
              to: path.source.coordinate,
            },
            {
              from: path.destination.coordinate,
              name: "destination termination → road",
              to: newLegs[1].geometry.coordinates[0],
            },
            {
              from: newLegs[1].geometry.coordinates.at(-1)!,
              name: "road → B",
              to: end,
            },
          ].map((g) => ({
            basis: "road_snap_gap",
            confirmation: "survey_required",
            gapMeters: meters(g.from, g.to),
            geometry: { coordinates: [g.from, g.to], type: "LineString" },
            name: g.name,
          }));
          const newCableMeters = newLegs.reduce(
              (s, l) => s + l.distanceMeters,
              0
            ),
            existingNetworkMeters = path.legs.reduce(
              (s, l) => s + l.distanceMeters,
              0
            );
          const terminalGaps = path.legs.length
            ? [
                {
                  basis: "termination_attachment_gap",
                  confirmation: "survey_required",
                  gapMeters: meters(
                    path.source.coordinate,
                    path.legs[0].geometry.coordinates[0]
                  ),
                  geometry: {
                    coordinates: [
                      path.source.coordinate,
                      path.legs[0].geometry.coordinates[0],
                    ],
                    type: "LineString",
                  },
                  name: path.source.name,
                },
                ...path.links,
                {
                  basis: "termination_attachment_gap",
                  confirmation: "survey_required",
                  gapMeters: meters(
                    path.legs.at(-1)!.geometry.coordinates.at(-1)!,
                    path.destination.coordinate
                  ),
                  geometry: {
                    coordinates: [
                      path.legs.at(-1)!.geometry.coordinates.at(-1)!,
                      path.destination.coordinate,
                    ],
                    type: "LineString",
                  },
                  name: path.destination.name,
                },
              ]
            : [];
          const unverifiedGapMeters = [...gaps, ...terminalGaps].reduce(
            (s, g) => s + g.gapMeters,
            0
          );
          routeCandidates.push({
            distanceMeters:
              newCableMeters + existingNetworkMeters + unverifiedGapMeters,
            existingNetworkMeters,
            key,
            legs,
            newCableMeters,
            path,
            roadSnapGaps: gaps,
            terminalLinks: terminalGaps,
            terminationPlan,
            unverifiedGapMeters,
          });
        }
      } catch (error) {
        // No straight-line replacement if the road router is unavailable or cannot connect the access legs.
        if (!(error instanceof Error)) {
          throw error;
        }
      }
    }
    const preferredPath = routeCandidates[0]?.path;
    const sameTerminations = preferredPath
      ? routeCandidates
          .filter(
            (candidate) =>
              candidate.path.source.id === preferredPath.source.id &&
              candidate.path.destination.id === preferredPath.destination.id
          )
          .sort((a, b) => a.distanceMeters - b.distanceMeters)
      : [];
    const primary = sameTerminations[0];
    const chosen = primary
      ? [
          primary,
          ...sameTerminations
            .filter((candidate) => candidate.key !== primary.key)
            .slice(0, 1),
        ]
      : [];
    const routes = chosen.map((candidate, index) => ({
      capacityConfirmation: "survey_required",
      destination: candidate.path.destination,
      distanceMeters: candidate.distanceMeters,
      existingNetworkMeters: candidate.existingNetworkMeters,
      id: index ? ("B" as const) : ("A" as const),
      legs: candidate.legs,
      networkConfirmation: candidate.path.recorded
        ? "recorded"
        : "survey_required",
      newCableMeters: candidate.newCableMeters,
      roadSnapGaps: candidate.roadSnapGaps,
      source: candidate.path.source,
      terminalLinks: candidate.terminalLinks,
      terminationPlan: candidate.terminationPlan,
      unverifiedGapMeters: candidate.unverifiedGapMeters,
    }));
    const route = routes[0];
    return {
      ...base,
      message: route
        ? "Kabel akses baru, celah snapping jalan/terminasi, kapasitas, dan koneksi kandidat memerlukan survei. Relasi aset bukan bukti splice; perusahaan tidak diketahui perlu verifikasi."
        : "Jalur jaringan ditemukan tetapi routing jalan kabel akses tidak tersedia. Tidak dibuat pengganti garis lurus.",
      network: route
        ? { id: route.destination.id, name: route.destination.name }
        : null,
      routes,
      status: route
        ? route.networkConfirmation === "recorded"
          ? "RECORDED_CONNECTION"
          : "PLANNING_CONNECTION"
        : "ACCESS_ROUTING_UNAVAILABLE",
      terminationPlan: route?.terminationPlan ?? null,
    };
  }

  async analyzePoint(
    point: ConnectionPoint,
    expand: boolean,
    requirement?: CoreRequirement
  ) {
    return analyzeCoordinates(
      this.atlas,
      this.routing,
      point.longitude,
      point.latitude,
      point.label,
      "manual",
      undefined,
      undefined,
      expand,
      requirement
    );
  }
}
