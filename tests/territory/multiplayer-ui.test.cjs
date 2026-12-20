const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
require.extensions['.ts']=(module,filename)=>{const source=fs.readFileSync(filename,'utf8');module._compile(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true}}).outputText,filename);};
const {test}=require('node:test');
const {territoryOwnershipColor,LOCAL_TERRITORY_COLOR,NETWORK_TERRITORY_COLOR}=require('../../src/features/territory/territoryColors.ts');
const {selectDefendingRecord}=require('../../src/features/backend/defendingRecord.ts');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');

test('territory fill colors encode ownership only and ignore activity route colors',()=>{
  assert.equal(territoryOwnershipColor('player_owned'),LOCAL_TERRITORY_COLOR);
  assert.equal(territoryOwnershipColor('other_player_owned'),NETWORK_TERRITORY_COLOR);
  assert.equal(territoryOwnershipColor('unclaimed'),null);
  const engine=read('src/features/territory/territoryEngine.ts');
  assert.match(engine,/territoryOwnershipColor\(ownership\)/);
  assert.doesNotMatch(engine,/claims\.display_color FROM territory_claims/);
});

test('territory defending pace follows the current owner and current claimed activity after transfer',()=>{
  const records=[
    {ownerId:'former',sourceActivityId:'old-walk',activityType:'walk',distanceM:1000,durationMs:380000,territoryCells:['cell']},
    {ownerId:'current',sourceActivityId:'new-run',activityType:'run',distanceM:1000,durationMs:355000,territoryCells:['cell']},
  ];
  const defending=selectDefendingRecord(records,'current',['cell'],'new-run');
  assert.equal(defending.activityType,'run');
  assert.equal(defending.averagePaceMinPerKm,355/60);
  assert.equal(selectDefendingRecord(records,'current',['cell'],'missing'),null);
  assert.equal(selectDefendingRecord([{...records[1],distanceM:0}],'current',['cell'],'new-run'),null);
});

test('transferred cells are linked to the new current route record and legacy RPC stays disabled',()=>{
  const sql=read('supabase/migrations/202612190003_h3_route_compatibility.sql').toLowerCase();
  assert.match(sql,/claim_activity_id=p_activity_id/);
  assert.match(sql,/update public\.route_records set territory_cells=/);
  assert.match(sql,/revoke all on function public\.submit_route_challenge\([^\n]+text\[\],text\) from public,anon,authenticated/);
  assert.equal(sql.includes('grant execute on function public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text) to authenticated'),false);
  assert.match(sql,/grant execute on function public\.submit_route_challenge\([^\n]+text\[\],text\[\],text\) to authenticated/);
  assert.match(sql,/public\.conquerra_h3_resolution\(c\)=10/);
});

test('invitation code updates when an installed app opens a link into an already-mounted network screen',()=>{
  const screen=read('src/app/network.tsx');
  assert.match(screen,/useLocalSearchParams/);
  assert.match(screen,/useEffect\(\(\)=>\{if\(typeof params\.invite==='string'&&params\.invite\)setCode\(params\.invite\)/);
  assert.match(read('app.json'),/"scheme":\s*"conquerra"/);
  const repo=read('src/features/backend/backendRepository.ts');
  assert.match(repo,/createURL\('\/network',\{scheme:'conquerra',queryParams:\{invite:code\}\}\)/);
  assert.match(screen,/Share\.share\(/);
  assert.match(screen,/Clipboard\.setStringAsync\(current\.code\)/);
  assert.match(screen,/new Date\(invitation\.expiresAt\)\.toLocaleString\(\)/);
});

test('forward invite migration returns existing members before max-use rejection and scopes execution',()=>{
  const sql=read('supabase/migrations/202612200001_existing_member_invite_reuse.sql').toLowerCase();
  assert.ok(sql.indexOf('if exists(select 1 from public.network_members')<sql.indexOf('if inv.expires_at<=now() or inv.use_count>=inv.max_uses'));
  assert.match(sql,/code_hash=encode\(extensions\.digest/);
  assert.match(sql,/for update/);
  assert.match(sql,/prior_type<>'join_network'/);
  assert.match(sql,/revoke all on function public\.join_network\(text,text\) from public,anon/);
  assert.match(sql,/grant execute on function public\.join_network\(text,text\) to authenticated/);
});
