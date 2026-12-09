import type { PoolClient } from "pg";
import type { TraceConnection } from "./core-trace";

type SplitterRow = {
  id: string; kind: "odc" | "odp"; number: number; ratio: number; port: number | null;
  nodeId: string; nodeName: string; longitude: number; latitude: number;
  side: "A" | "B" | "R"; measure: number | null;
  peerId: string | null; peerName: string | null; peerCore: number | null; peerSide: "A" | "B" | null;
  destination: string | null; destinationId: string | null; drop: string | null; customer: string | null; connectivity: string | null;
};

export async function traceSplitterConnections(client: PoolClient, coreId: string, upstream = false, includeEmptyOdpPorts = false): Promise<TraceConnection[]> {
  const { rows } = await client.query<SplitterRow>(`
    WITH links AS (
      SELECT ('odc:'||s.id||':'||coalesce(o.port_no,0)) AS id,'odc' AS kind,s.splitter_no AS number,s.ratio,
        o.port_no AS port,s.odc_asset_id AS node_id,c.asset_id AS cable_id,p.asset_id AS peer_id,p.core_number AS peer_core,
        odp.name AS destination,odp.id AS destination_id,NULL::text AS drop,NULL::text AS customer,NULL::text AS connectivity
      FROM network_odc_splitters s JOIN network_cores c ON c.id=s.feeder_core_id
      LEFT JOIN network_odc_splitter_outputs o ON o.splitter_id=s.id
      LEFT JOIN network_cores p ON p.id=o.distribution_core_id
      LEFT JOIN network_assets odp ON odp.id=o.odp_asset_id WHERE c.id=$1 AND NOT $2::boolean
      UNION ALL
      SELECT ('odp:'||s.id||':'||coalesce(slots.port_no,0)),'odp',s.splitter_no,s.ratio,
        slots.port_no,s.odp_asset_id,c.asset_id,d.id,CASE WHEN d.total_cores=1 THEN 1 END,
        NULL,NULL,coalesce(NULLIF(o.drop_reference,''),d.name),NULLIF(o.customer_id,''),COALESCE(o.connectivity,'Disconnected')
      FROM network_odp_splitters s JOIN network_cores c ON c.id=s.input_core_id
      LEFT JOIN LATERAL (
        SELECT generate_series(1,s.ratio) AS port_no WHERE $3::boolean
        UNION ALL SELECT saved.port_no FROM network_odp_splitter_ports saved WHERE saved.splitter_id=s.id AND NOT $3::boolean
      ) slots ON true
      LEFT JOIN network_odp_splitter_ports o ON o.splitter_id=s.id AND o.port_no=slots.port_no
      LEFT JOIN network_assets d ON d.id=o.drop_asset_id WHERE c.id=$1 AND NOT $2::boolean
      UNION ALL
      SELECT ('odc:'||s.id||':'||o.port_no),'odc',s.splitter_no,s.ratio,
        o.port_no,s.odc_asset_id,c.asset_id,p.asset_id,p.core_number,
        NULL,NULL,NULL,NULL,NULL
      FROM network_odc_splitter_outputs o JOIN network_odc_splitters s ON s.id=o.splitter_id
      JOIN network_cores c ON c.id=o.distribution_core_id JOIN network_cores p ON p.id=s.feeder_core_id
      WHERE c.id=$1 AND $2::boolean
      UNION ALL
      SELECT ('odp:'||s.id||':'||o.port_no),'odp',s.splitter_no,s.ratio,
        o.port_no,s.odp_asset_id,c.asset_id,p.asset_id,p.core_number,
        NULL,NULL,NULL,NULL,o.connectivity
      FROM network_odp_splitter_ports o JOIN network_odp_splitters s ON s.id=o.splitter_id
      JOIN network_cores p ON p.id=s.input_core_id
      JOIN network_cores c ON c.asset_id=o.drop_asset_id AND c.core_number=1
      JOIN network_assets d ON d.id=c.asset_id AND d.total_cores=1
      WHERE c.id=$1 AND $2::boolean
    )
    SELECT l.id,l.kind,l.number,l.ratio,l.port,n.id AS "nodeId",n.name AS "nodeName",
      ST_X(n.geometry) AS longitude,ST_Y(n.geometry) AS latitude,
      COALESCE(
        (SELECT CASE WHEN count(*)=1 THEN min(e.side) END FROM network_segment_endpoints e WHERE e.segment_id=c.id AND e.node_asset_id=n.id),
        CASE WHEN ends.near_a AND NOT ends.near_b THEN 'A'
             WHEN ends.near_b AND NOT ends.near_a THEN 'B' ELSE 'R' END
      ) AS side,
      (ST_LineLocatePoint(c.geometry,n.geometry)*ST_Length(c.geometry::geography))::float8 AS measure,
      p.id AS "peerId",p.name AS "peerName",l.peer_core AS "peerCore",
      COALESCE(
        (SELECT CASE WHEN count(*)=1 THEN min(e.side) END FROM network_segment_endpoints e WHERE e.segment_id=p.id AND e.node_asset_id=n.id),
        CASE WHEN ends.peer_a AND NOT ends.peer_b THEN 'A'
             WHEN ends.peer_b AND NOT ends.peer_a THEN 'B' END
      ) AS "peerSide",l.destination,l.destination_id AS "destinationId",l.drop,l.customer,l.connectivity
    FROM links l JOIN network_assets n ON n.id=l.node_id
    JOIN network_assets c ON c.id=l.cable_id AND GeometryType(c.geometry)='LINESTRING'
    LEFT JOIN network_assets p ON p.id=l.peer_id AND GeometryType(p.geometry)='LINESTRING'
    CROSS JOIN LATERAL (SELECT
      ST_DWithin(ST_StartPoint(c.geometry)::geography,n.geometry::geography,25) AS near_a,
      ST_DWithin(ST_EndPoint(c.geometry)::geography,n.geometry::geography,25) AS near_b,
      ST_DWithin(ST_StartPoint(p.geometry)::geography,n.geometry::geography,25) AS peer_a,
      ST_DWithin(ST_EndPoint(p.geometry)::geography,n.geometry::geography,25) AS peer_b
    ) ends
    ORDER BY l.kind,l.number,l.port
  `, [coreId, upstream, includeEmptyOdpPorts]);
  return rows.map(row => {
    const canContinue = row.peerId && row.peerCore && row.peerSide &&
      (row.kind === "odc" || row.connectivity === "Connected");
    return {
      id: row.id, side: row.side, routeMeasureM: row.side === "R" ? row.measure : null,
      connectionType: "splitter", nodeAssetId: row.nodeId, nodeAssetName: row.nodeName,
      longitude: row.longitude, latitude: row.latitude, verificationStatus: "confirmed", reciprocalRecorded: true,
      splitter: { kind: row.kind, number: row.number, ratio: row.ratio, port: row.port,
        destination: row.destination,destinationId:row.destinationId,drop: row.drop, customer: row.customer, connectivity: row.connectivity,
        needsReview: Boolean((row.kind === "odc" && row.port && !canContinue) ||
          (row.kind === "odp" && row.peerId && row.connectivity === "Connected" && !canContinue)) },
      ...(canContinue && { peerAssetId:row.peerId!,peerAssetName:row.peerName ?? undefined,
        peerCoreNumber:row.peerCore!,peerSide:row.peerSide! }),
    };
  });
}
