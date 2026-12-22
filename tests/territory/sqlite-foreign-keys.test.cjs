const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');
const h3 = require('h3-js');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
};

let database;
const store = {
  getActivityDatabase: async () => database,
  getOrCreateLocalPlayerId: async () => 'local-test-player',
  withActivityDatabaseWrite: async operation => operation(database),
};
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === '@/features/activity/activityStore') return store;
  return originalLoad.call(this, request, parent, isMain);
};
const { calculateActivityTerritory } = require('../../src/features/territory/territoryEngine.ts');
Module._load = originalLoad;

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  const source = fs.readFileSync(path.join(__dirname, '../../src/features/activity/activityStore.ts'), 'utf8');
  const schema = source.match(/await database\.execAsync\(`(PRAGMA foreign_keys|PRAGMA journal_mode)([\s\S]*?)`\);/);
  assert.ok(schema, 'the app SQLite schema is available');
  sqlite.exec(schema[1] + schema[2]);
  // These are the additive columns used by territory analysis in the app store.
  sqlite.exec(`
    ALTER TABLE route_segments ADD COLUMN geometry_version INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE route_segments ADD COLUMN coverage_reliable INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE activity_territory_cells ADD COLUMN evidence TEXT NOT NULL DEFAULT 'observed';
    ALTER TABLE activity_territory_cells ADD COLUMN traversal_order INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE activity_territory_cells ADD COLUMN source_segment INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE activity_territory_cells ADD COLUMN first_observed_at INTEGER;
    ALTER TABLE activity_territory_cells ADD COLUMN coverage_kind TEXT NOT NULL DEFAULT 'route';
    ALTER TABLE territory_claims ADD COLUMN evidence TEXT NOT NULL DEFAULT 'observed';
    ALTER TABLE territory_claims ADD COLUMN display_color TEXT NOT NULL DEFAULT '#B9F36B';
    ALTER TABLE territory_claims ADD COLUMN coverage_kind TEXT NOT NULL DEFAULT 'route';
    ALTER TABLE route_segment_coverage ADD COLUMN coverage_kind TEXT NOT NULL DEFAULT 'route';
  `);
  assert.equal(sqlite.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  const cell = h3.latLngToCell(37.7749, -122.4194, 11);
  const [latitude, longitude] = h3.cellToLatLng(cell);
  sqlite.prepare("INSERT INTO activities(id,type,status,started_at,ended_at) VALUES('activity-test','walk','finished',1000,2000)").run();
  sqlite.prepare("INSERT INTO activity_points(activity_id,latitude,longitude,timestamp,accuracy,segment,route_visible) VALUES('activity-test',?,?,1500,1,0,1)").run(latitude, longitude);
  database = {
    getFirstAsync: async (sql, ...args) => sqlite.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql, ...args) => sqlite.prepare(sql).all(...args),
    runAsync: async (sql, ...args) => sqlite.prepare(sql).run(...args),
    withTransactionAsync: async operation => {
      sqlite.exec('BEGIN');
      try { await operation(); sqlite.exec('COMMIT'); }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return { sqlite, cell };
}

test('new route cells exist before any foreign key references are inserted', async () => {
  const { sqlite, cell } = fixture();
  try {
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM territory_cells').get().n, 0);
    const result = await calculateActivityTerritory('activity-test');
    assert.equal(result.newlyClaimed, 1);
    assert.deepEqual(result.newlyClaimedCellIds, [cell]);
    for (const table of ['territory_cells', 'route_segment_cells', 'route_segment_claim_cells', 'route_segment_coverage', 'activity_territory_cells', 'territory_claims']) {
      assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE cell_id=?`).get(cell).n, 1, table);
    }
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    const repeated = await calculateActivityTerritory('activity-test');
    assert.equal(repeated.newlyClaimed, 0);
    assert.equal(repeated.alreadyOwned, 1);
  } finally { sqlite.close(); }
});
