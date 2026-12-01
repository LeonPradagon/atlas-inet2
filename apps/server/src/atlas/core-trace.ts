export type TraceConnection = {
  id: string;
  connectionGroupId?: string;
  side: "A" | "B" | "R";
  routeMeasureM?: number | null;
  routePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionType: "splice" | "termination" | "device_port";
  nodeAssetId: string;
  nodeAssetName: string;
  longitude?: number;
  latitude?: number;
  portReference?: string | null;
  verificationStatus: string;
  peerAssetId?: string;
  peerAssetName?: string;
  peerCoreId?: string;
  peerCoreNumber?: number;
  peerSide?: "A" | "B" | "R";
  peerRouteMeasureM?: number | null;
  peerRoutePhysicalSide?: "toward_A" | "toward_B" | null;
  reciprocalRecorded: boolean;
};

export type TraceCoreNode = {
  assetId: string;
  assetName: string;
  totalCores: number;
  revision: number;
  lengthMeters: number;
  geometry: { type: "LineString"; coordinates: number[][] };
  config: unknown;
  coreId: string;
  coreNumber: number;
  status: "Available" | "Booked" | "Used";
  tube: number;
  tubeColor: string;
  coreInTube: number;
  tubeGroup: number;
  label: string;
  endpoints: { side: "A" | "B"; assetId: string; name: string; longitude: number; latitude: number }[];
  connections: TraceConnection[];
};

type Entry = { side: "A" | "B" | "R"; measure?: number | null; physicalSide?: "toward_A" | "toward_B" | null };
type State = { assetId: string; coreNumber: number; enteredAt?: Entry; directionUnknown?: boolean; depth: number; path: string[] };
type TraceSection = { assetId: string; coreNumber: number; startMeters: number; endMeters: number };

function canReachConnection(state: State, connection: TraceConnection) {
  const entry = state.enteredAt;
  if (!entry || entry.side !== "R" || !entry.physicalSide || !Number.isFinite(entry.measure)) return true;
  if (entry.physicalSide === "toward_A") {
    return connection.side === "A" || (connection.side === "R" && Number(connection.routeMeasureM) <= Number(entry.measure));
  }
  return connection.side === "B" || (connection.side === "R" && Number(connection.routeMeasureM) >= Number(entry.measure));
}

export async function buildCoreTrace(
  root: TraceCoreNode,
  loadCore: (assetId: string, coreNumber: number) => Promise<TraceCoreNode | null>,
  limits = { states: 100, hops: 20 },
) {
  const nodes = new Map<string, TraceCoreNode>();
  const connections = new Map<string, TraceConnection & { fromAssetId: string; fromCoreNumber: number; toAssetId?: string; toCoreNumber?: number; directionKnown: boolean; depth: number; cycle?: boolean }>();
  const sections = new Map<string, TraceSection[]>();
  const queue: State[] = [{ assetId: root.assetId, coreNumber: root.coreNumber, depth: 0, path: [`${root.assetId}:${root.coreNumber}`] }];
  const visitedStates = new Set<string>();
  const warnings = new Set<string>();
  const incompleteAssets = new Set<string>();
  let truncated = false;

  while (queue.length) {
    const state = queue.shift()!;
    const nodeKey = `${state.assetId}:${state.coreNumber}`;
    const stateKey = `${nodeKey}:${state.enteredAt?.side ?? "start"}:${state.enteredAt?.measure ?? ""}:${state.enteredAt?.physicalSide ?? ""}:${state.directionUnknown ? "uncertain" : "known"}`;
    if (visitedStates.has(stateKey)) continue;
    if (visitedStates.size >= limits.states || state.depth > limits.hops) { truncated = true; break; }
    visitedStates.add(stateKey);

    const node = nodes.get(nodeKey) ?? (state.depth === 0 ? root : await loadCore(state.assetId, state.coreNumber));
    if (!node) {
      warnings.add(`Core tujuan ${state.coreNumber} pada kabel ${state.assetId} tidak ditemukan.`);
      continue;
    }
    nodes.set(nodeKey, node);
    const length = Number.isFinite(node.lengthMeters) ? Math.max(0, node.lengthMeters) : 0;
    const measure = Number(state.enteredAt?.measure);
    let section: TraceSection | undefined;
    if (!state.directionUnknown && (!state.enteredAt || state.enteredAt.side !== "R")) {
      section = { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: 0, endMeters: length };
    } else if (!state.directionUnknown && state.enteredAt?.side === "R" && state.enteredAt.physicalSide && Number.isFinite(measure)) {
      const boundary = Math.max(0, Math.min(length, measure));
      section = state.enteredAt.physicalSide === "toward_A"
        ? { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: 0, endMeters: boundary }
        : { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: boundary, endMeters: length };
    }
    if (section) {
      const sectionKey = nodeKey;
      const knownSections = sections.get(sectionKey) ?? [];
      const overlapping = knownSections.find(entry => section.startMeters <= entry.endMeters && section.endMeters >= entry.startMeters);
      if (overlapping) {
        overlapping.startMeters = Math.min(overlapping.startMeters, section.startMeters);
        overlapping.endMeters = Math.max(overlapping.endMeters, section.endMeters);
      } else {
        knownSections.push(section);
        sections.set(sectionKey, knownSections);
      }
    }
    if (state.directionUnknown) {
      incompleteAssets.add(node.assetId);
      warnings.add(`Arah serat pada titik tengah kabel ${node.assetName} belum diketahui; penelusuran berhenti di titik ini.`);
      continue;
    }
    for (const connection of node.connections) {
      if (!canReachConnection(state, connection)) continue;
      const connectionKey = connection.connectionGroupId ?? connection.id;
      const directionKnown = !(connection.side === "R" && !connection.routePhysicalSide) &&
        !(connection.peerSide === "R" && !connection.peerRoutePhysicalSide);
      if (connection.peerAssetId && connection.peerCoreNumber && !connection.reciprocalRecorded) {
        warnings.add(`Catatan pasangan pada ${connection.nodeAssetName} belum cocok di kedua kabel.`);
      }
      if (!directionKnown) {
        incompleteAssets.add(node.assetId);
        warnings.add(`Arah serat pada sambungan di ${connection.nodeAssetName} belum diketahui.`);
      }
      const targetKey = `${connection.peerAssetId}:${connection.peerCoreNumber}`;
      const closesCycle = connection.connectionType === "splice" && Boolean(connection.peerAssetId && connection.peerCoreNumber) &&
        state.path.includes(targetKey) && !connections.has(connectionKey);
      if (closesCycle) warnings.add(`Siklus sambungan kembali ke ${connection.peerAssetName ?? connection.peerAssetId}.`);
      if (!connections.has(connectionKey)) {
        connections.set(connectionKey, { ...connection, fromAssetId: node.assetId, fromCoreNumber: node.coreNumber, depth: state.depth,
          ...(connection.peerAssetId ? { toAssetId: connection.peerAssetId } : {}),
          ...(connection.peerCoreNumber ? { toCoreNumber: connection.peerCoreNumber } : {}), directionKnown, ...(closesCycle ? { cycle: true } : {}) });
      }
      if (connection.connectionType !== "splice" || !connection.peerAssetId || !connection.peerCoreNumber) continue;
      const nextState: State = { assetId: connection.peerAssetId, coreNumber: connection.peerCoreNumber,
        enteredAt: { side: connection.peerSide ?? "A", measure: connection.peerRouteMeasureM, physicalSide: connection.peerRoutePhysicalSide },
        directionUnknown: !directionKnown, depth: state.depth + 1, path: [...state.path, targetKey] };
      if (!visitedStates.has(`${targetKey}:${nextState.enteredAt?.side}:${nextState.enteredAt?.measure ?? ""}:${nextState.enteredAt?.physicalSide ?? ""}:${nextState.directionUnknown ? "uncertain" : "known"}`)) queue.push(nextState);
    }
  }
  if (truncated) warnings.add("Peta menampilkan sebagian jalur karena batas penelusuran tercapai.");
  return { root: { assetId: root.assetId, coreId: root.coreId, coreNumber: root.coreNumber },
    nodes: [...nodes.values()], connections: [...connections.values()], sections: [...sections.values()].flat(),
    incompleteAssets: [...incompleteAssets], truncated, warnings: [...warnings] };
}
