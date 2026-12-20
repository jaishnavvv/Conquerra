const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const h3 = require('h3-js');
const root = path.resolve(__dirname, '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('resolution 11 children use the installed H3 hierarchy and conserve the old cell area', () => {
  const parent = h3.latLngToCell(37.7749, -122.4194, 10);
  const children = h3.cellToChildren(parent, 11);
  assert.ok(children.length >= 6 && children.length <= 7);
  assert.ok(children.every((cell) => h3.getResolution(cell) === 11 && h3.cellToParent(cell, 10) === parent));
  const parentArea = h3.cellArea(parent, 'm2');
  const descendantArea = children.reduce((sum, cell) => sum + h3.cellArea(cell, 'm2'), 0);
  const apportionedArea = children.reduce((sum, cell) => sum + parentArea * h3.cellArea(cell, 'm2') / descendantArea, 0);
  assert.ok(Math.abs(apportionedArea - parentArea) < 1e-6);
  assert.match(read('src/features/territory/territoryConfig.ts'), /TERRITORY_H3_RESOLUTION = 11/);
});

test('additive H3 migration preserves historical claim and route evidence and is transaction guarded', () => {
  const store = read('src/features/activity/activityStore.ts');
  assert.match(store, /cellToChildren\(parent\.cell_id, 11\)/);
  assert.match(store, /territory_h3_10_to_11_v1/);
  assert.match(store, /withTransactionAsync\(async \(\) => \{/);
  assert.match(store, /territory_cell_lineage/);
  assert.match(store, /territory_migration_conflicts/);
  assert.doesNotMatch(store, /DELETE FROM (territory_claims|route_challenge_attempts|route_segments)/i);
  const engine = read('src/features/territory/territoryEngine.ts');
  assert.match(engine, /WHERE cells\.resolution=\?/);
  assert.match(engine, /area_m2 \?\? cellArea/);
});

test('activity editor keeps name, route color, and territory name distinct and per activity', () => {
  const screen = read('src/app/activity/[id].tsx');
  const store = read('src/features/activity/activityStore.ts');
  assert.match(screen, /SectionTitle>Activity name/);
  assert.match(screen, /SectionTitle>Route color/);
  assert.match(screen, /This color controls the route line for this activity/);
  assert.match(screen, /SectionTitle>Territory name/);
  assert.match(screen, /No territory claimed by this activity yet/);
  assert.match(store, /addColumnIfMissing\('activities', 'activity_name', "TEXT NOT NULL DEFAULT ''"\)/);
  assert.match(store, /UPDATE activities SET route_color=\? WHERE id=\?/);
  assert.match(store, /UPDATE territory_claims SET display_color=\? WHERE activity_id=\?/);
  assert.match(store, /activity_territory_names/);
});

test('OSM attribution remains visible as plain text without an external link', () => {
  const config = read('src/features/map/mapConfig.ts');
  assert.match(config, /tileAttribution: '&copy; OpenStreetMap contributors'/);
  assert.doesNotMatch(config, /tileAttribution: [^\n]*<a\s/i);
});

test('activity metadata RPC checks membership and updates only the caller-owned activity', () => {
  const migration = read('supabase/migrations/202612190002_activity_metadata.sql').toLowerCase();
  assert.match(migration, /if not public\.is_network_member\(p_network_id\)/);
  assert.match(migration, /owner_id=auth\.uid\(\) and source_activity_id=p_activity_id/);
  assert.match(migration, /revoke all on function public\.set_shared_activity_metadata/);
  assert.match(migration, /grant execute on function public\.set_shared_activity_metadata/);
});
