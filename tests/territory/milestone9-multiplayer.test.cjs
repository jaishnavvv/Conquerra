const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename);
};
const { test } = require('node:test');
const h3 = require('h3-js');
const { compareNetworkRouteEvidence } = require('../../src/features/territory/routeMatching.ts');
const { buildNetworkLeaderboard } = require('../../src/features/backend/leaderboardModel.ts');
const { activityDeletionBlockReason, normalizeTerritoryName, ACTIVITY_ROUTE_COLORS } = require('../../src/features/activity/activityRules.ts');
const root = path.resolve(__dirname, '../..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/202612190001_conquerra_multiplayer.sql'), 'utf8').toLowerCase();

test('network route matching tolerates repeated sampling while requiring route shape overlap', () => {
  const cells = ['8a283082a677fff','8a283082a677fff','8a283082a6777ff','8a283082a6777bf'];
  const resampled = ['8a283082a677fff','8a283082a6777ff','8a283082a6777ff','8a283082a6777bf'];
  assert.equal(compareNetworkRouteEvidence('walk','walk',cells,resampled,600,610).matched, true);
  assert.equal(compareNetworkRouteEvidence('walk','walk',cells,['8a283082a677fff','8a283082a6777ff','8a283082a6777bf'],600,600).matched, true);
  assert.equal(compareNetworkRouteEvidence('walk','run',cells,resampled,600,600).matched, false);
  assert.equal(compareNetworkRouteEvidence('walk','walk',cells,['8a283082a677fff','8a283082a6777fb','8a283082a6777f7'],600,600).matched, false);
});

test('network record ranking uses actual H3 area, distance, and current local-evidence pace', () => {
  const cells = h3.gridDisk(h3.latLngToCell(37.7749,-122.4194,11), 2);
  const members = [{player_id:'a',player_profiles:{display_name:'A'}},{player_id:'b',player_profiles:{display_name:'B'}}];
  const territory = [{cell_id:cells[0],owner_id:'a'},{cell_id:cells[1],owner_id:'a'},{cell_id:cells[2],owner_id:'b'}];
  const routes = [{owner_id:'a',distance_m:1000,duration_ms:600000,is_current:true,validation_status:'gps_filtered_local',eligible_matching:false},{owner_id:'b',distance_m:2000,duration_ms:900000,is_current:true,validation_status:'gps_filtered_local',eligible_matching:true},{owner_id:'b',distance_m:10000,duration_ms:1000,is_current:false,validation_status:'gps_filtered_local',eligible_matching:false}];
  const area = buildNetworkLeaderboard(members,territory,routes,'territory');
  assert.equal(area[0].playerId,'a');assert.equal(area[0].score,h3.cellArea(cells[0],'m2')+h3.cellArea(cells[1],'m2'));
  const distance=buildNetworkLeaderboard(members,territory,routes,'distance');assert.equal(distance[0].playerId,'b');assert.equal(distance[0].score,12000);
  const pace=buildNetworkLeaderboard(members,territory,routes,'best_route');assert.equal(pace[0].playerId,'b');assert.equal(pace[0].score,450);
});

test('database policies scope shared reads to members and deny direct ownership writes', () => {
  assert.match(migration,/enable row level security/g);
  assert.match(migration,/using\(public\.is_network_member\(network_id\)\)/);
  assert.match(migration,/revoke all on all tables in schema public from anon,authenticated/);
  assert.doesNotMatch(migration,/create policy[^;]+on public\.(shared_territory_cells|network_members|territory_transfers)[^;]+for (insert|update|delete)/);
});

test('invite secrets are random, stored hashed, expiring and use-limited', () => {
  assert.match(migration,/gen_random_bytes\(32\)/);
  assert.match(migration,/digest\(code,'sha256'\)/);
  assert.match(migration,/expires_at<=now\(\)/);
  assert.match(migration,/use_count>=inv\.max_uses/);
});

test('claim and challenge RPCs are idempotent, membership checked, and ownership changes remain atomic', () => {
  assert.match(migration,/primary key\(player_id,operation_id\)/);
  assert.match(migration,/if prior is not null then return prior/);
  assert.match(migration,/if not public\.is_network_member\(p_network_id\)/);
  assert.match(migration,/on conflict\(network_id,cell_id\) do nothing/);
  assert.match(migration,/where network_id=p_network_id and owner_id=rec\.owner_id and claim_activity_id=rec\.source_activity_id and cell_id=any\(rec\.route_cells\)/);
  assert.match(migration,/insert into public\.territory_transfers/);
  assert.match(migration,/insert into public\.territory_transfer_cells/);
});

test('offline GPS source remains SQLite-first and pending sync operations are unique', () => {
  const activity = fs.readFileSync(path.join(root,'src/features/activity/activityStore.ts'),'utf8');
  const localStore = fs.readFileSync(path.join(root,'src/features/player/localPlayerStore.ts'),'utf8');
  assert.match(activity,/openDatabaseAsync\('conquerra-activities\.db'\)/);
  assert.match(activity,/CREATE TABLE IF NOT EXISTS activities/);
  assert.doesNotMatch(activity,/supabase/i);
  assert.match(activity,/operation_id TEXT PRIMARY KEY/);
  assert.match(localStore,/state IN \('pending','failed'\)/);
});

test('activity deletion blocks ownership and challenge evidence but permits unreferenced records', () => {
  assert.match(activityDeletionBlockReason({claims:1,challenges:0,transfers:0,remoteRoutes:0,routeHeads:0}),/territory claims/);
  assert.match(activityDeletionBlockReason({claims:0,challenges:1,transfers:0,remoteRoutes:0,routeHeads:0}),/challenge or transfer history/);
  assert.match(activityDeletionBlockReason({claims:0,challenges:0,transfers:0,remoteRoutes:1,routeHeads:0}),/network route records/);
  assert.equal(activityDeletionBlockReason({claims:0,challenges:0,transfers:0,remoteRoutes:0,routeHeads:0}),null);
  assert.match(activityDeletionBlockReason({status:'recording',claims:0,challenges:0,transfers:0,remoteRoutes:0,routeHeads:0}),/Finish the activity/);
});

test('activity colors and territory names are normalized and bounded', () => {
  assert.equal(ACTIVITY_ROUTE_COLORS.includes('#70B8FF'),true);
  assert.equal(normalizeTerritoryName('  Riverside loop  '),'Riverside loop');
  assert.equal(normalizeTerritoryName('x'.repeat(60)).length,48);
});

test('shared activity summaries, territory metadata and route color are owner-scoped RPC data', () => {
  assert.match(migration,/create table if not exists public\.network_activity_summaries/);
  assert.match(migration,/create or replace function public\.sync_activity_summary/);
  assert.match(migration,/create or replace function public\.set_shared_activity_metadata/);
  assert.match(migration,/p_route_color !~/);
  assert.match(migration,/create policy activity_summaries_network_read/);
  const route = fs.readFileSync(path.join(root,'src/features/map/leafletMapHtml.ts'),'utf8');
  assert.match(route,/setRoute: function \(segments, colors\)/);
  const db = fs.readFileSync(path.join(root,'src/features/activity/activityStore.ts'),'utf8');
  assert.match(db,/activity_territory_names/);
  assert.match(db,/route_color TEXT NOT NULL DEFAULT/);
  assert.match(db,/network_challenge_history/);
});

test('offline activity and route metadata operations persist in the SQLite outbox', () => {
  const sync = fs.readFileSync(path.join(root,'src/features/backend/networkRouteService.ts'),'utf8');
  assert.match(sync,/enqueueSyncOperation\(`activity-summary:/);
  assert.match(sync,/enqueueSyncOperation\(`metadata:/);
  assert.match(sync,/evaluate_route/);
  assert.match(migration,/on conflict\(network_id,owner_id,activity_id\) do update/);
});
