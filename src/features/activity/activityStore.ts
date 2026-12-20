import * as SQLite from 'expo-sqlite';
import type { LocationObject } from 'expo-location';
import { activityDeletionBlockReason, normalizeTerritoryName } from './activityRules';
export { ACTIVITY_ROUTE_COLORS, activityDeletionBlockReason, normalizeTerritoryName } from './activityRules';
import { notifyTerritoryCellsChanged } from '@/features/territory/territoryEvents';
import { cellArea, cellToChildren, getResolution, isValidCell } from 'h3-js';

export type ActivityType = 'walk' | 'run';
export type ActivityStatus = 'recording' | 'paused' | 'finished';
export type ActivityPoint = { latitude: number; longitude: number; timestamp: number; accuracy: number; segment: number };
export type ActivityRecord = {
  id: string; type: ActivityType; status: ActivityStatus; startedAt: number; endedAt: number | null;
  elapsedMs: number; runningSince: number | null; distanceM: number; averagePace: number | null; segment: number; routeColor: string; name: string;
};
export type ActivitySnapshot = { activity: ActivityRecord | null; segments: ActivityPoint[][]; currentPace: number | null; latestLocation: { latitude: number; longitude: number } | null };

type ActivityRow = { id: string; type: ActivityType; status: ActivityStatus; started_at: number; ended_at: number | null; elapsed_ms: number; running_since: number | null; distance_m: number; average_pace: number | null; segment: number; route_color:string; activity_name:string };
type PointRow = { latitude: number; longitude: number; timestamp: number; accuracy: number; segment: number; route_visible: number };

let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;
let writes = Promise.resolve();

async function db() {
  if (!databasePromise) databasePromise = (async () => {
    const database = await SQLite.openDatabaseAsync('conquerra-activities.db');
    await database.execAsync(`PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS activities (
        id TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL,
        started_at INTEGER NOT NULL, ended_at INTEGER, elapsed_ms INTEGER NOT NULL DEFAULT 0,
        running_since INTEGER, distance_m REAL NOT NULL DEFAULT 0, average_pace REAL, segment INTEGER NOT NULL DEFAULT 0,
        route_color TEXT NOT NULL DEFAULT '#B9F36B'
      );
      CREATE TABLE IF NOT EXISTS activity_points (
        id INTEGER PRIMARY KEY AUTOINCREMENT, activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        latitude REAL NOT NULL, longitude REAL NOT NULL, timestamp INTEGER NOT NULL, accuracy REAL NOT NULL, segment INTEGER NOT NULL,
        route_visible INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS activity_points_activity_time ON activity_points(activity_id, timestamp);
      CREATE TABLE IF NOT EXISTS territory_cells (
        cell_id TEXT PRIMARY KEY NOT NULL, resolution INTEGER NOT NULL,
        ownership TEXT NOT NULL DEFAULT 'unclaimed' CHECK (ownership IN ('unclaimed','player_owned','other_player_owned')),
        owner_id TEXT, first_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, area_m2 REAL, territory_name TEXT
      );
      CREATE INDEX IF NOT EXISTS territory_cells_ownership ON territory_cells(ownership);
      CREATE TABLE IF NOT EXISTS activity_territory_cells (
        activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id) ON DELETE CASCADE,
        traversed_at INTEGER NOT NULL,
        PRIMARY KEY (activity_id, cell_id)
      );
      CREATE TABLE IF NOT EXISTS activity_territory_names (
        activity_id TEXT PRIMARY KEY NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        name TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_territory_cells_cell ON activity_territory_cells(cell_id);
      CREATE TABLE IF NOT EXISTS local_player_identity (
        identity_key TEXT PRIMARY KEY NOT NULL CHECK (identity_key='self'), player_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS route_segments (
        segment_id TEXT PRIMARY KEY NOT NULL, activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        tracking_segment INTEGER NOT NULL, player_id TEXT NOT NULL, activity_type TEXT NOT NULL CHECK (activity_type IN ('walk','run')),
        started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, duration_ms INTEGER NOT NULL, distance_m REAL NOT NULL,
        average_pace REAL, route_points_json TEXT NOT NULL, validation_status TEXT NOT NULL CHECK (validation_status='gps_filtered_local'),
        recorded_at INTEGER NOT NULL, UNIQUE(activity_id,tracking_segment)
      );
      CREATE INDEX IF NOT EXISTS route_segments_activity ON route_segments(activity_id);
      CREATE TABLE IF NOT EXISTS route_segment_cells (
        segment_id TEXT NOT NULL REFERENCES route_segments(segment_id) ON DELETE CASCADE,
        cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL, PRIMARY KEY(segment_id,cell_id), UNIQUE(segment_id,sequence)
      );
      CREATE INDEX IF NOT EXISTS route_segment_cells_cell ON route_segment_cells(cell_id);
      CREATE TABLE IF NOT EXISTS route_segment_claim_cells (
        segment_id TEXT NOT NULL REFERENCES route_segments(segment_id) ON DELETE CASCADE,
        cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL, PRIMARY KEY(segment_id,cell_id)
      );
      CREATE INDEX IF NOT EXISTS route_segment_claim_cells_cell ON route_segment_claim_cells(cell_id);
      CREATE TABLE IF NOT EXISTS territory_claims (
        claim_id INTEGER PRIMARY KEY AUTOINCREMENT, cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id),
        player_id TEXT NOT NULL, activity_id TEXT NOT NULL REFERENCES activities(id),
        segment_id TEXT NOT NULL REFERENCES route_segments(segment_id), claimed_at INTEGER NOT NULL,
        UNIQUE(activity_id,cell_id,player_id)
      );
      CREATE INDEX IF NOT EXISTS territory_claims_cell ON territory_claims(cell_id);
      CREATE TABLE IF NOT EXISTS territory_challenges (
        challenge_id TEXT PRIMARY KEY NOT NULL, cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id),
        challenger_player_id TEXT NOT NULL, defender_player_id TEXT NOT NULL,
        route_segment_id TEXT NOT NULL REFERENCES route_segments(segment_id),
        status TEXT NOT NULL CHECK (status IN ('pending','won','lost')),
        created_at INTEGER NOT NULL, resolved_at INTEGER,
        UNIQUE(cell_id,route_segment_id)
      );
      CREATE TABLE IF NOT EXISTS route_segment_coverage (
        segment_id TEXT NOT NULL REFERENCES route_segments(segment_id) ON DELETE CASCADE,
        cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id), sequence INTEGER NOT NULL,
        evidence TEXT NOT NULL CHECK(evidence IN ('observed','estimated')), traversed_at INTEGER NOT NULL,
        first_observed_at INTEGER, tracking_component INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(segment_id,cell_id)
      );
      CREATE INDEX IF NOT EXISTS route_segment_coverage_cell ON route_segment_coverage(cell_id);
      CREATE TABLE IF NOT EXISTS route_challenge_attempts (
        challenge_id TEXT PRIMARY KEY NOT NULL,
        existing_segment_id TEXT NOT NULL REFERENCES route_segments(segment_id),
        challenger_activity_id TEXT NOT NULL REFERENCES activities(id),
        challenger_segment_id TEXT REFERENCES route_segments(segment_id),
        activity_type TEXT NOT NULL CHECK(activity_type IN ('walk','run')),
        distance_m REAL NOT NULL, duration_ms INTEGER NOT NULL, average_pace REAL,
        overlap_ratio REAL, match_confidence REAL,
        outcome TEXT NOT NULL CHECK(outcome IN ('successful','unsuccessful','ineligible')),
        reason TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE(existing_segment_id,challenger_activity_id)
      );
      CREATE INDEX IF NOT EXISTS route_challenge_attempts_activity ON route_challenge_attempts(challenger_activity_id,created_at DESC);
      CREATE INDEX IF NOT EXISTS route_challenge_attempts_record ON route_challenge_attempts(existing_segment_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS territory_ownership_transfers (
        transfer_id TEXT PRIMARY KEY NOT NULL, challenge_id TEXT NOT NULL UNIQUE REFERENCES route_challenge_attempts(challenge_id),
        previous_owner_id TEXT NOT NULL, new_owner_id TEXT NOT NULL, record_segment_id TEXT NOT NULL REFERENCES route_segments(segment_id),
        evidence_status TEXT NOT NULL CHECK(evidence_status='gps_filtered_local'), created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS territory_ownership_transfer_cells (
        transfer_id TEXT NOT NULL REFERENCES territory_ownership_transfers(transfer_id) ON DELETE CASCADE,
        cell_id TEXT NOT NULL REFERENCES territory_cells(cell_id), previous_owner_id TEXT NOT NULL,
        new_owner_id TEXT NOT NULL, PRIMARY KEY(transfer_id,cell_id)
      );
      CREATE INDEX IF NOT EXISTS ownership_transfer_cells_cell ON territory_ownership_transfer_cells(cell_id);
      CREATE TABLE IF NOT EXISTS route_record_heads (
        route_anchor_segment_id TEXT PRIMARY KEY NOT NULL REFERENCES route_segments(segment_id),
        current_record_segment_id TEXT NOT NULL REFERENCES route_segments(segment_id), updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS route_record_heads_current ON route_record_heads(current_record_segment_id);
      CREATE TABLE IF NOT EXISTS local_player_profile (
        profile_key TEXT PRIMARY KEY NOT NULL CHECK(profile_key='self'), display_name TEXT NOT NULL DEFAULT 'Explorer',
        remote_user_id TEXT, share_routes INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_network_cache (
        network_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, sync_status TEXT NOT NULL CHECK(sync_status IN ('pending','synced','pending_leave')),
        is_active INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS local_network_members_cache (
        network_id TEXT NOT NULL REFERENCES local_network_cache(network_id) ON DELETE CASCADE,
        player_id TEXT NOT NULL, display_name TEXT NOT NULL, joined_at INTEGER NOT NULL,
        is_self INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(network_id,player_id)
      );
      CREATE TABLE IF NOT EXISTS local_network_route_sync (
        network_id TEXT NOT NULL, segment_id TEXT NOT NULL, route_id TEXT NOT NULL, challenge_id TEXT, record_id TEXT,
        sync_status TEXT NOT NULL CHECK(sync_status IN ('pending','synced','ineligible','failed')),
        outcome TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY(network_id,segment_id)
      );
      CREATE TABLE IF NOT EXISTS local_network_activity_sync (
        network_id TEXT NOT NULL, activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        sync_status TEXT NOT NULL CHECK(sync_status IN ('pending','synced','failed')), updated_at INTEGER NOT NULL,
        PRIMARY KEY(network_id,activity_id)
      );
      CREATE TABLE IF NOT EXISTS network_challenge_history (
        challenge_id TEXT PRIMARY KEY NOT NULL, activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
        network_id TEXT NOT NULL, record_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('successful','unsuccessful','ineligible')),
        reason TEXT NOT NULL, overlap_ratio REAL NOT NULL, transferred_cells INTEGER NOT NULL DEFAULT 0, transfer_id TEXT,
        created_at INTEGER NOT NULL, validation_status TEXT NOT NULL DEFAULT 'gps_filtered_local' CHECK(validation_status='gps_filtered_local')
      );
      CREATE TABLE IF NOT EXISTS sync_outbox (
        operation_id TEXT PRIMARY KEY NOT NULL, operation_type TEXT NOT NULL, payload_json TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','failed')), attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sync_outbox_pending ON sync_outbox(state,created_at);`);
    // Additive migrations preserve all prior activity, territory and claim rows.
    const addColumnIfMissing = async (table: string, column: string, definition: string) => {
      const columns = await database.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
      if (!columns.some((item) => item.name === column)) await database.execAsync(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    await addColumnIfMissing('activity_territory_cells', 'evidence', "TEXT NOT NULL DEFAULT 'observed'");
    await addColumnIfMissing('activity_territory_cells', 'traversal_order', 'INTEGER NOT NULL DEFAULT 0');
    await addColumnIfMissing('activity_territory_cells', 'source_segment', 'INTEGER NOT NULL DEFAULT 0');
    await addColumnIfMissing('activity_territory_cells', 'first_observed_at', 'INTEGER');
    await addColumnIfMissing('activity_territory_cells', 'coverage_kind', "TEXT NOT NULL DEFAULT 'route' CHECK(coverage_kind IN ('route','enclosed'))");
    await addColumnIfMissing('territory_claims', 'evidence', "TEXT NOT NULL DEFAULT 'observed'");
    await addColumnIfMissing('route_segments', 'geometry_version', 'INTEGER NOT NULL DEFAULT 0');
    await addColumnIfMissing('route_segments', 'coverage_reliable', 'INTEGER NOT NULL DEFAULT 0');
    await addColumnIfMissing('route_segments', 'superseded_by_segment_id', 'TEXT');
    await addColumnIfMissing('route_challenge_attempts', 'eligible', 'INTEGER NOT NULL DEFAULT 0');
    await addColumnIfMissing('route_challenge_attempts', 'resolution_status', "TEXT NOT NULL DEFAULT 'unresolved'");
    await addColumnIfMissing('route_challenge_attempts', 'resolved_at', 'INTEGER');
    await addColumnIfMissing('activities', 'route_color', "TEXT NOT NULL DEFAULT '#B9F36B'");
    await addColumnIfMissing('activities', 'activity_name', "TEXT NOT NULL DEFAULT ''");
    await addColumnIfMissing('territory_cells', 'area_m2', 'REAL');
    await addColumnIfMissing('territory_cells', 'territory_name', 'TEXT');
    await addColumnIfMissing('territory_claims', 'display_color', "TEXT NOT NULL DEFAULT '#B9F36B'");
    await addColumnIfMissing('territory_claims', 'coverage_kind', "TEXT NOT NULL DEFAULT 'route' CHECK(coverage_kind IN ('route','enclosed'))");
    await addColumnIfMissing('route_segment_coverage', 'coverage_kind', "TEXT NOT NULL DEFAULT 'route' CHECK(coverage_kind IN ('route','enclosed'))");
    await addColumnIfMissing('local_network_route_sync', 'record_id', 'TEXT');
    // M7 stored successful/unsuccessful only after the local matcher confirmed eligibility.
    await database.runAsync("UPDATE route_challenge_attempts SET eligible=1 WHERE outcome IN ('successful','unsuccessful') AND overlap_ratio IS NOT NULL");
    await database.execAsync(`CREATE TABLE IF NOT EXISTS territory_cell_lineage(parent_cell_id TEXT NOT NULL, child_cell_id TEXT NOT NULL, migrated_at INTEGER NOT NULL, PRIMARY KEY(parent_cell_id,child_cell_id));
      CREATE TABLE IF NOT EXISTS territory_migration_conflicts(parent_cell_id TEXT NOT NULL,child_cell_id TEXT NOT NULL,existing_owner_id TEXT,source_owner_id TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(parent_cell_id,child_cell_id));
      CREATE TABLE IF NOT EXISTS local_schema_migrations(migration_id TEXT PRIMARY KEY NOT NULL,applied_at INTEGER NOT NULL);`);
    await database.withTransactionAsync(async () => {
      const done = await database.getFirstAsync<{ migration_id: string }>("SELECT migration_id FROM local_schema_migrations WHERE migration_id='territory_h3_10_to_11_v1'");
      if (done) return;
      const oldCells = await database.getAllAsync<{ cell_id: string; resolution: number; ownership: string; owner_id: string | null; first_seen_at: number; updated_at: number; area_m2: number | null; territory_name: string | null }>(
        'SELECT cell_id,resolution,ownership,owner_id,first_seen_at,updated_at,area_m2,territory_name FROM territory_cells WHERE resolution<11 ORDER BY resolution,cell_id'
      );
      const migrationTime = Date.now();
      for (const parent of oldCells) {
        if (!isValidCell(parent.cell_id) || getResolution(parent.cell_id) !== parent.resolution) continue;
        const children = cellToChildren(parent.cell_id, 11);
        if (!children.length) continue;
        const parentArea = parent.area_m2 ?? cellArea(parent.cell_id, 'm2');
        const childAreaTotal = children.reduce((sum, child) => sum + cellArea(child, 'm2'), 0);
        const activityName = parent.territory_name ?? (await database.getFirstAsync<{ name: string }>(`SELECT n.name FROM territory_claims c JOIN activity_territory_names n ON n.activity_id=c.activity_id WHERE c.cell_id=? ORDER BY c.claimed_at DESC LIMIT 1`, parent.cell_id))?.name ?? null;
        for (const child of children) {
          const existing = await database.getFirstAsync<{ ownership: string; owner_id: string | null }>('SELECT ownership,owner_id FROM territory_cells WHERE cell_id=?', child);
          if (existing && (existing.ownership !== parent.ownership || existing.owner_id !== parent.owner_id) && parent.ownership !== 'unclaimed') {
            await database.runAsync('INSERT OR IGNORE INTO territory_migration_conflicts(parent_cell_id,child_cell_id,existing_owner_id,source_owner_id,created_at) VALUES(?,?,?,?,?)', parent.cell_id, child, existing.owner_id, parent.owner_id, migrationTime);
          } else if (!existing) {
            await database.runAsync(`INSERT INTO territory_cells(cell_id,resolution,ownership,owner_id,first_seen_at,updated_at,area_m2,territory_name) VALUES(?,11,?,?,?,?,?,?)`, child, parent.ownership, parent.owner_id, parent.first_seen_at, parent.updated_at, parentArea * cellArea(child, 'm2') / childAreaTotal, activityName);
          }
          await database.runAsync('INSERT OR IGNORE INTO territory_cell_lineage(parent_cell_id,child_cell_id,migrated_at) VALUES(?,?,?)', parent.cell_id, child, migrationTime);
        }
      }
      await database.runAsync("INSERT INTO local_schema_migrations(migration_id,applied_at) VALUES('territory_h3_10_to_11_v1',?)", migrationTime);
    });
    return database;
  })();
  return databasePromise;
}

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = writes.then(operation, operation);
  writes = result.then(() => undefined, () => undefined);
  return result;
}

export async function getActivityDatabase() {
  return db();
}

export function getOrCreateLocalPlayerId() {
  return serialize(async () => {
    const database = await db();
    const existing = await database.getFirstAsync<{ player_id: string }>("SELECT player_id FROM local_player_identity WHERE identity_key='self'");
    if (existing) return existing.player_id;
    const created = `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await database.runAsync("INSERT OR IGNORE INTO local_player_identity (identity_key,player_id,created_at) VALUES ('self',?,?)", created, Date.now());
    const stored = await database.getFirstAsync<{ player_id: string }>("SELECT player_id FROM local_player_identity WHERE identity_key='self'");
    if (!stored) throw new Error('Could not initialize local player identity.');
    return stored.player_id;
  });
}

export function withActivityDatabaseWrite<T>(operation: (database: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  return serialize(async () => operation(await db()));
}

function mapRow(row: ActivityRow): ActivityRecord {
  return { id: row.id, type: row.type, status: row.status, startedAt: row.started_at, endedAt: row.ended_at, elapsedMs: row.elapsed_ms, runningSince: row.running_since, distanceM: row.distance_m, averagePace: row.average_pace, segment: row.segment, routeColor: row.route_color ?? '#B9F36B', name: row.activity_name ?? '' };
}

function distanceBetween(a: Pick<ActivityPoint, 'latitude' | 'longitude'>, b: Pick<ActivityPoint, 'latitude' | 'longitude'>) {
  const rad = Math.PI / 180;
  const lat1 = a.latitude * rad, lat2 = b.latitude * rad;
  const dLat = (b.latitude - a.latitude) * rad, dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export async function beginActivity(type: ActivityType): Promise<ActivityRecord> {
  return serialize(async () => {
    const database = await db();
    const now = Date.now();
    const id = `activity-${now}-${Math.random().toString(36).slice(2, 9)}`;
    await database.runAsync('INSERT INTO activities (id,type,status,started_at,elapsed_ms,running_since) VALUES (?,?,?,?,0,?)', id, type, 'recording', now, now);
    return { id, type, status: 'recording', startedAt: now, endedAt: null, elapsedMs: 0, runningSince: now, distanceM: 0, averagePace: null, segment: 0, routeColor:'#B9F36B', name:'' };
  });
}

export async function pauseActivity(id: string): Promise<void> {
  await serialize(async () => {
    const database = await db();
    await database.runAsync(`UPDATE activities SET elapsed_ms=elapsed_ms+MAX(0,?-running_since), running_since=NULL, status='paused', segment=segment+1 WHERE id=? AND status='recording'`, Date.now(), id);
  });
}

export async function resumeActivity(id: string): Promise<void> {
  await serialize(async () => {
    const database = await db();
    await database.runAsync(`UPDATE activities SET running_since=?, status='recording', segment=segment+1 WHERE id=? AND status='paused'`, Date.now(), id);
  });
}

export async function finishActivity(id: string): Promise<void> {
  await serialize(async () => {
    const database = await db();
    const current = await database.getFirstAsync<ActivityRow>('SELECT * FROM activities WHERE id=?', id);
    if (!current || current.status === 'finished') return;
    const elapsed = current.elapsed_ms + (current.running_since === null ? 0 : Math.max(0, Date.now() - current.running_since));
    const pace = current.distance_m >= 20 ? elapsed / 1000 / (current.distance_m / 1000) : null;
    await database.runAsync(`UPDATE activities SET status='finished', ended_at=?, elapsed_ms=?, running_since=NULL, average_pace=? WHERE id=?`, Date.now(), elapsed, pace, id);
  });
}

export async function appendLocationBatch(locations: LocationObject[]): Promise<void> {
  await serialize(async () => {
    const database = await db();
    for (const location of locations) {
      const { latitude, longitude, accuracy } = location.coords;
      const timestamp = Math.round(location.timestamp);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || accuracy === null || !Number.isFinite(accuracy) || accuracy > 35 || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
      const activityRow = await database.getFirstAsync<ActivityRow>(`SELECT * FROM activities WHERE status='recording' ORDER BY started_at DESC LIMIT 1`);
      if (!activityRow) return;
      const previous = await database.getFirstAsync<PointRow>('SELECT latitude,longitude,timestamp,accuracy,segment FROM activity_points WHERE activity_id=? ORDER BY timestamp DESC,id DESC LIMIT 1', activityRow.id);
      let addedDistance = 0;
      if (previous && previous.segment === activityRow.segment) {
        const elapsedSeconds = (timestamp - previous.timestamp) / 1000;
        if (elapsedSeconds <= 0) continue;
        const distance = distanceBetween(previous, { latitude, longitude });
        if (distance / elapsedSeconds > 12) continue;
        const noiseFloor = Math.max(3, Math.min(8, (accuracy + previous.accuracy) * 0.15));
        if (distance < noiseFloor) {
          // Store a stationary fix for pace freshness, but do not count GPS jitter as route distance.
          await database.runAsync('INSERT INTO activity_points (activity_id,latitude,longitude,timestamp,accuracy,segment,route_visible) VALUES (?,?,?,?,?,?,0)', activityRow.id, latitude, longitude, timestamp, accuracy, activityRow.segment);
          continue;
        }
        addedDistance = distance;
      }
      await database.runAsync('INSERT INTO activity_points (activity_id,latitude,longitude,timestamp,accuracy,segment,route_visible) VALUES (?,?,?,?,?,?,1)', activityRow.id, latitude, longitude, timestamp, accuracy, activityRow.segment);
      if (addedDistance > 0) await database.runAsync('UPDATE activities SET distance_m=distance_m+? WHERE id=?', addedDistance, activityRow.id);
    }
  });
}

export async function getActivitySnapshot(): Promise<ActivitySnapshot> {
  const database = await db();
  const row = await database.getFirstAsync<ActivityRow>('SELECT * FROM activities ORDER BY started_at DESC LIMIT 1');
  if (!row) return { activity: null, segments: [], currentPace: null, latestLocation: null };
  const allPoints = await database.getAllAsync<PointRow>('SELECT latitude,longitude,timestamp,accuracy,segment,route_visible FROM activity_points WHERE activity_id=? ORDER BY timestamp,id', row.id);
  const points = allPoints.filter((point) => point.route_visible === 1);
  const grouped = new Map<number, ActivityPoint[]>();
  for (const point of points) {
    const group = grouped.get(point.segment) ?? [];
    group.push({ ...point });
    grouped.set(point.segment, group);
  }
  const now = Date.now();
  const recent = points.filter((point) => now - point.timestamp <= 30000 && point.segment === row.segment);
  let recentDistance = 0;
  for (let i = 1; i < recent.length; i += 1) {
    const previous = recent[i - 1], current = recent[i];
    const deltaSeconds = (current.timestamp - previous.timestamp) / 1000;
    const step = distanceBetween(previous, current);
    const noiseFloor = Math.max(3, Math.min(8, (previous.accuracy + current.accuracy) * 0.15));
    if (deltaSeconds > 0 && step >= noiseFloor && step / deltaSeconds <= 12) recentDistance += step;
  }
  const span = recent.length > 1 ? (recent[recent.length - 1].timestamp - recent[0].timestamp) / 1000 : 0;
  const currentPace = row.status === 'recording' && recentDistance >= 15 && span >= 10 ? (span / (recentDistance / 1000)) : null;
  const latest = allPoints[allPoints.length - 1];
  return { activity: mapRow(row), segments: [...grouped.values()], currentPace, latestLocation: latest ? { latitude: latest.latitude, longitude: latest.longitude } : null };
}

export async function recoverInterruptedActivity(): Promise<void> {
  await serialize(async () => {
    const database = await db();
    const now = Date.now();
    // An app killed while recording is recoverable as paused; time without delivered GPS fixes is not credited.
    await database.runAsync(`UPDATE activities SET status='paused', elapsed_ms=elapsed_ms+MIN(MAX(0,?-running_since), 120000), running_since=NULL, segment=segment+1 WHERE status='recording'`, now);
  });
}

export async function getRecentActivities(limit = 20): Promise<ActivityRecord[]> {
  const database = await db();
  const rows = await database.getAllAsync<ActivityRow>('SELECT * FROM activities ORDER BY started_at DESC LIMIT ?', limit);
  return rows.map(mapRow);
}

export async function getActivityById(activityId: string): Promise<ActivityRecord | null> {
  const database = await db();
  const row = await database.getFirstAsync<ActivityRow>('SELECT * FROM activities WHERE id=?', activityId);
  return row ? mapRow(row) : null;
}

export async function setActivityColor(activityId:string,color:string):Promise<void>{
  if(!/^#[0-9a-fA-F]{6}$/.test(color))throw new Error('Choose a valid route color.');
  await serialize(async()=>{const database=await db();await database.withTransactionAsync(async()=>{
    await database.runAsync('UPDATE activities SET route_color=? WHERE id=?',color,activityId);
    await database.runAsync('UPDATE territory_claims SET display_color=? WHERE activity_id=?',color,activityId);
  });});notifyTerritoryCellsChanged();
}

export async function setActivityName(activityId:string,name:string):Promise<void>{
  const normalized=normalizeTerritoryName(name);
  await serialize(async()=>{const database=await db();await database.runAsync('UPDATE activities SET activity_name=? WHERE id=?',normalized,activityId);});
}

export async function getActivityClaimedCellCount(activityId:string):Promise<number>{
  const database=await db();return (await database.getFirstAsync<{n:number}>('SELECT COUNT(*) n FROM territory_claims WHERE activity_id=?',activityId))?.n??0;
}

export async function getActivityTerritoryName(activityId:string):Promise<string>{const database=await db();return (await database.getFirstAsync<{name:string}>('SELECT name FROM activity_territory_names WHERE activity_id=?',activityId))?.name??'';}
export async function setActivityTerritoryName(activityId:string,name:string):Promise<void>{
  const normalized=normalizeTerritoryName(name);if(!normalized)throw new Error('Enter a territory name.');
  await serialize(async()=>{const database=await db();await database.withTransactionAsync(async()=>{const claims=await database.getFirstAsync<{n:number}>('SELECT COUNT(*) n FROM territory_claims WHERE activity_id=?',activityId);if(!claims?.n)throw new Error('This activity has not claimed any territory.');await database.runAsync('INSERT INTO activity_territory_names(activity_id,name,updated_at) VALUES(?,?,?) ON CONFLICT(activity_id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at',activityId,normalized,Date.now());await database.runAsync(`UPDATE territory_cells SET territory_name=? WHERE owner_id=(SELECT player_id FROM local_player_identity WHERE identity_key='self') AND (cell_id IN (SELECT cell_id FROM territory_claims WHERE activity_id=?) OR cell_id IN (SELECT l.child_cell_id FROM territory_cell_lineage l JOIN territory_claims c ON c.cell_id=l.parent_cell_id WHERE c.activity_id=?))`,normalized,activityId,activityId);});});notifyTerritoryCellsChanged();
}

export async function deleteActivitySafely(activityId:string):Promise<{deleted:boolean;reason:string|null}>{
 return serialize(async()=>{const database=await db();let deleted=false,reason:string|null=null;await database.withTransactionAsync(async()=>{
  const exists=await database.getFirstAsync<{id:string;status:string}>('SELECT id,status FROM activities WHERE id=?',activityId);if(!exists){reason='Activity was already removed.';return;}
  const linkedClaim=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM territory_claims WHERE activity_id=?`,activityId);
  const linkedChallenge=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM route_challenge_attempts WHERE challenger_activity_id=? OR existing_segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?)`,activityId,activityId);
  const linkedTransfer=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM territory_ownership_transfers WHERE challenge_id IN (SELECT challenge_id FROM route_challenge_attempts WHERE challenger_activity_id=? OR existing_segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?))`,activityId,activityId);
  const remote=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM local_network_route_sync WHERE segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?)`,activityId);
  const remoteStats=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM local_network_activity_sync WHERE activity_id=?`,activityId);
  const routeHead=await database.getFirstAsync<{n:number}>(`SELECT COUNT(*) n FROM route_record_heads WHERE route_anchor_segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?) OR current_record_segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?)`,activityId,activityId);
  const segmentIds=(await database.getAllAsync<{segment_id:string}>(`SELECT segment_id FROM route_segments WHERE activity_id=?`,activityId)).map(row=>row.segment_id);
  reason=activityDeletionBlockReason({status:exists.status,claims:linkedClaim?.n??0,challenges:linkedChallenge?.n??0,transfers:linkedTransfer?.n??0,remoteRoutes:(remote?.n??0)+(remoteStats?.n??0),routeHeads:routeHead?.n??0});if(reason)return;
  const pending=await database.getAllAsync<{operation_id:string;operation_type:string;payload_json:string}>('SELECT operation_id,operation_type,payload_json FROM sync_outbox');
  for(const operation of pending){
    if(operation.operation_type==='activity_metadata'&&operation.payload_json.includes(activityId)){await database.runAsync('DELETE FROM sync_outbox WHERE operation_id=?',operation.operation_id);continue;}
    if(['publish_route','challenge_route','submit_route_challenge'].includes(operation.operation_type)){
      try{const payload=JSON.parse(operation.payload_json) as {segmentId?:string};if(payload.segmentId&&segmentIds.includes(payload.segmentId))await database.runAsync('DELETE FROM sync_outbox WHERE operation_id=?',operation.operation_id);}catch{/* Keep unrecognized operations for explicit retry. */}
    }
  }
  await database.runAsync('DELETE FROM local_network_route_sync WHERE segment_id IN (SELECT segment_id FROM route_segments WHERE activity_id=?)',activityId);
  await database.runAsync('DELETE FROM activities WHERE id=?',activityId);deleted=true;
 });return {deleted,reason};});
}

export async function getActivityRoutePoints(activityId: string): Promise<ActivityPoint[][]> {
  const database = await db();
  const rows = await database.getAllAsync<PointRow>(
    'SELECT latitude,longitude,timestamp,accuracy,segment,route_visible FROM activity_points WHERE activity_id=? ORDER BY timestamp,id',
    activityId,
  );
  const grouped = new Map<number, ActivityPoint[]>();
  for (const row of rows) {
    if (row.route_visible !== 1) continue;
    const group = grouped.get(row.segment) ?? [];
    group.push({ latitude: row.latitude, longitude: row.longitude, timestamp: row.timestamp, accuracy: row.accuracy, segment: row.segment });
    grouped.set(row.segment, group);
  }
  return [...grouped.values()];
}
