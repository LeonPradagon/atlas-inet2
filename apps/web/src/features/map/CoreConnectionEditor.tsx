import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import {
  coreReference,
  defaultTubeConfig,
  readableAssetName,
  readableCoreReference,
  tubeSwatch,
} from "../../lib/core-reference";
import type {
  CableInventory,
  CoreConnection,
  ImpactedBooking,
  InventoryCore,
} from "./cableInventoryTypes";

type Peer = {
  peerSegmentId: string;
  peerSegmentName: string;
  peerCoreNumber: number;
  peerSide: "A" | "B" | "R";
  peerRouteMeasureM?: number;
  peerConfig?: typeof defaultTubeConfig;
  isOccupied: boolean;
  connectionGroupId?: string;
  connectedSegmentId?: string;
  connectedCoreNumber?: number;
  connectedSide?: string;
  peerStatus: string;
  peerRevision: number;
  connectedSegmentName?: string;
  connectedConfig?: typeof defaultTubeConfig;
  affectedBookings?: ImpactedBooking[];
};
type RouteNode = {
  id: string;
  name: string;
  routeMeasureM: number;
  distanceToRoute: number;
};
type ConnectionDraft = Omit<CoreConnection, "connectionType"> & {
  draftKey?: string;
  connectionType: CoreConnection["connectionType"] | "";
};
const connectionLabel = (type: ConnectionDraft["connectionType"]) =>
  ({
    termination: "Berakhir di aset",
    device_port: "Port perangkat",
    splice: "Sambung ke core kabel lain",
    "": "Belum dicatat",
  })[type];

function ConnectionFields({
  assetId,
  value,
  onChange,
  onReplace,
  onPeerRevision,
  onPeerBookings,
  disabled,
}: {
  assetId: string;
  value: ConnectionDraft;
  onChange: (value: ConnectionDraft) => void;
  onReplace: (groupId: string, selected: boolean) => void;
  disabled: boolean;
  onPeerRevision: (assetId: string, revision: number) => void;
  onPeerBookings: (key: string, bookings: ImpactedBooking[]) => void;
}) {
  const queryKey = ["core-peers-editor", assetId, value.side, value.nodeAssetId, value.routeMeasureM];
  const query = useQuery({
    queryKey,
    queryFn: () =>
      api<Peer[]>(
        `/assets/${assetId}/cores/connection-peers?${new URLSearchParams({
          side: value.side,
          nodeAssetId: value.nodeAssetId,
          ...(value.side === "R"
            ? { routeMeasureM: String(value.routeMeasureM) }
            : {}),
        })}`
      ),
    enabled: Boolean(value.nodeAssetId && value.connectionType === "splice"),
  });
  const peers = query.data ?? [];
  const selectedPeer = peers.find(
    (peer) =>
      peer.peerSegmentId === value.peerSegmentId &&
      peer.peerCoreNumber === value.peerCoreNumber &&
      peer.peerSide === value.peerSide &&
      Number(peer.peerRouteMeasureM ?? 0) ===
        Number(value.peerRouteMeasureM ?? 0)
  );
  const locationKey = (peer: Peer) =>
    JSON.stringify([peer.peerSide, Number(peer.peerRouteMeasureM ?? 0)]);
  const referenceFor = (peer: Peer) =>
    coreReference(peer.peerCoreNumber, peer.peerConfig ?? defaultTubeConfig);
  const scope = JSON.stringify(queryKey);
  const [picker, setPicker] = useState<{ scope: string; cable: string; location?: string; tube?: number }>();
  const currentPicker = picker?.scope === scope ? picker : undefined;
  const cable = value.peerSegmentId ?? currentPicker?.cable ?? "";
  const cables = new Map(peers.map(peer => [peer.peerSegmentId, peer.peerSegmentName]));
  if (value.peerSegmentId && !cables.has(value.peerSegmentId)) {
    cables.set(value.peerSegmentId, value.peerSegmentName ?? "Kabel tersimpan");
  }
  const locations = new Map(peers.filter(peer => peer.peerSegmentId === cable)
    .map(peer => [locationKey(peer), peer]));
  const location = selectedPeer ? locationKey(selectedPeer) : currentPicker?.location ??
    (locations.size === 1 ? locations.keys().next().value : undefined);
  const candidates = peers.filter(peer => peer.peerSegmentId === cable && locationKey(peer) === location);
  const tubes = new Map(candidates.map(peer => {
    const reference = referenceFor(peer);
    return [reference.tube, reference.tubeName] as const;
  }));
  const tube = currentPicker?.tube ?? (selectedPeer ? referenceFor(selectedPeer).tube : tubes.keys().next().value);
  const choosePeer = (peer?: Peer) => {
    if (selectedPeer?.connectionGroupId) onReplace(selectedPeer.connectionGroupId, false);
    if (peer) onPeerRevision(peer.peerSegmentId, peer.peerRevision);
    const sameLocation = peer && selectedPeer && peer.peerSegmentId === selectedPeer.peerSegmentId &&
      locationKey(peer) === locationKey(selectedPeer);
    onChange({
      ...value,
      peerSegmentId: peer?.peerSegmentId,
      peerCoreNumber: peer?.peerCoreNumber,
      peerReference: peer ? referenceFor(peer).label : undefined,
      peerSegmentName: peer?.peerSegmentName,
      peerStatus: peer?.peerStatus,
      peerSide: peer?.peerSide,
      peerRouteMeasureM: peer?.peerRouteMeasureM,
      peerRoutePhysicalSide: sameLocation ? value.peerRoutePhysicalSide : null,
    });
  };
  const locationLabel = (peer: Peer) => peer.peerSide === "R"
    ? `Titik tengah · ${Number(peer.peerRouteMeasureM).toFixed(1)} m`
    : `Ujung ${peer.peerSide}`;

  const [replaceLocation, setReplaceLocation] = useState<string>();
  const replacementKey = JSON.stringify([scope, cable, location]);
  const replacing = replaceLocation === replacementKey;
  const isOccupied = (peer: Peer) => peer.isOccupied &&
    !(peer.connectionGroupId && peer.connectionGroupId === value.connectionGroupId);
  const replacement = selectedPeer && isOccupied(selectedPeer);
  useEffect(() => {
    if (selectedPeer) {
      onPeerRevision(selectedPeer.peerSegmentId, selectedPeer.peerRevision);
      onPeerBookings(
        `${selectedPeer.peerSegmentId}:${selectedPeer.peerCoreNumber}`,
        selectedPeer.affectedBookings ?? []
      );
    }
  }, [selectedPeer, onPeerRevision, onPeerBookings]);
  return (
    <>
      <label className="form-label d-block">
        Jenis sambungan
        <select
          className="form-select form-select-sm"
          disabled={disabled || !value.nodeAssetId}
          onChange={(event) => {
            if (selectedPeer?.connectionGroupId) {
              onReplace(selectedPeer.connectionGroupId, false);
            }
            onChange({
              side: value.side,
              nodeAssetId: value.nodeAssetId,
              routeMeasureM: value.routeMeasureM,
              routePhysicalSide: value.routePhysicalSide,
              draftKey: value.draftKey,
              connectionGroupId: value.connectionGroupId,
              connectionType: event.target
                .value as ConnectionDraft["connectionType"],
            });
          }}
          value={value.connectionType}
        >
          <option value="">Belum dicatat</option>
          <option value="termination">Berakhir di aset</option>
          <option value="device_port">Port perangkat</option>
          <option value="splice">Sambung ke core kabel lain</option>
        </select>
      </label>
      {value.connectionType === "device_port" && (
        <label className="form-label d-block">
          Port perangkat
          <input
            className="form-control form-control-sm"
            disabled={disabled}
            maxLength={100}
            onChange={(event) =>
              onChange({ ...value, portReference: event.target.value })
            }
            required
            value={value.portReference ?? ""}
          />
        </label>
      )}
      {value.side === "R" && value.connectionType && (
        <label className="form-label d-block">
          Sisi serat pada titik ini
          <select
            className="form-select form-select-sm"
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...value,
                routePhysicalSide: (event.target.value ||
                  null) as CoreConnection["routePhysicalSide"],
              })
            }
            value={value.routePhysicalSide ?? ""}
          >
            <option value="">Belum diketahui</option>
            <option value="toward_A">Menuju ujung A</option>
            <option value="toward_B">Menuju ujung B</option>
          </select>
        </label>
      )}
      {value.connectionType === "splice" && (
        <>
          <label className="form-label d-block">
            Kabel tujuan
            <select
              className="form-select form-select-sm"
              disabled={disabled || query.isPending || query.isError}
              onChange={event => {
                setPicker({ scope, cable: event.target.value });
                choosePeer();
              }}
              required
              value={cable}
            >
              <option value="">{query.isPending ? "Memuat kabel tujuan…" : "Pilih kabel tujuan"}</option>
              {[...cables].map(([id, name]) => <option key={id} value={id}>{readableAssetName(name)}</option>)}
            </select>
          </label>
          {locations.size > 1 && (
            <label className="form-label d-block">
              Lokasi pada kabel tujuan
              <select className="form-select form-select-sm" disabled={disabled}
                value={location ?? ""} required onChange={event => {
                  setPicker({ scope, cable, location: event.target.value });
                  choosePeer();
                }}>
                <option value="">Pilih lokasi</option>
                {[...locations].map(([key, peer]) => <option key={key} value={key}>{locationLabel(peer)}</option>)}
              </select>
            </label>
          )}
          {locations.size === 1 && (
            <p className="small text-body-secondary mb-2">{locationLabel([...locations.values()][0])}</p>
          )}
          {tubes.size > 0 && (
            <fieldset className="mb-2" disabled={disabled}>
              <legend className="form-label fs-6 mb-2">Core tujuan</legend>
              {tubes.size > 1 ? (
                <div className="d-flex flex-wrap gap-1 mb-2" role="group" aria-label="Pilih tube">
                  {[...tubes].map(([id, name]) => (
                    <button key={id} type="button" aria-pressed={tube === id}
                      className={`btn btn-sm ${tube === id ? "btn-primary" : "btn-outline-secondary"}`}
                      onClick={() => setPicker({ scope, cable, location, tube: id })}>
                      <span className="d-inline-block rounded-circle border me-1" aria-hidden="true"
                        style={{ width: 10, height: 10, backgroundColor: tubeSwatch(name.split(" (")[0]) }} />
                      {name}
                    </button>
                  ))}
                </div>
              ) : <p className="small text-body-secondary mb-2">Tube {[...tubes.values()][0]}</p>}
              <div className="d-flex flex-wrap gap-1" role="group" aria-label="Pilih nomor core">
                {candidates.filter(peer => referenceFor(peer).tube === tube).map(peer => {
                  const reference = referenceFor(peer);
                  const occupied = isOccupied(peer);
                  return (
                    <button key={peer.peerCoreNumber} type="button" aria-pressed={peer === selectedPeer}
                      disabled={occupied && (!replacing || !peer.connectionGroupId)}
                      aria-label={reference.label + (occupied ? ", sudah tersambung" : "")}
                      className={`btn btn-sm ${peer === selectedPeer ? "btn-primary" : occupied ? "btn-outline-warning" : "btn-outline-secondary"}`}
                      onClick={() => { if (peer !== selectedPeer) choosePeer(peer); }}>
                      {reference.localNumber}{occupied && <span aria-hidden="true"> *</span>}
                    </button>
                  );
                })}
              </div>
              {candidates.some(isOccupied) && (
                <p className="small text-body-secondary mb-0 mt-1">
                  {replacing
                    ? "Pilih core bertanda * yang sambungan lamanya ingin diganti."
                    : "* Core sudah tersambung di titik ini."}
                </p>
              )}
              {!replacing && candidates.some(peer => isOccupied(peer) && peer.connectionGroupId) && (
                <button className="btn btn-sm btn-outline-warning mt-2" type="button"
                  onClick={() => setReplaceLocation(replacementKey)}>
                  Ganti sambungan
                </button>
              )}
            </fieldset>
          )}
          {value.peerCoreNumber != null && (
            <p className="small mb-2" aria-live="polite">
              Dipilih: {value.peerReference ?? `Core ${value.peerCoreNumber}`}
            </p>
          )}
          {query.isError && (
            <p className="small text-danger">
              Tujuan gagal dimuat.{" "}
              <button
                className="btn btn-sm btn-outline-secondary"
                onClick={() => void query.refetch()}
                type="button"
              >
                Muat ulang
              </button>
            </p>
          )}
          {query.isSuccess && !peers.length && (
            <p className="small text-body-secondary">
              Belum ada core kabel lain pada aset ini.
            </p>
          )}
          {replacement && (
            <label className="small d-block mb-2">
              <input
                className="form-check-input me-2"
                disabled={disabled}
                key={selectedPeer.connectionGroupId}
                onChange={(event) =>
                  onReplace(
                    selectedPeer.connectionGroupId!,
                    event.target.checked
                  )
                }
                required
                type="checkbox"
              />
              Saya setuju melepas{" "}
              {selectedPeer.connectedCoreNumber
                ? `sambungan ke ${readableAssetName(selectedPeer.connectedSegmentName ?? selectedPeer.connectedSegmentId)}, ${coreReference(selectedPeer.connectedCoreNumber, selectedPeer.connectedConfig ?? defaultTubeConfig).label}`
                : "catatan sambungan atau terminasi lama"}{" "}
              pada core tujuan ini saat disimpan.
            </label>
          )}
          {value.peerSide === "R" && (
            <label className="form-label d-block">
              Sisi serat kabel tujuan
              <select
                className="form-select form-select-sm"
                disabled={disabled}
                onChange={(event) =>
                  onChange({
                    ...value,
                    peerRoutePhysicalSide: (event.target.value ||
                      null) as CoreConnection["peerRoutePhysicalSide"],
                  })
                }
                value={value.peerRoutePhysicalSide ?? ""}
              >
                <option value="">Belum diketahui</option>
                <option value="toward_A">Menuju ujung A</option>
                <option value="toward_B">Menuju ujung B</option>
              </select>
            </label>
          )}
        </>
      )}
    </>
  );
}

export function CoreConnectionEditor({
  inventory,
  core,
  admin,
  onSaved,
  onCancel,
  onSetEndpoints,
  onDirtyChange,
}: {
  inventory: CableInventory;
  core: InventoryCore;
  admin: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  onCancel: () => void;
  onSetEndpoints: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
    heading.current?.focus({ preventScroll: true });
  }, []);
  const endpoint = (side: "A" | "B") =>
    inventory.endpoints.find((entry) => entry.side === side);
  const initial = (side: "A" | "B"): ConnectionDraft =>
    core.connections.find((entry) => entry.side === side) ?? {
      side,
      nodeAssetId: endpoint(side)?.nodeAssetId ?? "",
      connectionType: "",
    };
  const [ends, setEnds] = useState({ A: initial("A"), B: initial("B") });
  const [middle, setMiddle] = useState<ConnectionDraft[]>(
    core.connections.filter((entry) => entry.side === "R")
  );
  const [status, setStatus] = useState(core.inventoryStatus);
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [replacementGroups, setReplacementGroups] = useState<string[]>([]);
  const [peerBookings, setPeerBookings] = useState<
    Record<string, ImpactedBooking[]>
  >({});
  const recordPeerBookings = useCallback(
    (key: string, bookings: ImpactedBooking[]) =>
      setPeerBookings((current) =>
        JSON.stringify(current[key]) === JSON.stringify(bookings)
          ? current
          : { ...current, [key]: bookings }
      ),
    []
  );
  const impactedBookings = [
    ...new Map(
      [
        ...core.allocations,
        ...core.legacyBookings,
        ...core.connections.flatMap((entry) => entry.peerBookings ?? []),
        ...[ends.A, ends.B, ...middle].flatMap(
          (entry) =>
            peerBookings[`${entry.peerSegmentId}:${entry.peerCoreNumber}`] ?? []
        ),
      ].map((booking) => [booking.bookingId, booking])
    ).values(),
  ];
  const activeConnection =
    core.status !== "Available" ||
    impactedBookings.length > 0 ||
    [ends.A, ends.B, ...middle].some(
      (entry) => entry.peerStatus === "Booked" || entry.peerStatus === "Used"
    );
  const [peerRevisions, setPeerRevisions] = useState<Record<string, number>>(
    {}
  );
  const recordPeerRevision = useCallback(
    (assetId: string, revision: number) =>
      setPeerRevisions((current) =>
        current[assetId] === undefined
          ? { ...current, [assetId]: revision }
          : current
      ),
    []
  );
  const nodes = useQuery({
    queryKey: ["core-route-nodes", inventory.id],
    queryFn: () =>
      api<RouteNode[]>(`/assets/${inventory.id}/cores/route-nodes`),
  });
  const readOnly = !admin && core.status !== "Available";
  const replaceGroup = (id: string, selected: boolean) => {
    setReplacementGroups((current) =>
      selected
        ? [...new Set([...current, id])]
        : current.filter((entry) => entry !== id)
    );
    setReviewed(false);
  };
  const serialize = (entry: ConnectionDraft) =>
    entry.connectionType
      ? {
          connectionType: entry.connectionType,
          portReference: entry.portReference,
          peerSegmentId: entry.peerSegmentId,
          peerCoreNumber: entry.peerCoreNumber,
          peerSide: entry.peerSide,
          peerRouteMeasureM:
            entry.peerSide === "R"
              ? Number(entry.peerRouteMeasureM)
              : undefined,
          peerRoutePhysicalSide: entry.peerRoutePhysicalSide,
        }
      : null;
  const changedEnds = (["A", "B"] as const).filter(
    (side) =>
      endpoint(side) &&
      JSON.stringify(serialize(ends[side])) !==
        JSON.stringify(serialize(initial(side)))
  );
  const serializeMiddle = (entries: ConnectionDraft[]) =>
    entries.map((entry) => ({
      nodeAssetId: entry.nodeAssetId,
      routeMeasureM: Number(entry.routeMeasureM),
      routePhysicalSide: entry.routePhysicalSide ?? null,
      connection: serialize(entry),
    }));
  const middleChanged =
    JSON.stringify(serializeMiddle(middle)) !==
    JSON.stringify(
      serializeMiddle(core.connections.filter((entry) => entry.side === "R"))
    );
  const replacedRecords = core.connections.filter(entry => {
    if (entry.side !== "R") {
      return changedEnds.includes(entry.side) &&
        JSON.stringify(serialize(entry)) !== JSON.stringify(serialize(ends[entry.side]));
    }
    const draft = middle.find(item => item.id === entry.id);
    return !draft || JSON.stringify(serializeMiddle([entry])) !== JSON.stringify(serializeMiddle([draft]));
  });
  const changed =
    changedEnds.length > 0 || middleChanged || status !== core.inventoryStatus;
  const missingTarget = [...changedEnds.map(side => ends[side]), ...(middleChanged ? middle : [])]
    .some(entry => entry.connectionType === "splice" && (!entry.peerSegmentId || !entry.peerCoreNumber));
  const hasUnsavedChanges =
    changed ||
    note.trim().length > 0 ||
    reviewed ||
    replacementGroups.length > 0;
  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);
  const save = useMutation({
    meta: {
      successNotice: "Sambungan core berhasil disimpan.",
      errorNotice: "Sambungan gagal disimpan.",
    },
    mutationFn: () =>
      api(`/assets/${inventory.id}/cores/connections`, {
        method: "POST",
        data: {
          expectedRevision: inventory.revision,
          source: "Data operasional",
          note,
          replaceGroupIds: replacementGroups,
          peerRevisions,
          coreStatuses: [
            {
              coreNumber: core.coreNumber,
              status,
              ...(changedEnds.length
                ? {
                    endConnections: Object.fromEntries(
                      changedEnds.map((side) => [side, serialize(ends[side])])
                    ),
                  }
                : {}),
              ...(middleChanged
                ? { midspanConnections: serializeMiddle(middle) }
                : {}),
            },
          ],
        },
      }),
    onSuccess: onSaved,
  });
  const updateEnd = (side: "A" | "B", value: ConnectionDraft) => {
    setEnds((current) => ({ ...current, [side]: value }));
    setReviewed(false);
  };
  return (
    <form
      className="cable-core-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewed && changed && !readOnly && !missingTarget) {
          save.mutate();
        }
      }}
    >
      <h4 className="h6" ref={heading} tabIndex={-1}>
        Kelola {coreReference(core.coreNumber, inventory.config).label}
      </h4>
      <p className="small mb-1">
        <strong>{readableAssetName(inventory.name)}</strong>
      </p>
      <p className="small text-body-secondary">
        Edit sambungan pada ujung A/B di bawah. Untuk sambungan di tengah kabel,
        pilih Tambah titik sambungan. Perubahan diterapkan setelah disimpan.
      </p>
      {readOnly && (
        <p className="small text-body-secondary">
          Core ini memiliki alokasi aktif. Perubahan sambungan memerlukan admin
          dan alasan.
        </p>
      )}
      {impactedBookings.length > 0 && (
        <ul aria-label="Booking terdampak" className="small">
          {impactedBookings.map((booking) => (
            <li key={booking.bookingId}>
              {booking.customer} (ID booking: {booking.bookingId}) — status{" "}
              {booking.status}
            </li>
          ))}
        </ul>
      )}
      <fieldset disabled={readOnly || save.isPending}>
        <label className="form-label">
          Status pemakaian
          <select
            className="form-select form-select-sm"
            disabled={
              core.allocations.length > 0 ||
              core.legacyBookings.length > 0 ||
              core.inventoryStatus === "Booked"
            }
            onChange={(event) => {
              setStatus(event.target.value as typeof status);
              setReviewed(false);
            }}
            value={status}
          >
            <option value="Available">Tersedia</option>
            <option value="Used">Terpakai</option>
            {status === "Booked" && <option value="Booked">Dibooking</option>}
          </select>
        </label>
        <div className="cable-inventory-columns">
          {(["A", "B"] as const).map((side) => (
            <section key={side}>
              <h5 className="h6">Ujung {side}</h5>
              <p className="small">
                {endpoint(side)
                  ? readableAssetName(endpoint(side)!.name)
                  : "Aset ujung belum ditentukan."}
              </p>
              {!endpoint(side) && (
                <button
                  className="btn btn-sm btn-outline-primary"
                  onClick={onSetEndpoints}
                  type="button"
                >
                  Atur ujung kabel
                </button>
              )}
              <ConnectionFields
                assetId={inventory.id}
                disabled={readOnly}
                onChange={(value) => updateEnd(side, value)}
                onPeerBookings={recordPeerBookings}
                onPeerRevision={recordPeerRevision}
                onReplace={replaceGroup}
                value={ends[side]}
              />
            </section>
          ))}
        </div>
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 my-3">
          <h5 className="h6 mb-0">Sambungan sepanjang jalur</h5>
          <button
            className="btn btn-sm btn-outline-primary"
            disabled={!nodes.data?.length}
            onClick={() => {
              setMiddle((current) => [
                ...current,
                {
                  side: "R",
                  nodeAssetId: "",
                  connectionType: "termination",
                  draftKey: crypto.randomUUID(),
                },
              ]);
              setReviewed(false);
            }}
            type="button"
          >
            Tambah titik sambungan di tengah kabel
          </button>
        </div>
        {nodes.isPending && (
          <p className="small" role="status">
            Memuat aset pada jalur…
          </p>
        )}
        {nodes.isError && (
          <button
            className="btn btn-sm btn-outline-secondary"
            onClick={() => void nodes.refetch()}
            type="button"
          >
            Muat ulang aset jalur
          </button>
        )}
        {!nodes.isPending && !nodes.isError && !nodes.data?.length && (
          <p className="small text-body-secondary">
            Belum ada aset akses yang tercatat di tengah jalur. Tambahkan aset
            jaringan sesuai hasil lapangan.
          </p>
        )}
        {middle.map((entry, index) => (
          <section
            className="cable-midspan-editor"
            key={
              entry.draftKey ??
              entry.id ??
              `${entry.nodeAssetId}:${entry.routeMeasureM}`
            }
          >
            <h6>
              {entry.id ? "Edit titik sambungan" : "Titik sambungan"}{" "}
              {index + 1}
            </h6>
            <label className="form-label d-block">
              Aset tempat penyambungan
              <select
                className="form-select form-select-sm"
                onChange={(event) => {
                  const node = nodes.data?.find(
                    (item) => item.id === event.target.value
                  );
                  setMiddle((current) =>
                    current.map((item, i) =>
                      i === index
                        ? {
                            side: "R",
                            draftKey:
                              item.draftKey ??
                              item.id ??
                              `${item.nodeAssetId}:${item.routeMeasureM}`,
                            nodeAssetId: node?.id ?? "",
                            routeMeasureM: Number(node?.routeMeasureM),
                            connectionType: "termination",
                          }
                        : item
                    )
                  );
                  setReviewed(false);
                }}
                required
                value={entry.nodeAssetId}
              >
                <option value="">Pilih aset pada jalur</option>
                {entry.nodeAssetId &&
                  !nodes.data?.some(
                    (node) => node.id === entry.nodeAssetId
                  ) && (
                    <option value={entry.nodeAssetId}>
                      {readableAssetName(
                        entry.nodeAssetName ?? entry.nodeAssetId
                      )}{" "}
                      (titik tersimpan)
                    </option>
                  )}
                {nodes.data?.map((node) => (
                  <option key={node.id} value={node.id}>
                    {readableAssetName(node.name)} (
                    {Number(node.routeMeasureM).toFixed(1)} m dari ujung A)
                  </option>
                ))}
              </select>
            </label>
            <ConnectionFields
              assetId={inventory.id}
              disabled={readOnly}
              onChange={(value) => {
                setMiddle((current) =>
                  current.map((item, i) => (i === index ? value : item))
                );
                setReviewed(false);
              }}
              onPeerBookings={recordPeerBookings}
              onPeerRevision={recordPeerRevision}
              onReplace={replaceGroup}
              value={entry}
            />
            <button
              className="btn btn-sm btn-outline-danger"
              onClick={() => {
                setMiddle((current) => current.filter((_, i) => i !== index));
                setReviewed(false);
              }}
              type="button"
            >
              {entry.id ? "Tandai titik untuk dihapus" : "Batalkan titik baru"}
            </button>
          </section>
        ))}
        <label className="form-label d-block mt-3">
          Alasan / catatan perubahan{" "}
          {activeConnection ? "(wajib)" : "(opsional)"}
          <textarea
            className="form-control"
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
            required={activeConnection}
            value={note}
          />
        </label>
        {activeConnection && (
          <p className="small text-body-secondary">
            Core atau kabel tujuan sedang digunakan. Jelaskan alasan perubahan
            sebelum menyimpan.
          </p>
        )}
        <details className="small my-2" open={changed}>
          <summary>Tinjau sambungan lama dan baru</summary>
          <div className="cable-inventory-columns mt-2">
            <div>
              <strong>Tersimpan</strong>
              {core.connections.map((entry) => (
                <p
                  key={
                    entry.id ??
                    `${entry.side}:${entry.nodeAssetId}:${entry.routeMeasureM}`
                  }
                >
                  {entry.side === "R"
                    ? `Titik jalur (${Number(entry.routeMeasureM).toFixed(1)} m)`
                    : `Ujung ${entry.side}`}
                  : {readableAssetName(entry.nodeAssetName)}. Jenis sambungan:{" "}
                  {connectionLabel(entry.connectionType)}
                  {entry.peerReference
                    ? `. Terhubung ke ${readableAssetName(entry.peerSegmentName)}, ${readableCoreReference(entry.peerReference)}`
                    : ""}
                </p>
              ))}
              {!core.connections.length && <p>Belum tercatat</p>}
            </div>
            <div>
              <strong>Perubahan</strong>
              {[ends.A, ends.B, ...middle].map((entry) => (
                <p
                  key={
                    entry.draftKey ??
                    entry.id ??
                    `${entry.side}:${entry.nodeAssetId}:${entry.routeMeasureM}`
                  }
                >
                  {entry.side === "R"
                    ? `Titik jalur ${Number.isFinite(entry.routeMeasureM) ? Number(entry.routeMeasureM).toFixed(1) + " m" : "belum dipilih"}`
                    : `Ujung ${entry.side}`}
                  :{" "}
                  {readableAssetName(
                    entry.nodeAssetName ??
                      (entry.side === "R"
                        ? "Titik belum dipilih"
                        : endpoint(entry.side)?.name)
                  )}
                  . Jenis: {connectionLabel(entry.connectionType)}
                  {entry.peerReference &&
                    `. Tujuan: ${readableAssetName(entry.peerSegmentName)}, ${readableCoreReference(entry.peerReference)}`}
                </p>
              ))}
            </div>
          </div>
        </details>
        <label className="small d-block my-2">
          <input
            checked={reviewed}
            className="form-check-input me-2"
            onChange={(event) => setReviewed(event.target.checked)}
            required
            type="checkbox"
          />
          {replacedRecords.length
            ? "Saya setuju mengganti atau melepas catatan lama yang tercantum di bawah saat menyimpan."
            : "Saya sudah memeriksa perubahan sambungan dan kabel tujuan pada ringkasan di atas."}
        </label>
        {replacedRecords.length > 0 && (
          <ul className="small text-body-secondary mb-2">
            {replacedRecords.map(entry => (
              <li key={entry.id}>
                {entry.side === "R" ? "Titik tengah" : `Ujung ${entry.side}`} · {readableAssetName(entry.nodeAssetName)} · {connectionLabel(entry.connectionType)}
                {entry.peerSegmentName && ` (${readableAssetName(entry.peerSegmentName)}, ${readableCoreReference(entry.peerReference)})`}
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      {save.isError && (
        <p className="small text-danger" role="alert">
          {save.error.message} Tutup editor dan muat ulang untuk mendapatkan
          data terbaru.
        </p>
      )}
      <p className="small text-body-secondary" role="status">
        {readOnly
          ? "Hanya admin dapat mengubah core ini."
          : changed
            ? reviewed
              ? activeConnection && !note.trim()
                ? "Isi alasan perubahan sebelum menyimpan."
                : "Perubahan siap disimpan."
              : "Periksa ringkasan, lalu centang konfirmasi untuk mengaktifkan Simpan."
            : "Belum ada perubahan untuk disimpan."}
      </p>
      <div className="d-flex flex-wrap gap-2">
        <button
          className="btn btn-outline-primary"
          disabled={!changed || !reviewed || readOnly || save.isPending || missingTarget}
          type="submit"
        >
          {save.isPending ? "Menyimpan…" : "Simpan sambungan"}
        </button>
        <button
          className="btn btn-outline-secondary"
          disabled={save.isPending}
          onClick={onCancel}
          type="button"
        >
          {hasUnsavedChanges ? "Batalkan perubahan" : "Kembali ke peta"}
        </button>
      </div>
    </form>
  );
}
