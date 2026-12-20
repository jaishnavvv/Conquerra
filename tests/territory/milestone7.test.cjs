const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  module._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename);
};
const { test } = require('node:test');
const h3 = require('h3-js');
const { traceRouteCoverage, uniqueActivityCellVisits, intersectedCellsBetweenSamples } = require('../../src/features/territory/routeCoverage.ts');
const { compareRoutes, comparePerformance } = require('../../src/features/territory/routeMatching.ts');
const { claimDisposition } = require('../../src/features/territory/claimRules.ts');

function sample(latitude, longitude, timestamp, trackingSegment=0, routeVisible=true, accuracy=5) { return { latitude, longitude, timestamp, accuracy, trackingSegment, routeVisible }; }
function route(samples, type='walk', distance=400, duration=240000) { return { segmentId:'s', activityType:type, distanceM:distance, durationMs:duration, samples }; }
function adjacentTestPair() {
  const origin=h3.latLngToCell(37.7749,-122.4194,11);
  for(const first of h3.gridDisk(origin,3)) for(const last of h3.gridDisk(first,3)) {
    if(h3.gridDistance(first,last)!==3) continue;
    const centerA=h3.cellToLatLng(first), centerB=h3.cellToLatLng(last);
    for(let t=.05;t<.45;t+=.025){
      const a=[centerA[0]+(centerB[0]-centerA[0])*t,centerA[1]+(centerB[1]-centerA[1])*t];
      const b=[centerB[0]+(centerA[0]-centerB[0])*t,centerB[1]+(centerA[1]-centerB[1])*t];
      if(h3.latLngToCell(...a,11)!==first || h3.latLngToCell(...b,11)!==last) continue;
      const dist=h3.greatCircleDistance(a,b,'m');
      if(dist<=120 && dist>30 && intersectedCellsBetweenSamples({latitude:a[0],longitude:a[1],accuracy:1},{latitude:b[0],longitude:b[1],accuracy:1})?.length>2) return {a,b,dist};
    }
  }
  throw Error('Could not find test cells within conservative gap limits');
}

test('short valid segment includes cells crossed between GPS samples with estimated evidence', () => {
  const {a,b,dist}=adjacentTestPair();
  const visits=traceRouteCoverage([sample(...a,1000000,0,true,1),sample(...b,1000000+Math.round(dist/8*1000),0,true,1)]);
  assert.ok(new Set(visits.map(x=>x.cellId)).size>=2);
  assert.ok(visits.some(x=>x.evidence==='estimated'));
  assert.ok(visits.every(x=>Number.isFinite(x.timestamp)));
});

test('large elapsed gaps and paused segments do not get connected', () => {
  const {a,b,dist}=adjacentTestPair();
  const gap=traceRouteCoverage([sample(...a,1000),sample(...b,50000)]);
  assert.equal(new Set(gap.map(x=>x.cellId)).size,2);
  const paused=traceRouteCoverage([sample(...a,1000),sample(...b,20000,1)]);
  assert.equal(new Set(paused.map(x=>x.cellId)).size,2);
  assert.ok(paused[0].component!==paused.at(-1).component);
  assert.ok(dist>0);
});

test('repeated analysis cell set is unique and claim disposition protects owners', () => {
  const p=sample(37.7749,-122.4194,1000);
  const visits=traceRouteCoverage([p,p]);
  assert.equal(uniqueActivityCellVisits([...visits,...visits]).length,1);
  assert.equal(claimDisposition('unclaimed',null,'self'),'claim');
  assert.equal(claimDisposition('player_owned','self','self'),'already_owned');
  assert.equal(claimDisposition('player_owned','other','self'),'contested');
  const beaten=comparePerformance({distanceM:400,durationMs:190000},{distanceM:400,durationMs:200000});
  assert.equal(beaten,true);
  assert.equal(claimDisposition('player_owned','other','self'),'contested'); // challenge eligibility cannot transfer ownership
});

test('similar route with different GPS sampling matches; unrelated route does not', () => {
  const a=[sample(37.7749,-122.4194,1000),sample(37.7752,-122.4190,12000),sample(37.7755,-122.4186,23000)];
  const b=[sample(37.7749,-122.4194,1000),sample(37.77505,-122.4192,6500),sample(37.7752,-122.4190,12000),sample(37.77535,-122.4188,17500),sample(37.7755,-122.4186,23000)];
  assert.equal(compareRoutes(route(a),route(b)).eligible,true);
  const unrelated=[sample(37.7800,-122.4300,1000),sample(37.7803,-122.4296,12000),sample(37.7806,-122.4292,23000)];
  assert.equal(compareRoutes(route(a),route(unrelated)).eligible,false);
  assert.equal(compareRoutes(route(a,'walk'),route(b,'run')).eligible,false);
});

test('performance rule requires strictly faster normalized elapsed time', () => {
  assert.equal(comparePerformance({distanceM:400,durationMs:200000},{distanceM:400,durationMs:220000}),true);
  assert.equal(comparePerformance({distanceM:400,durationMs:220000},{distanceM:400,durationMs:220000}),false);
  assert.equal(comparePerformance({distanceM:0,durationMs:1},{distanceM:400,durationMs:2}),false);
  const short=compareRoutes(route([sample(37.7749,-122.4194,1000),sample(37.7752,-122.4190,12000)],'walk',100,10000),route([sample(37.7749,-122.4194,1000),sample(37.7752,-122.4190,12000)],'walk',100,10000));
  assert.equal(short.routeMatched,true);
  assert.equal(short.eligible,false);
});
