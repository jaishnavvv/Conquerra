const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
require.extensions['.ts']=(module,filename)=>{const source=fs.readFileSync(filename,'utf8');module._compile(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,filename);};
const {test}=require('node:test');
const h3=require('h3-js');
const {traceRouteCrossings,captureClosedLoopCells,traceRouteCoverage,intersectedCellsBetweenSamples,uniqueActivityCellVisits}=require('../../src/features/territory/routeCoverage.ts');
const {claimDisposition}=require('../../src/features/territory/claimRules.ts');
const {compareNetworkRouteEvidence}=require('../../src/features/territory/routeMatching.ts');
const {expandRemoteTerritoryRows}=require('../../src/features/backend/remoteTerritoryCells.ts');
const root=path.resolve(__dirname,'../..');
const read=(file)=>fs.readFileSync(path.join(root,file),'utf8');
function sample(latitude,longitude,timestamp,trackingSegment=0,accuracy=4,routeVisible=true){return {latitude,longitude,timestamp,accuracy,trackingSegment,routeVisible};}
function straightSamples(lengthM,diagonal=false,accuracy=3){
  const startLat=37.7749,startLon=-122.42,lonMeters=111320*Math.cos(startLat*Math.PI/180),step=20,count=Math.ceil(lengthM/step),result=[];
  for(let i=0;i<=count;i++){const along=Math.min(lengthM,i*step),north=diagonal?along/Math.SQRT2:0,east=diagonal?along/Math.SQRT2:along;result.push(sample(startLat+north/111320,startLon+east/lonMeters,1_000_000+i*5000,0,accuracy));}
  return result;
}
function loopSamples({closed=true,accuracy=4,segments=false,nearClosed=false}={}){
  const baseLat=37.7749,baseLon=-122.42,lonMeters=111320*Math.cos(baseLat*Math.PI/180),side=160;
  const corners=[[0,0],[side,0],[side,side],[0,side],[0,0]],coords=[];
  for(let edge=0;edge<4;edge++){const [n0,e0]=corners[edge],[n1,e1]=corners[edge+1];for(let j=0;j<4;j++){const f=j/4;coords.push([n0+(n1-n0)*f,e0+(e1-e0)*f]);}}
  if(closed)coords.push([0,0]);else coords.push([0,side/4]);
  if(nearClosed)coords[coords.length-1]=[0,15];
  return coords.map(([north,east],index)=>sample(baseLat+north/111320,baseLon+east/lonMeters,2_000_000+index*5000,segments&&index>=8?1:0,accuracy));
}
function exactPathCells(samples){const cells=new Set();for(let i=0;i<samples.length;i++){const cell=h3.latLngToCell(samples[i].latitude,samples[i].longitude,11);cells.add(cell);if(i){for(const hit of intersectedCellsBetweenSamples(samples[i-1],samples[i])??[])cells.add(hit.cellId);}}return cells;}
function sqlParentEquivalent(cell,target){let bits='0000'+cell.split('').map(char=>Number.parseInt(char,16).toString(2).padStart(4,'0')).join('');const resolution=Number.parseInt(bits.slice(8,12),2);if(resolution<=target)return cell;bits=bits.slice(0,8)+target.toString(2).padStart(4,'0')+bits.slice(12);for(let digit=target+1;digit<=15;digit++){const start=19+(digit-1)*3;bits=bits.slice(0,start)+'111'+bits.slice(start+3);}let out='';for(let i=0;i<16;i++)out+=Number.parseInt(bits.slice(i*4,i*4+4),2).toString(16);return out.slice(1);}

test('long horizontal straight route stays on resolution-11 cells intersected by the recorded path',()=>{
  const samples=straightSamples(420),hits=traceRouteCrossings(samples),expected=exactPathCells(samples),ids=new Set(hits.map(hit=>hit.cellId));
  assert.ok(ids.size>=7);
  assert.ok([...ids].every(id=>h3.getResolution(id)===11&&expected.has(id)));
  assert.ok(ids.size<20,'route should remain a narrow trail rather than expanding to neighboring rows');
  assert.equal(captureClosedLoopCells(samples).length,0);
});

test('diagonal straight route does not expand into adjacent cells and a short route stays small',()=>{
  const diagonal=straightSamples(360,true,3),diagonalIds=new Set(traceRouteCrossings(diagonal).map(hit=>hit.cellId)),diagonalExpected=exactPathCells(diagonal);
  assert.ok(diagonalIds.size>=6&&diagonalIds.size<20);
  assert.ok([...diagonalIds].every(id=>diagonalExpected.has(id)));
  const short=straightSamples(22,false,3),shortIds=new Set(traceRouteCoverage(short).map(hit=>hit.cellId));
  assert.ok(shortIds.size<=3,`short route unexpectedly covered ${shortIds.size} cells`);
});

test('validated closed loop captures its enclosed resolution-11 area separately from route crossings',()=>{
  const samples=loopSamples(),line=traceRouteCrossings(samples),inside=captureClosedLoopCells(samples),all=traceRouteCoverage(samples);
  assert.ok(inside.length>=4);
  assert.ok(inside.every(hit=>hit.coverageKind==='enclosed'&&hit.evidence==='estimated'&&h3.getResolution(hit.cellId)===11));
  assert.ok(line.every(hit=>hit.coverageKind==='route'));
  assert.ok(all.length>line.length);
});

test('open and nearly closed routes do not receive polygon fill',()=>{
  assert.equal(captureClosedLoopCells(loopSamples({closed:false})).length,0);
  assert.equal(captureClosedLoopCells(loopSamples({closed:false,nearClosed:true,accuracy:10})).length,0);
});

test('paused segments, rejected GPS gaps, and poor accuracy cannot close a loop',()=>{
  assert.equal(captureClosedLoopCells(loopSamples({segments:true})).length,0);
  const samples=loopSamples();samples[8]=sample(samples[8].latitude,samples[8].longitude,samples[7].timestamp+60_000,0,4);
  assert.equal(captureClosedLoopCells(samples).length,0);
  assert.equal(traceRouteCrossings(straightSamples(300,false,17)).length,0);
});

test('self-intersecting and malformed loop geometry fails closed',()=>{
  const lat=37.7749,lon=-122.42,meterLat=111320,meterLon=meterLat*Math.cos(lat*Math.PI/180),corners=[[0,0],[500,500],[0,450],[450,0],[0,0]],points=[];
  for(let edge=0;edge<corners.length-1;edge++){const [n0,e0]=corners[edge],[n1,e1]=corners[edge+1],length=Math.hypot(n1-n0,e1-e0),steps=Math.ceil(length/25);for(let step=0;step<steps;step++){const ratio=step/steps;points.push([n0+(n1-n0)*ratio,e0+(e1-e0)*ratio]);}}
  points.push(corners[0]);
  const samples=points.map(([north,east],index)=>sample(lat+north/meterLat,lon+east/meterLon,3_000_000+index*5000,0,3));
  assert.equal(captureClosedLoopCells(samples).length,0);
  assert.equal(captureClosedLoopCells([sample(91,0,1),sample(91,0,2)]).length,0);
});

test('duplicate route and enclosed cells stay unique and existing ownership rules remain unchanged',()=>{
  const samples=loopSamples(),coverage=traceRouteCoverage(samples),unique=uniqueActivityCellVisits([...coverage,...coverage]);
  assert.equal(unique.length,new Set(unique.map(item=>item.cellId)).size);
  assert.equal(claimDisposition('unclaimed',null,'local'),'claim');
  assert.equal(claimDisposition('player_owned','local','local'),'already_owned');
  assert.equal(claimDisposition('player_owned','other','local'),'contested');
  const engine=read('src/features/territory/territoryEngine.ts'),matcher=read('src/features/territory/routeMatching.ts'),store=read('src/features/activity/activityStore.ts');
  assert.match(engine,/INSERT INTO route_segment_claim_cells/);
  assert.match(engine,/INSERT INTO route_segment_cells/);
  assert.match(matcher,/traceRouteCrossings/);
  assert.match(store,/coverage_kind IN \('route','enclosed'\)/);
});

test('server route overlap canonicalizes mixed resolution-10 and resolution-11 route cells without rewriting records',()=>{
  const sql=read('supabase/migrations/202612190003_h3_route_compatibility.sql').toLowerCase();
  const parent=h3.latLngToCell(37.7749,-122.4194,10),child=h3.cellToChildren(parent,11)[0];
  assert.equal(h3.cellToParent(child,10),parent);
  assert.equal(sqlParentEquivalent(child,10),parent,'SQL H3 bit truncation matches installed H3 parent output');
  assert.match(sql,/conquerra_h3_parent/);
  assert.match(sql,/create or replace function public\.route_overlap_ratio/);
  assert.match(sql,/route_records add column if not exists territory_cells/);
  assert.match(sql,/new territory claims must use h3 resolution 11/);
  assert.match(sql,/v_scope_cells:=case/);
  assert.match(sql,/p_territory_cells/);
  assert.match(sql,/route_records.*route_cells/s);
  assert.doesNotMatch(sql,/update public\.route_records set route_cells/);
  const center=h3.latLngToCell(37.7749,-122.4194,10),end=h3.gridDisk(center,4).find(cell=>h3.gridDistance(center,cell)===4),oldRoute=h3.gridPathCells(center,end),newRoute=oldRoute.map(cell=>h3.cellToChildren(cell,11)[0]);
  assert.equal(compareNetworkRouteEvidence('walk','walk',newRoute,oldRoute,550,540).matched,true);
});

test('legacy remote parent and explicit child do not double count or hide the child owner',()=>{
  const parent=h3.latLngToCell(37.7749,-122.4194,10),child=h3.cellToChildren(parent,11)[2];
  const expanded=expandRemoteTerritoryRows([{cell_id:parent,owner_id:'legacy-player'},{cell_id:child,owner_id:'new-player'}]);
  assert.equal(new Set(expanded.map(cell=>cell.cellId)).size,expanded.length);
  assert.equal(expanded.length,h3.cellToChildren(parent,11).length);
  assert.equal(expanded.find(cell=>cell.cellId===child).row.owner_id,'new-player');
  assert.ok(Math.abs(expanded.reduce((sum,cell)=>sum+cell.areaM2,0)-h3.cellArea(parent,'m2'))<1e-5);
});
