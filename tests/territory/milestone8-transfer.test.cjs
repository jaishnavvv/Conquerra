const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,filename);
const {test}=require('node:test');
const {resolveChallengeInTransaction,OwnershipChangedError}=require('../../src/features/territory/ownershipTransferResolver.ts');

const routePoints=JSON.stringify(Array.from({length:5},(_,i)=>[37.7749+i*.0007,-122.4194,1000+i*10000,5]));
function fixture({outcome='successful',eligible=1,current=true,cells}={}){
 const state={
  challenge:{challenge_id:'challenge-stable',existing_segment_id:'record-old',challenger_activity_id:'activity-new',challenger_segment_id:'record-new',outcome,eligible,resolution_status:'unresolved',activity_type:'walk',distance_m:311,duration_ms:40000,average_pace:128.6,overlap_ratio:1,match_confidence:1},
  segments:new Map([
   ['record-old',{segment_id:'record-old',activity_id:'activity-old',player_id:'player-old',activity_type:'walk',distance_m:311,duration_ms:50000,average_pace:160.8,route_points_json:routePoints,validation_status:'gps_filtered_local',coverage_reliable:1,activity_status:'finished'}],
   ['record-new',{segment_id:'record-new',activity_id:'activity-new',player_id:'player-new',activity_type:'walk',distance_m:311,duration_ms:40000,average_pace:128.6,route_points_json:routePoints,validation_status:'gps_filtered_local',coverage_reliable:1,activity_status:'finished'}],
  ]),
  cells:cells??[{cellId:'cell-a',ownership:'player_owned',ownerId:'player-old'},{cellId:'cell-b',ownership:'player_owned',ownerId:'player-old'}],
  transfers:[],transferCells:[],heads:new Map(),claims:['unchanged claim'],resolved:null,current,
 };
 const tx={
  getChallenge:async()=>state.challenge,
  getSegment:async id=>state.segments.get(id),
  isCurrentRecord:async()=>state.current,
  getRouteCells:async()=>state.cells.map(x=>({...x})),
  transferCell:async(id,oldOwner,newOwner)=>{const cell=state.cells.find(x=>x.cellId===id);if(cell.ownership!=='player_owned'||cell.ownerId!==oldOwner)return 0;cell.ownerId=newOwner;return 1;},
  saveTransfer:async(c,oldOwner,newOwner,ids,at)=>state.transfers.push({id:`territory-transfer-${c.challenge_id}`,challengeId:c.challenge_id,oldOwner,newOwner,cells:[...ids],at}),
  saveTransferCell:async(id,cellId,oldOwner,newOwner)=>state.transferCells.push({id,cellId,oldOwner,newOwner}),
  resolve:async(id,status,at)=>{state.resolved={id,status,at};state.challenge={...state.challenge,resolution_status:status};},
  updateRecordHead:async(oldId,newId)=>{state.heads.set(oldId,newId);state.current=false;},
 };
 return {state,tx};
}
async function withRollback(state,operation){
 const before=structuredClone(state);
 try{return await operation();}catch(error){for(const key of Object.keys(state))delete state[key];Object.assign(state,before);throw error;}
}

test('successful eligible challenge transfers only challenged route cells and updates the current record',async()=>{
 const {state,tx}=fixture();
 const result=await resolveChallengeInTransaction('challenge-stable',tx,1234);
 assert.equal(result.outcome,'transferred');assert.equal(result.transferredCells,2);
 assert.ok(state.cells.every(x=>x.ownerId==='player-new'));
 assert.deepEqual(state.transfers[0].cells,['cell-a','cell-b']);
 assert.equal(state.transferCells.length,2);assert.equal(state.resolved.status,'transferred');
 assert.equal(state.heads.get('record-old'),'record-new');assert.deepEqual(state.claims,['unchanged claim']);
 assert.ok(state.segments.has('record-old')&&state.segments.has('record-new'));
 assert.equal(state.cells.filter(x=>x.ownership==='player_owned'&&x.ownerId==='player-new').length,2);
 assert.equal(state.transfers.filter(x=>x.newOwner==='player-new').length,1);
});

test('failed and ineligible challenges preserve every cell',async()=>{
 for(const options of [{outcome:'unsuccessful',eligible:1},{outcome:'successful',eligible:0}]){
  const {state,tx}=fixture(options);const before=structuredClone(state.cells);
  const result=await resolveChallengeInTransaction('challenge-stable',tx,1234);
  assert.equal(result.outcome,'ineligible');assert.deepEqual(state.cells,before);assert.equal(state.transfers.length,0);
 }
});

test('partial ownership mismatch prevents any transfer',async()=>{
 const {state,tx}=fixture({cells:[{cellId:'cell-a',ownership:'player_owned',ownerId:'player-old'},{cellId:'cell-b',ownership:'unclaimed',ownerId:null}]});
 const result=await resolveChallengeInTransaction('challenge-stable',tx,1234);
 assert.equal(result.outcome,'stale');assert.equal(result.transferredCells,0);
 assert.equal(state.cells[0].ownerId,'player-old');assert.equal(state.cells[1].ownership,'unclaimed');assert.equal(state.transfers.length,0);
});

test('duplicate and stale resolutions cannot transfer again',async()=>{
 const {state,tx}=fixture();
 await resolveChallengeInTransaction('challenge-stable',tx,1234);
 const duplicate=await resolveChallengeInTransaction('challenge-stable',tx,2345);
 assert.equal(duplicate.outcome,'already_resolved');assert.equal(state.transfers.length,1);
 const stale=fixture({current:false});const result=await resolveChallengeInTransaction('challenge-stable',stale.tx,3456);
 assert.equal(result.outcome,'stale');assert.ok(stale.state.cells.every(x=>x.ownerId==='player-old'));
});

test('two successful challenges cannot resolve the same old record twice',async()=>{
 const {state,tx}=fixture();
 await resolveChallengeInTransaction('challenge-one',tx,1234);
 const competing={...tx,getChallenge:async()=>({...state.challenge,challenge_id:'challenge-two',resolution_status:'unresolved'})};
 const second=await resolveChallengeInTransaction('challenge-two',competing,2345);
 assert.equal(second.outcome,'stale');assert.equal(state.transfers.length,1);
 assert.ok(state.cells.every(x=>x.ownerId==='player-new'));
});

test('challenger-owned cells are left in place while still-owned route cells transfer',async()=>{
 const {state,tx}=fixture({cells:[{cellId:'cell-a',ownership:'player_owned',ownerId:'player-old'},{cellId:'cell-b',ownership:'player_owned',ownerId:'player-new'}]});
 const result=await resolveChallengeInTransaction('challenge-stable',tx,1234);
 assert.equal(result.outcome,'transferred');assert.equal(result.transferredCells,1);
 assert.equal(state.cells[0].ownerId,'player-new');assert.equal(state.cells[1].ownerId,'player-new');
 assert.deepEqual(state.transfers[0].cells,['cell-a']);
});

test('database-style failure after one update rolls the whole transaction back',async()=>{
 const {state,tx}=fixture();let updates=0;
 const failing={...tx,transferCell:async(...args)=>{updates++;const changed=await tx.transferCell(...args);if(updates===2)throw new OwnershipChangedError('simulated stale write');return changed;}};
 const before=structuredClone(state);
 await assert.rejects(withRollback(state,()=>resolveChallengeInTransaction('challenge-stable',failing,1234)),OwnershipChangedError);
 assert.deepEqual(state,before);
});
