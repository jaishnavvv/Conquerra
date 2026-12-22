import { cellArea, cellToBoundary, isValidCell } from 'h3-js';

import { getActivityDatabase, getOrCreateLocalPlayerId, withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { notifyTerritoryCellsChanged } from './territoryEvents';
import { ROUTE_COVERAGE_LIMITS, TERRITORY_H3_RESOLUTION } from './territoryConfig';
import { coordinateToTerritoryCell } from './h3Cells';
import { captureClosedLoopCells, reliableRouteLink, traceRouteCrossings, uniqueActivityCellVisits, type RouteCellVisit, type RouteSample } from './routeCoverage';
import { claimDisposition } from './claimRules';
import { territoryOwnershipColor } from './territoryColors';
export { coordinateToTerritoryCell } from './h3Cells';

export type TerritoryOwnership = 'unclaimed' | 'player_owned' | 'other_player_owned';
export type CalculatedTerritoryCell = { cellId: string; firstTraversedAt: number; evidence: 'observed'|'estimated'; firstObservedAt: number|null; sequence: number; component: number };
export type TerritoryCellView = {
  cellId: string;
  ownership: TerritoryOwnership;
  boundary: [number, number][];
  ownerId?: string;
  ownerName?: string;
  ownerColor?: string;
  territoryName?: string;
};
export type TerritoryClaimSummary = {
  uniqueCells: number;
  newlyClaimed: number;
  alreadyOwned: number;
  contested: number;
  newlyClaimedCellIds: string[];
};
export type TerritoryStats = { ownedCells: number; unclaimedDiscovered: number; ownedAreaM2: number; successfulClaims: number; successfulTransfers:number };
export type TerritoryCellDetails = {
  cellId: string;
  ownership: TerritoryOwnership;
  localStatus: 'unclaimed' | 'you' | 'another_player';
  areaM2: number;
  discoveredAt: number;
  lastUpdatedAt: number;
  successfulClaims: number;
  latestClaimAt: number | null;
  latestActivityType: 'walk' | 'run' | null;
  currentOwnerId:string|null;
  latestTransferAt:number|null;
  previousOwnerId:string|null;
  territoryName:string|null;
  ownerColor:string|null;
  ownerClaimPaceMinPerKm:number|null;
  ownerActivityType:'walk'|'run'|null;
};

type RecordedCoordinate = { latitude: number; longitude: number; timestamp: number };
type RoutePointRow = RecordedCoordinate & { accuracy: number; segment: number; route_visible: number };
type ActivityRow = { status: string; type: 'walk' | 'run'; distance_m: number; elapsed_ms: number; started_at: number; ended_at: number | null };
type TerritoryCellRow = { cell_id: string; ownership: TerritoryOwnership; owner_id: string | null };
type SegmentDraft = {
  trackingSegment: number;
  segmentId: string;
  points: RoutePointRow[];
  cells: RouteCellVisit[];
  routeCells: RouteCellVisit[];
  distanceM: number;
  durationMs: number;
  coverageReliable: boolean;
};

function isValidCoordinate({ latitude, longitude }: Pick<RecordedCoordinate, 'latitude' | 'longitude'>) {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

export function uniqueCellsForCoordinates(coordinates: RecordedCoordinate[]): CalculatedTerritoryCell[] {
  const firstTimes = new Map<string, number>();
  for (const coordinate of coordinates) {
    const cellId = coordinateToTerritoryCell(coordinate.latitude, coordinate.longitude);
    if (cellId && Number.isFinite(coordinate.timestamp) && !firstTimes.has(cellId)) firstTimes.set(cellId, coordinate.timestamp);
  }
  return [...firstTimes].map(([cellId, firstTraversedAt], sequence) => ({ cellId, firstTraversedAt, evidence:'observed' as const, firstObservedAt:firstTraversedAt, sequence, component:0 }));
}

function buildSegmentDrafts(activityId: string, routeRows: RoutePointRow[]): SegmentDraft[] {
  const groups = new Map<number, RoutePointRow[]>();
  for (const point of routeRows) {
    if (!Number.isInteger(point.segment)) continue;
    const group = groups.get(point.segment) ?? [];
    group.push(point);
    groups.set(point.segment, group);
  }

  return [...groups.entries()].sort(([a], [b]) => a - b).flatMap(([trackingSegment, points]) => {
    const visiblePoints = points.filter((point) => point.route_visible === 1 && isValidCoordinate(point) && Number.isFinite(point.timestamp) && Number.isFinite(point.accuracy) && point.accuracy <= 35);
    const samples: RouteSample[] = points.map((point) => ({ latitude:point.latitude,longitude:point.longitude,timestamp:point.timestamp,accuracy:point.accuracy,trackingSegment:point.segment,routeVisible:point.route_visible===1 }));
    const routeCells=traceRouteCrossings(samples);
    const cells = uniqueActivityCellVisits([...routeCells,...captureClosedLoopCells(samples)]);
    if (!visiblePoints.length || !cells.length) return [];

    let distanceM = 0, durationMs = 0, validLinks = 0, rejectedLink = false;
    let previous:RoutePointRow|null=null;
    for(const current of points){
      const currentValid=isValidCoordinate(current)&&Number.isFinite(current.timestamp)&&Number.isFinite(current.accuracy)&&current.accuracy<=ROUTE_COVERAGE_LIMITS.maxCaptureAccuracyM&&current.route_visible===1;
      if(!currentValid){previous=null;if(current.route_visible===1)rejectedLink=true;continue;}
      if(previous){
        const link=reliableRouteLink({latitude:previous.latitude,longitude:previous.longitude,timestamp:previous.timestamp,accuracy:previous.accuracy,trackingSegment,routeVisible:true},{latitude:current.latitude,longitude:current.longitude,timestamp:current.timestamp,accuracy:current.accuracy,trackingSegment,routeVisible:true});
        if(link.eligible){distanceM+=link.distanceM;durationMs+=link.elapsedMs;validLinks++;}else rejectedLink=true;
      }
      previous=current;
    }
    return [{
      trackingSegment,
      segmentId: `${activityId}-route-${trackingSegment}`,
      points: visiblePoints,
      cells,
      routeCells,
      distanceM,
      durationMs,
      coverageReliable:validLinks>0 && !rejectedLink,
    }];
  });
}

/** Analyze a finished, locally GPS-filtered activity and claim only cells still unclaimed. */
export async function calculateActivityTerritory(activityId: string): Promise<TerritoryClaimSummary> {
  const database = await getActivityDatabase();
  const activity = await database.getFirstAsync<ActivityRow>('SELECT status,type,distance_m,elapsed_ms,started_at,ended_at FROM activities WHERE id=?', activityId);
  if (!activity || activity.status !== 'finished') throw new Error('Only a finished activity can be analyzed for territory cells.');

  const routeRows = await database.getAllAsync<RoutePointRow>(
    'SELECT latitude,longitude,timestamp,accuracy,segment,route_visible FROM activity_points WHERE activity_id=? ORDER BY timestamp,id', activityId
  );
  const drafts = buildSegmentDrafts(activityId, routeRows);
  const allCells = new Map<string, { cell: RouteCellVisit; segmentId: string }>();
  for (const draft of drafts) {
    for (const visit of uniqueActivityCellVisits(draft.cells)) if (!allCells.has(visit.cellId)) allCells.set(visit.cellId, { cell:visit, segmentId: draft.segmentId });
  }
  const localPlayerId = await getOrCreateLocalPlayerId();
  const summary: TerritoryClaimSummary = { uniqueCells: allCells.size, newlyClaimed: 0, alreadyOwned: 0, contested: 0, newlyClaimedCellIds: [] };
  const now = Date.now();

  await withActivityDatabaseWrite(async (writeDatabase) => {
    await writeDatabase.withTransactionAsync(async () => {
      for (const draft of drafts) {
        const start = draft.points[0].timestamp;
        const end = draft.points[draft.points.length - 1].timestamp;
        const pace = draft.distanceM >= 20 ? draft.durationMs / 1000 / (draft.distanceM / 1000) : null;
        const geometry = JSON.stringify(draft.points.map(({ latitude, longitude, timestamp, accuracy }) => [latitude, longitude, timestamp, accuracy]));
        await writeDatabase.runAsync(
          `INSERT INTO route_segments (segment_id,activity_id,tracking_segment,player_id,activity_type,started_at,ended_at,duration_ms,distance_m,average_pace,route_points_json,validation_status,recorded_at,geometry_version,coverage_reliable)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,'gps_filtered_local',?,1,?)
           ON CONFLICT(activity_id,tracking_segment) DO UPDATE SET started_at=excluded.started_at,ended_at=excluded.ended_at,duration_ms=excluded.duration_ms,distance_m=excluded.distance_m,average_pace=excluded.average_pace,route_points_json=excluded.route_points_json,geometry_version=1,coverage_reliable=excluded.coverage_reliable`,
          draft.segmentId, activityId, draft.trackingSegment, localPlayerId, activity.type, start, end,
          draft.durationMs, draft.distanceM, pace, geometry, now, draft.coverageReliable?1:0
        );

        const coverage = uniqueActivityCellVisits(draft.cells);
        for (const cell of coverage) {
          await writeDatabase.runAsync(
            `INSERT INTO territory_cells (cell_id,resolution,ownership,owner_id,first_seen_at,updated_at,area_m2)
             VALUES (?,?,'unclaimed',NULL,?,?,?) ON CONFLICT(cell_id) DO NOTHING`,
            cell.cellId, TERRITORY_H3_RESOLUTION, cell.timestamp, now, cellArea(cell.cellId, 'm2')
          );
        }
        const routeCoverage=uniqueActivityCellVisits(draft.routeCells);
        for (let index=0;index<routeCoverage.length;index+=1) {
          const cell=routeCoverage[index];
          await writeDatabase.runAsync(`INSERT INTO route_segment_cells(segment_id,cell_id,sequence) VALUES(?,?,?) ON CONFLICT(segment_id,cell_id) DO NOTHING`,draft.segmentId,cell.cellId,index);
        }
        for (let index = 0; index < coverage.length; index += 1) {
          const cell = coverage[index];
          await writeDatabase.runAsync(`INSERT INTO route_segment_claim_cells(segment_id,cell_id,sequence) VALUES(?,?,?) ON CONFLICT(segment_id,cell_id) DO NOTHING`,draft.segmentId,cell.cellId,index);
          await writeDatabase.runAsync(`INSERT INTO route_segment_coverage(segment_id,cell_id,sequence,evidence,traversed_at,first_observed_at,tracking_component,coverage_kind) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(segment_id,cell_id) DO UPDATE SET evidence=CASE WHEN excluded.evidence='observed' THEN 'observed' ELSE route_segment_coverage.evidence END, first_observed_at=COALESCE(route_segment_coverage.first_observed_at,excluded.first_observed_at),coverage_kind=CASE WHEN excluded.coverage_kind='route' THEN 'route' ELSE route_segment_coverage.coverage_kind END`,draft.segmentId,cell.cellId,index,cell.evidence,cell.timestamp,cell.observedAt,cell.component,cell.coverageKind);
        }
      }

      for (const [cellId, { segmentId, cell }] of allCells) {
        await writeDatabase.runAsync(`INSERT INTO activity_territory_cells(activity_id,cell_id,traversed_at,evidence,traversal_order,source_segment,first_observed_at,coverage_kind) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(activity_id,cell_id) DO UPDATE SET evidence=CASE WHEN excluded.evidence='observed' THEN 'observed' ELSE activity_territory_cells.evidence END, first_observed_at=COALESCE(activity_territory_cells.first_observed_at,excluded.first_observed_at),coverage_kind=CASE WHEN excluded.coverage_kind='route' THEN 'route' ELSE activity_territory_cells.coverage_kind END`,activityId,cellId,cell.timestamp,cell.evidence,cell.sequence,cell.trackingSegment,cell.observedAt,cell.coverageKind);
        const update = await writeDatabase.runAsync(
          `UPDATE territory_cells SET ownership='player_owned',owner_id=?,updated_at=? WHERE cell_id=? AND ownership='unclaimed'`,
          localPlayerId, now, cellId
        );
        if (update.changes > 0) {
          await writeDatabase.runAsync(
            `INSERT INTO territory_claims (cell_id,player_id,activity_id,segment_id,claimed_at,evidence,display_color,coverage_kind) VALUES (?,?,?,?,?,?,(SELECT route_color FROM activities WHERE id=?),?) ON CONFLICT(activity_id,cell_id,player_id) DO NOTHING`,
            cellId, localPlayerId, activityId, segmentId, now, cell.evidence,activityId,cell.coverageKind
          );
          summary.newlyClaimed += 1;
          summary.newlyClaimedCellIds.push(cellId);
          continue;
        }

        const existing = await writeDatabase.getFirstAsync<TerritoryCellRow>('SELECT cell_id,ownership,owner_id FROM territory_cells WHERE cell_id=?', cellId);
        const disposition=claimDisposition(existing?.ownership,existing?.owner_id,localPlayerId);
        if(disposition==='already_owned') summary.alreadyOwned += 1;
        else summary.contested += 1;
      }
    });
  });

  if (summary.newlyClaimed > 0) notifyTerritoryCellsChanged();
  return summary;
}

export async function getTerritoryCellsForMap(): Promise<TerritoryCellView[]> {
  const database = await getActivityDatabase();
  const localPlayerId=await getOrCreateLocalPlayerId();
  const rows = await database.getAllAsync<TerritoryCellRow & {territory_name:string|null}>(`SELECT cells.cell_id,cells.ownership,cells.owner_id,
    COALESCE((SELECT names.name FROM territory_claims claims JOIN activity_territory_names names ON names.activity_id=claims.activity_id WHERE claims.cell_id=cells.cell_id OR claims.cell_id IN (SELECT parent_cell_id FROM territory_cell_lineage WHERE child_cell_id=cells.cell_id) ORDER BY claims.claimed_at DESC LIMIT 1),cells.territory_name) AS territory_name
    FROM territory_cells cells WHERE cells.resolution=? ORDER BY cells.cell_id`, TERRITORY_H3_RESOLUTION);
  const result: TerritoryCellView[] = [];
  for (const row of rows) {
    if (!isValidCell(row.cell_id)) continue;
    try {
      const ownership=row.ownership==='player_owned'&&row.owner_id!==localPlayerId?'other_player_owned':row.ownership;
      result.push({ cellId: row.cell_id, ownership, boundary: cellToBoundary(row.cell_id) as [number, number][], ownerColor:territoryOwnershipColor(ownership)??undefined, territoryName:row.territory_name??undefined });
    } catch {
      // Skip corrupt or incompatible saved indices without interrupting map startup.
    }
  }
  return result;
}

export async function getTerritoryStats(): Promise<TerritoryStats> {
  const database = await getActivityDatabase();
  const localPlayerId = await getOrCreateLocalPlayerId();
  const owned = await database.getAllAsync<{ cell_id: string; area_m2: number | null }>(
    "SELECT cell_id,area_m2 FROM territory_cells WHERE resolution=? AND ownership='player_owned' AND owner_id=?", TERRITORY_H3_RESOLUTION, localPlayerId
  );
  const discovered = await database.getFirstAsync<{ total: number }>(
    "SELECT COUNT(*) AS total FROM territory_cells WHERE resolution=? AND ownership='unclaimed'", TERRITORY_H3_RESOLUTION
  );
  const claims = await database.getFirstAsync<{ total: number }>(
    'SELECT COUNT(*) AS total FROM territory_claims WHERE player_id=?', localPlayerId
  );
  const transfers=await database.getFirstAsync<{total:number}>(`SELECT COUNT(*) AS total FROM territory_ownership_transfers WHERE new_owner_id=?`,localPlayerId);
  const ownedAreaM2 = owned.reduce((total, row) => {
    try { return total + (isValidCell(row.cell_id) ? (row.area_m2 ?? cellArea(row.cell_id, 'm2')) : 0); }
    catch { return total; }
  }, 0);
  return {
    ownedCells: owned.length,
    unclaimedDiscovered: discovered?.total ?? 0,
    ownedAreaM2,
    successfulClaims: claims?.total ?? 0,
    successfulTransfers: transfers?.total ?? 0,
  };
}

export async function getTerritoryCellDetails(cellId: string): Promise<TerritoryCellDetails | null> {
  if (!isValidCell(cellId)) return null;
  const database = await getActivityDatabase();
  const localPlayerId = await getOrCreateLocalPlayerId();
  const cell = await database.getFirstAsync<{ cell_id: string; ownership: TerritoryOwnership; owner_id: string | null; first_seen_at: number; updated_at: number; area_m2: number | null; territory_name: string | null }>(
    'SELECT cell_id,ownership,owner_id,first_seen_at,updated_at,area_m2,territory_name FROM territory_cells WHERE cell_id=?', cellId
  );
  if (!cell) return null;
  const latestClaim = await database.getFirstAsync<{ claimed_at: number; player_id: string; activity_type: 'walk' | 'run'; average_pace: number | null; territory_name: string | null }>(
    `SELECT claims.claimed_at,claims.player_id,activities.type AS activity_type,activities.average_pace AS average_pace,names.name AS territory_name
     FROM territory_claims AS claims JOIN activities ON activities.id=claims.activity_id
     LEFT JOIN activity_territory_names names ON names.activity_id=claims.activity_id
     WHERE (claims.cell_id=? OR claims.cell_id IN (SELECT parent_cell_id FROM territory_cell_lineage WHERE child_cell_id=?))
       AND (? IS NULL OR claims.player_id=?)
     ORDER BY claims.claimed_at DESC LIMIT 1`, cellId, cellId, cell.owner_id, cell.owner_id
  );
  const claimCount = await database.getFirstAsync<{ total: number }>('SELECT COUNT(*) AS total FROM territory_claims WHERE cell_id=? OR cell_id IN (SELECT parent_cell_id FROM territory_cell_lineage WHERE child_cell_id=?)', cellId,cellId);
  const latestTransfer = await database.getFirstAsync<{ created_at: number; previous_owner_id: string; new_owner_id: string; transfer_pace: number | null; transfer_activity_type: 'walk' | 'run' | null }>(
    `SELECT t.created_at,t.previous_owner_id,t.new_owner_id,COALESCE(c.average_pace,a.average_pace) AS transfer_pace,c.activity_type AS transfer_activity_type
     FROM territory_ownership_transfer_cells tc
     JOIN territory_ownership_transfers t ON t.transfer_id=tc.transfer_id
     LEFT JOIN route_challenge_attempts c ON c.challenge_id=t.challenge_id
     LEFT JOIN activities a ON a.id=c.challenger_activity_id
     WHERE tc.cell_id=? OR tc.cell_id IN (SELECT parent_cell_id FROM territory_cell_lineage WHERE child_cell_id=?)
     ORDER BY t.created_at DESC LIMIT 1`, cellId, cellId
  );
  const localStatus = cell.ownership === 'unclaimed'
    ? 'unclaimed'
    : cell.ownership === 'player_owned' && cell.owner_id === localPlayerId
      ? 'you'
      : 'another_player';
  const useTransferPace = Boolean(
    cell.ownership !== 'unclaimed' &&
      latestTransfer &&
      latestTransfer.new_owner_id === cell.owner_id &&
      latestTransfer.created_at >= (latestClaim?.claimed_at ?? 0),
  );
  const rawSecondsPerKm =
    cell.ownership === 'unclaimed'
      ? null
      : useTransferPace
        ? (latestTransfer?.transfer_pace ?? null)
        : (latestClaim?.average_pace ?? null);
  const ownerClaimPaceMinPerKm =
    rawSecondsPerKm !== null && Number.isFinite(rawSecondsPerKm) && rawSecondsPerKm > 0 && rawSecondsPerKm <= 3600
      ? rawSecondsPerKm / 60
      : null;
  const ownerActivityType =
    cell.ownership === 'unclaimed'
      ? null
      : useTransferPace
        ? (latestTransfer?.transfer_activity_type ?? latestClaim?.activity_type ?? null)
        : (latestClaim?.activity_type ?? null);
  return {
    cellId,
    ownership: cell.ownership,
    localStatus,
    areaM2: cell.area_m2 ?? cellArea(cellId, 'm2'),
    discoveredAt: cell.first_seen_at,
    lastUpdatedAt: cell.updated_at,
    successfulClaims: claimCount?.total ?? 0,
    latestClaimAt: latestClaim?.claimed_at ?? null,
    latestActivityType: latestClaim?.activity_type ?? null,
    currentOwnerId:cell.owner_id,
    latestTransferAt:latestTransfer?.created_at??null,
    previousOwnerId:latestTransfer?.previous_owner_id??null,
    territoryName:latestClaim?.territory_name??cell.territory_name??null,
    ownerColor:territoryOwnershipColor(cell.ownership),
    ownerClaimPaceMinPerKm,
    ownerActivityType,
  };
}
