export type TraceConnection = {
  id: string;
  connectionGroupId?: string;
  side: "A" | "B" | "R";
  routeMeasureM?: number | null;
  routePhysicalSide?: "toward_A" | "toward_B" | null;
  connectionType: "splice" | "termination" | "device_port" | "splitter";
  closureAction?: string | null;
  spliceLoss?: number;
  nodeAssetId: string;
  nodeAssetName: string;
  longitude?: number;
  latitude?: number;
  portReference?: string | null;
  portPatch?: { kind: string; port: string; outputPort?: string; circuitId?: string } | null;
  verificationStatus: string;
  peerAssetId?: string;
  peerAssetName?: string;
  peerCoreId?: string;
  peerCoreNumber?: number;
  peerSide?: "A" | "B" | "R";
  peerRouteMeasureM?: number | null;
  peerRoutePhysicalSide?: "toward_A" | "toward_B" | null;
  reciprocalRecorded: boolean;
  splitter?: { kind: "odc" | "odp"; number: number; ratio: number; port: number | null;
    destination: string | null; destinationId?: string | null; drop: string | null; customer: string | null; connectivity: string | null; needsReview: boolean };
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
  circuitId?: string;
  origin?: { olt?: string; pon?: string; otbPort?: string; ratio?: string };
  attenuation?: number;
  wholesale?: { nodeA?: string; nodeB?: string; otbA?: string; otbB?: string };
};

type Entry = { side: "A" | "B" | "R"; measure?: number | null; physicalSide?: "toward_A" | "toward_B" | null };
type TracePath = { id: string; destination: string; connectionIds: string[]; sections: TraceSection[]; warning?: string; attenuation?: number;
  attenuationSubtotal?: number; missingMeasurements?: number };
type State = { assetId: string; coreNumber: number; enteredAt?: Entry; directionUnknown?: boolean; depth: number; path: string[];
  connectionIds: string[]; pathSections: TraceSection[] };
type TraceSection = { assetId: string; coreNumber: number; startMeters: number; endMeters: number };

function canReachConnection(state: State, connection: TraceConnection, section: TraceSection | undefined, length: number) {
  const entry = state.enteredAt;
  if (section && connection.side === "R" && connection.routeMeasureM != null) {
    const meters = Number(connection.routeMeasureM);
    if (meters < section.startMeters || meters > section.endMeters) return false;
    if (connection.closureAction && (
      (state.enteredAt?.side === "A" && meters === section.endMeters && connection.routePhysicalSide === "toward_B") ||
      (state.enteredAt?.side === "B" && meters === section.startMeters && connection.routePhysicalSide === "toward_A") ||
      (state.enteredAt?.physicalSide === "toward_A" && meters === section.startMeters && connection.routePhysicalSide === "toward_A") ||
      (state.enteredAt?.physicalSide === "toward_B" && meters === section.endMeters && connection.routePhysicalSide === "toward_B")
    )) return false;
  }
  if (section && ((connection.side === "A" && section.startMeters > 0) ||
    (connection.side === "B" && section.endMeters < length))) return false;
  if (!entry || entry.side !== "R" || !entry.physicalSide || !Number.isFinite(entry.measure)) return true;
  if (connection.closureAction && connection.side === "R" && Number(connection.routeMeasureM) === Number(entry.measure) &&
    connection.routePhysicalSide && connection.routePhysicalSide !== entry.physicalSide) return false;
  if (entry.physicalSide === "toward_A") {
    return connection.side === "A" || (connection.side === "R" && Number(connection.routeMeasureM) <= Number(entry.measure));
  }
  return connection.side === "B" || (connection.side === "R" && Number(connection.routeMeasureM) >= Number(entry.measure));
}

export async function buildCoreTrace(
  root: TraceCoreNode,
  loadCore: (assetId: string, coreNumber: number) => Promise<TraceCoreNode | null>,
  limits = { states: 100, hops: 20 },
  options: { circuitId?: string; startSide?: "A" | "B"; upstream?: boolean; odpPort?: TraceConnection } = {},
) {
  const nodes = new Map<string, TraceCoreNode>();
  const connections = new Map<string, TraceConnection & { fromAssetId: string; fromCoreNumber: number; toAssetId?: string; toCoreNumber?: number; directionKnown: boolean; depth: number; cycle?: boolean }>();
  const sections = new Map<string, TraceSection[]>();
  const queue: State[] = [{ assetId: root.assetId, coreNumber: root.coreNumber, depth: 0, path: [`${root.assetId}:${root.coreNumber}`],
    enteredAt: options.startSide ? { side:options.startSide } : undefined, connectionIds:[], pathSections:[] }];
  const paths: TracePath[] = [];
  if (options.odpPort) {
    const port = options.odpPort;
    connections.set(port.id, { ...port, fromAssetId: root.assetId, fromCoreNumber: root.coreNumber, directionKnown: port.side !== "R", depth: 0 });
    if (port.splitter?.connectivity !== "Connected" || port.side === "R") {
      return { root: { assetId: root.assetId, coreId: root.coreId, coreNumber: root.coreNumber },
        nodes: [root], connections: [...connections.values()], sections: [], incompleteAssets: [], truncated: false, warnings: [],
        paths: [{ id: port.id, destination: `${port.nodeAssetName} · Port ${port.splitter?.port}`, connectionIds: [port.id], sections: [],
          warning: port.side === "R" ? "Sisi input ODP belum tercatat" : "Port ODP kosong atau belum terhubung" }] };
    }
    queue[0].enteredAt = { side: port.side };
    queue[0].connectionIds = [port.id];
  }
  const loaded = new Map<string, TraceCoreNode | null>([[`${root.assetId}:${root.coreNumber}`,root]]);
  const read = async (assetId: string, number: number) => {
    const key = `${assetId}:${number}`;
    if (!loaded.has(key)) loaded.set(key,await loadCore(assetId,number));
    return loaded.get(key);
  };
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

    const node = await read(state.assetId,state.coreNumber);
    if (!node) {
      warnings.add(`Core tujuan ${state.coreNumber} pada kabel ${state.assetId} tidak ditemukan.`);
      continue;
    }
    nodes.set(nodeKey, node);
    const length = Number.isFinite(node.lengthMeters) ? Math.max(0, node.lengthMeters) : 0;
    const measure = Number(state.enteredAt?.measure);
    const boundaries = node.connections.flatMap(connection =>
      connection.side === "R" && (connection.closureAction === "cut" || connection.closureAction === "divert" ||
        connection.closureAction === "tap-cut") && connection.routeMeasureM != null
        ? [Number(connection.routeMeasureM)] : []);
    const needsStartSide = options.upstream && !state.enteredAt && boundaries.length > 0;
    let section: TraceSection | undefined;
    if (!needsStartSide && !state.directionUnknown && (!state.enteredAt || state.enteredAt.side !== "R")) {
      section = { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: 0, endMeters: length };
      if (state.enteredAt?.side === "A") section.endMeters = Math.min(length, ...boundaries);
      if (state.enteredAt?.side === "B") section.startMeters = Math.max(0, ...boundaries);
    } else if (!state.directionUnknown && state.enteredAt?.side === "R" && state.enteredAt.physicalSide && Number.isFinite(measure)) {
      const boundary = Math.max(0, Math.min(length, measure));
      section = state.enteredAt.physicalSide === "toward_A"
        ? { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: Math.max(0,...boundaries.filter(value => value < boundary)), endMeters: boundary }
        : { assetId: node.assetId, coreNumber: node.coreNumber, startMeters: boundary, endMeters: Math.min(length,...boundaries.filter(value => value > boundary)) };
    }
    const endPath = (destination: string, edge?: TraceConnection, warning?: string, stopAt?: TraceConnection) => {
      const connectionIds = edge ? [...state.connectionIds,edge.connectionGroupId ?? edge.id] : state.connectionIds;
      const id = JSON.stringify([connectionIds,nodeKey,destination]);
      if (paths.some(path => path.id === id)) return;
      const endSection = section && clipTraceLeg(section,state.enteredAt,stopAt ?? edge,length);
      const pathSections = endSection ? [...state.pathSections,endSection] : state.pathSections;
      const pathNodes = [...new Set(state.path)].map(key => loaded.get(key));
      const spliceMeasurements = [...new Set(connectionIds)].flatMap(key => {
        const link = connections.get(key);
        return link?.connectionType === "splice" && !link.portPatch && link.closureAction !== "pass-through"
          ? [link.spliceLoss] : [];
      });
      const measurements = options.circuitId ? [...pathNodes.map(item => item?.attenuation), ...spliceMeasurements] : [];
      const measured = measurements.filter((item): item is number => item != null && Number.isFinite(item));
      const subtotal = measured.length ? Math.round(measured.reduce((sum,item) => sum + item,0) * 100) / 100 : undefined;
      const missing = measurements.length - measured.length;
      paths.push({id,destination,connectionIds,sections:pathSections,warning,
        attenuation: !warning && missing === 0 ? subtotal : undefined,
        attenuationSubtotal: subtotal, missingMeasurements: options.circuitId ? missing : undefined });
    };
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
      endPath(node.assetName,undefined,"Arah serat belum tercatat");
      continue;
    }
    if (needsStartSide) {
      endPath(node.assetName, undefined, "Core diputus. Pilih sisi awal untuk melanjutkan.");
      continue;
    }
    let found = false;
    for (const connection of node.connections) {
      if (!canReachConnection(state, connection, section, length)) continue;
      const connectionKey = connection.connectionGroupId ?? connection.id;
      if (state.connectionIds.includes(connectionKey)) continue;
      const plannedOdp = state.connectionIds.map(id => connections.get(id)?.splitter)
        .find(info => info?.kind === "odc" && info.destinationId);
      if (!options.upstream && connection.splitter?.kind === "odp" && plannedOdp?.destinationId && connection.nodeAssetId !== plannedOdp.destinationId) {
        found = true;
        endPath(connection.nodeAssetName,undefined,`Jalur ini belum cocok dengan ODP tujuan ${plannedOdp.destination}.`);
        continue;
      }
      const isTransition = connection.connectionType === "splice" || connection.connectionType === "splitter";
      if (options.circuitId && connection.connectionType === "splitter") continue;
      const circuit = connection.portPatch?.circuitId;
      if (circuit && options.circuitId && circuit.toUpperCase() !== options.circuitId.toUpperCase()) {
        found = true;
        endPath(connection.nodeAssetName,undefined,"Circuit ID pada patch berbeda",connection);
        continue;
      }
      const directionKnown = !(connection.side === "R" && !connection.routePhysicalSide && connection.splitter?.kind !== "odp") &&
        !(connection.peerSide === "R" && !connection.peerRoutePhysicalSide);
      if (connection.peerAssetId && connection.peerCoreNumber && !connection.reciprocalRecorded) {
        warnings.add(`Catatan pasangan pada ${connection.nodeAssetName} belum cocok di kedua kabel.`);
      }
      if (!directionKnown) {
        incompleteAssets.add(node.assetId);
        warnings.add(`Arah serat pada sambungan di ${connection.nodeAssetName} belum diketahui.`);
      }
      const targetKey = `${connection.peerAssetId}:${connection.peerCoreNumber}`;
      if (options.upstream && isTransition && connection.peerAssetId && connection.peerCoreNumber &&
        (!connection.reciprocalRecorded || !connection.peerSide || !await read(connection.peerAssetId, connection.peerCoreNumber))) {
        found = true;
        endPath(connection.nodeAssetName, undefined, "Sambungan berikutnya belum tercatat lengkap");
        continue;
      }
      if (isTransition && connection.peerAssetId && connection.peerCoreNumber && options.circuitId) {
        const peer = await read(connection.peerAssetId,connection.peerCoreNumber);
        if (peer?.circuitId && peer.circuitId.toUpperCase() !== options.circuitId.toUpperCase()) {
          found = true;
          endPath(connection.nodeAssetName,undefined,"Circuit ID pada core pasangan berbeda",connection);
          continue;
        }
        if (!peer?.circuitId && !circuit) {
          found = true;
          endPath(connection.nodeAssetName,undefined,"Circuit ID pada core pasangan belum tercatat",connection);
          continue;
        }
      }
      found = true;
      const closesCycle = connection.connectionType === "splice" && targetKey !== nodeKey && Boolean(connection.peerAssetId && connection.peerCoreNumber) &&
        state.path.includes(targetKey) && !connections.has(connectionKey);
      if (closesCycle) warnings.add(`Siklus sambungan kembali ke ${connection.peerAssetName ?? connection.peerAssetId}.`);
      if (!connections.has(connectionKey)) {
        connections.set(connectionKey, { ...connection, fromAssetId: node.assetId, fromCoreNumber: node.coreNumber, depth: state.depth,
          ...(connection.peerAssetId ? { toAssetId: connection.peerAssetId } : {}),
          ...(connection.peerCoreNumber ? { toCoreNumber: connection.peerCoreNumber } : {}), directionKnown, ...(closesCycle ? { cycle: true } : {}) });
      }
      if (!isTransition || !connection.peerAssetId || !connection.peerCoreNumber ||
        (!directionKnown && connection.connectionType === "splitter") || closesCycle) {
        const info = connection.splitter;
        const destination = [connection.nodeAssetName,info?.port ? `Port ${info.port}` : undefined,info?.drop,info?.customer].filter(Boolean).join(" · ");
        endPath(destination,connection,connection.closureAction === "cut" ? "Core diputus"
          : info?.needsReview ? "Posisi atau core keluaran perlu tinjauan"
          : info && info.port == null ? "Port keluar belum tercatat"
          : info?.kind === "odp" && info.connectivity !== "Connected" ? "Port ODP belum terhubung ke pelanggan"
          : info?.kind === "odp" && info.drop && !connection.peerAssetId ? "Geometri drop belum tercatat pada jalur"
          : options.upstream && connection.connectionType === "device_port" && !connection.id.startsWith("olt:")
            ? "Jalur dari port ke OLT/PON belum tercatat"
          : !directionKnown ? "Arah serat belum tercatat" : undefined);
        continue;
      }
      const leg = section && clipTraceLeg(section,state.enteredAt,connection,length);
      const nextState: State = { assetId: connection.peerAssetId, coreNumber: connection.peerCoreNumber,
        enteredAt: { side: connection.peerSide ?? "A", measure: connection.peerRouteMeasureM, physicalSide: connection.peerRoutePhysicalSide },
        directionUnknown: !directionKnown, depth: state.depth + 1, path: [...state.path, targetKey],
        connectionIds:[...state.connectionIds,connectionKey],pathSections:leg ? [...state.pathSections,leg] : state.pathSections };
      if (!visitedStates.has(`${targetKey}:${nextState.enteredAt?.side}:${nextState.enteredAt?.measure ?? ""}:${nextState.enteredAt?.physicalSide ?? ""}:${nextState.directionUnknown ? "uncertain" : "known"}`)) queue.push(nextState);
    }
    if (!found) {
      const side = state.enteredAt?.side === "A" ? "B" : state.enteredAt?.side === "B" ? "A" : undefined;
      const previous = connections.get(state.connectionIds[state.connectionIds.length - 1]);
      if (!options.upstream && previous?.splitter?.kind === "odp") {
        const { port,drop,customer } = previous.splitter;
        endPath([previous.nodeAssetName,`Port ${port}`,drop,customer].filter(Boolean).join(" · "));
      } else {
        endPath(node.endpoints?.find(endpoint => endpoint.side === side)?.name ?? node.assetName,undefined,
          options.upstream || side ? "Sambungan berikutnya belum tercatat" : undefined);
      }
    }
  }
  if (truncated) warnings.add("Peta menampilkan sebagian jalur karena batas penelusuran tercapai.");
  return { root: { assetId: root.assetId, coreId: root.coreId, coreNumber: root.coreNumber },
    nodes: [...nodes.values()], connections: [...connections.values()], sections: [...sections.values()].flat(),
    incompleteAssets: [...incompleteAssets], truncated, warnings: [...warnings], paths };
}

function clipTraceLeg(section: TraceSection, entry: Entry | undefined, edge: TraceConnection | undefined, length: number) {
  if (!edge) return section;
  const exit = edge.side === "A" ? 0 : edge.side === "B" ? length : edge.routeMeasureM;
  if (exit == null) return section;
  const start = entry?.side === "A" ? 0 : entry?.side === "B" ? length : entry?.measure ??
    (edge.routePhysicalSide === "toward_B" ? length : 0);
  return {...section,startMeters:Math.max(section.startMeters,Math.min(start,exit)),
    endMeters:Math.min(section.endMeters,Math.max(start,exit))};
}
