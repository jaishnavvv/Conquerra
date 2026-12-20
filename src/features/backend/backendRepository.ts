import { cellArea,cellToParent,getResolution,isValidCell } from 'h3-js';
import * as Linking from 'expo-linking';
import { makeUUID,makeStableLocalId,cacheNetwork,cacheNetworkMembers } from '@/features/player/localPlayerStore';
import { ensureRemoteIdentity } from './authService';
import { supabase } from './supabaseClient';
import { buildNetworkLeaderboard } from './leaderboardModel';
import { expandRemoteTerritoryRows } from './remoteTerritoryCells';
import { selectDefendingRecord } from './defendingRecord';

export type RemoteNetwork={networkId:string;name:string;joinedAt:number};
export type RemoteMember={playerId:string;displayName:string;joinedAt:number;isSelf:boolean;ownedCells:number;ownedAreaM2:number};
export type SharedTerritory={cellId:string;ownerId:string;ownerName:string;territoryName:string|null;areaM2:number;claimedAt:number|null;color:string;defendingRecord:{activityType:'walk'|'run';distanceM:number;durationMs:number;averagePaceMinPerKm:number}|null};
export type SharedTransferHistory={previousOwner:string;newOwner:string;createdAt:number};
export type RankingCategory='territory'|'distance'|'best_route';
export type NetworkRank={playerId:string;displayName:string;score:number;secondary:number|null};
export type RemoteRouteRecord={id:string;ownerId:string;activityType:'walk'|'run';distanceM:number;durationMs:number;routeCells:string[]};
function requireClient(){if(!supabase)throw new Error('Supabase is not configured. Copy .env.example to .env and add the project URL and publishable key.');return supabase;}

export async function createRemoteNetwork(name:string,networkId=makeUUID()):Promise<RemoteNetwork>{
  const client=requireClient();await ensureRemoteIdentity();
  const {data,error}=await client.rpc('create_network',{p_network_id:networkId,p_name:name.trim().slice(0,48)});if(error)throw error;
  const network={networkId:String(data),name:name.trim().slice(0,48),joinedAt:Date.now()};await cacheNetwork(network.networkId,network.name,'synced');return network;
}
export async function joinRemoteNetwork(code:string,operationId=makeStableLocalId('join')):Promise<RemoteNetwork>{
  const client=requireClient();await ensureRemoteIdentity();
  const {data,error}=await client.rpc('join_network',{p_invite_code:code.trim(),p_operation_id:operationId});if(error)throw error;
  const result=data as {network_id:string;name:string};const network={networkId:result.network_id,name:result.name,joinedAt:Date.now()};await cacheNetwork(network.networkId,network.name,'synced');return network;
}
export async function createNetworkInvitation(networkId:string,maxUses=25,expiresDays=30){
  const client=requireClient();await ensureRemoteIdentity();
  const safeMaxUses=Math.max(1,Math.min(100,Math.trunc(maxUses)));
  const safeExpiresDays=Math.max(1,Math.min(90,Math.trunc(expiresDays)));
  const {data,error}=await client.rpc('create_network_invite',{p_network_id:networkId,p_max_uses:safeMaxUses,p_expires_days:safeExpiresDays});if(error)throw error;
  if(typeof data!=='string'||!data.trim())throw new Error('Supabase did not return an invitation code.');
  const code=data.trim();return {code,link:Linking.createURL('/network',{scheme:'conquerra',queryParams:{invite:code}}),expiresAt:Date.now()+safeExpiresDays*86_400_000,maxUses:safeMaxUses};
}
export async function leaveRemoteNetwork(networkId:string,operationId=makeStableLocalId('leave')){
  const client=requireClient();await ensureRemoteIdentity();
  const {error}=await client.rpc('leave_network',{p_network_id:networkId,p_operation_id:operationId});if(error)throw error;
}
export async function listRemoteNetworks():Promise<RemoteNetwork[]>{
  const client=requireClient(),identity=await ensureRemoteIdentity();if(!identity)return [];
  const {data,error}=await client.from('network_members').select('network_id,joined_at,networks(name)').eq('player_id',identity.userId);if(error)throw error;
  const rows=(data??[]) as unknown as {network_id:string;joined_at:string;networks:{name:string}|null}[];
  const networks=rows.flatMap(row=>row.networks?[{networkId:row.network_id,name:row.networks.name,joinedAt:new Date(row.joined_at).getTime()}]:[]);
  for(const n of networks)await cacheNetwork(n.networkId,n.name,'synced');
  return networks;
}
export async function listRemoteMembers(networkId:string):Promise<RemoteMember[]>{
  const client=requireClient(),identity=await ensureRemoteIdentity();
  const {data,error}=await client.from('network_members').select('player_id,joined_at,player_profiles(display_name)').eq('network_id',networkId).order('joined_at');if(error)throw error;
  const rows=(data??[]) as unknown as {player_id:string;joined_at:string;player_profiles:{display_name:string}|null}[];
  const shared=await fetchSharedTerritory(networkId);const members=rows.map(row=>{const owned=shared.filter(cell=>cell.ownerId===row.player_id);return {playerId:row.player_id,displayName:row.player_profiles?.display_name??'Explorer',joinedAt:new Date(row.joined_at).getTime(),isSelf:row.player_id===identity?.userId,ownedCells:owned.length,ownedAreaM2:owned.reduce((sum,cell)=>sum+cell.areaM2,0)};});
  await cacheNetworkMembers(networkId,members);return members;
}
export async function fetchSharedTerritory(networkId:string):Promise<SharedTerritory[]>{
  const client=requireClient();await ensureRemoteIdentity();
  const {data,error}=await client.from('shared_territory_cells').select('cell_id,owner_id,territory_name,claimed_at,claim_activity_id,player_profiles(display_name)').eq('network_id',networkId).not('owner_id','is',null);if(error)throw error;
  const rows=(data??[]) as unknown as {cell_id:string;owner_id:string;territory_name:string|null;claimed_at:string|null;claim_activity_id:string|null;player_profiles:{display_name:string}|null}[];
  const expanded=expandRemoteTerritoryRows(rows);
  const {data:recordData}=await client.from('route_records').select('owner_id,source_activity_id,activity_type,distance_m,duration_ms,route_cells,territory_cells').eq('network_id',networkId).eq('is_current',true);
  const records=(recordData??[]) as unknown as {owner_id:string;source_activity_id:string;activity_type:'walk'|'run';distance_m:number;duration_ms:number;route_cells:string[];territory_cells?:string[]|null}[];
  return expanded.map(({row,cellId,areaM2})=>{
    let parent=cellId;try{if(getResolution(cellId)===11)parent=cellToParent(cellId,10);}catch{/* Keep exact cell comparison. */}
    const defendingRecord=selectDefendingRecord(records.map(item=>({ownerId:item.owner_id,sourceActivityId:item.source_activity_id,activityType:item.activity_type,distanceM:Number(item.distance_m),durationMs:Number(item.duration_ms),territoryCells:item.territory_cells?.length?item.territory_cells:item.route_cells})),row.owner_id,[cellId,parent],row.claim_activity_id);
    return {cellId,ownerId:row.owner_id,ownerName:row.player_profiles?.display_name??'Explorer',territoryName:row.territory_name??null,areaM2,claimedAt:row.claimed_at?new Date(row.claimed_at).getTime():null,color:'#70B8FF',defendingRecord};
  });
}
export async function fetchSharedCellHistory(networkId:string,cellId:string):Promise<SharedTransferHistory[]>{
  const client=requireClient();await ensureRemoteIdentity();
  const historyCellIds=[cellId];try{if(getResolution(cellId)===11)historyCellIds.push(cellToParent(cellId,10));}catch{/* Ignore incompatible historical cells. */}
  const {data,error}=await client.from('territory_transfer_cells').select('previous_owner_id,new_owner_id,territory_transfers(created_at),previous_profile:player_profiles!territory_transfer_cells_previous_owner_id_fkey(display_name),new_profile:player_profiles!territory_transfer_cells_new_owner_id_fkey(display_name)').eq('network_id',networkId).in('cell_id',historyCellIds);
  if(error)throw error;
  const rows=(data??[]) as unknown as {previous_owner_id:string;new_owner_id:string;territory_transfers:{created_at:string}|null;previous_profile:{display_name:string}|null;new_profile:{display_name:string}|null}[];
  return rows.map(row=>({previousOwner:row.previous_profile?.display_name??row.previous_owner_id,newOwner:row.new_profile?.display_name??row.new_owner_id,createdAt:row.territory_transfers?new Date(row.territory_transfers.created_at).getTime():Date.now()})).sort((a,b)=>b.createdAt-a.createdAt);
}
export async function syncClaimCells(networkId:string,cells:string[],operationId:string,activityId:string){const client=requireClient();await ensureRemoteIdentity();const {data,error}=await client.rpc('claim_territory_cells',{p_network_id:networkId,p_cells:cells,p_operation_id:operationId,p_activity_id:activityId});if(error)throw error;return Number(data??0);}
export async function syncActivitySummary(payload:{networkId:string;activityId:string;activityType:'walk'|'run';distanceM:number;durationMs:number;averagePace:number|null;finishedAt:number}){const client=requireClient();await ensureRemoteIdentity();const {error}=await client.rpc('sync_activity_summary',{p_network_id:payload.networkId,p_activity_id:payload.activityId,p_activity_type:payload.activityType,p_distance_m:payload.distanceM,p_duration_ms:payload.durationMs,p_average_pace:payload.averagePace,p_finished_at:new Date(payload.finishedAt).toISOString()});if(error)throw error;}
export async function syncActivityTerritoryMetadata(payload:{networkId:string;activityId:string;activityName:string;territoryName:string;color:string;routeIds:string[]}){const client=requireClient();await ensureRemoteIdentity();const {error}=await client.rpc('set_shared_activity_metadata',{p_network_id:payload.networkId,p_activity_id:payload.activityId,p_activity_name:payload.activityName,p_territory_name:payload.territoryName,p_route_color:payload.color,p_route_ids:payload.routeIds});if(error)throw error;}
export async function listChallengeableRoutes(networkId:string):Promise<RemoteRouteRecord[]>{
  const client=requireClient();await ensureRemoteIdentity();
  const {data,error}=await client.from('route_records').select('id,owner_id,activity_type,distance_m,duration_ms,route_cells').eq('network_id',networkId).eq('is_current',true);
  if(error)throw error;
  return ((data??[]) as {id:string;owner_id:string;activity_type:'walk'|'run';distance_m:number;duration_ms:number;route_cells:string[]}[]).map(row=>({id:row.id,ownerId:row.owner_id,activityType:row.activity_type,distanceM:Number(row.distance_m),durationMs:Number(row.duration_ms),routeCells:row.route_cells}));
}
export async function publishRemoteRoute(payload:{routeId:string;networkId:string;activityId:string;activityType:'walk'|'run';distanceM:number;durationMs:number;routeCells:string[];territoryCells?:string[];routeColor?:string}){
  const client=requireClient();await ensureRemoteIdentity();
  const {error}=await client.rpc('publish_route_record',{p_route_id:payload.routeId,p_network_id:payload.networkId,p_activity_id:payload.activityId,p_activity_type:payload.activityType,p_distance_m:payload.distanceM,p_duration_ms:payload.durationMs,p_route_cells:payload.routeCells,p_territory_cells:payload.territoryCells??payload.routeCells,p_route_color:payload.routeColor??'#B9F36B'});if(error)throw error;
}
export async function syncRouteChallenge(payload:{networkId:string;activityId:string;recordId:string;routeId:string;activityType:'walk'|'run';distanceM:number;durationMs:number;routeCells:string[];territoryCells?:string[];challengeId:string;routeColor?:string}){
  const client=requireClient();await ensureRemoteIdentity();
  const {data,error}=await client.rpc('submit_route_challenge',{p_challenge_id:payload.challengeId,p_record_id:payload.recordId,p_route_id:payload.routeId,p_network_id:payload.networkId,p_activity_id:payload.activityId,p_activity_type:payload.activityType,p_distance_m:payload.distanceM,p_duration_ms:payload.durationMs,p_route_cells:payload.routeCells,p_territory_cells:payload.territoryCells??payload.routeCells,p_route_color:payload.routeColor??'#B9F36B'});if(error)throw error;return data;
}

export async function loadNetworkLeaderboard(networkId:string,category:RankingCategory):Promise<NetworkRank[]>{
  const client=requireClient();await ensureRemoteIdentity();
  const [{data:members,error:membersError},{data:cells,error:cellsError},{data:routes,error:routesError},{data:challenges,error:challengeError},{data:summaries,error:summaryError}]=await Promise.all([
    client.from('network_members').select('player_id,player_profiles(display_name)').eq('network_id',networkId),
    client.from('shared_territory_cells').select('cell_id,owner_id').eq('network_id',networkId).not('owner_id','is',null),
    client.from('route_records').select('id,owner_id,distance_m,duration_ms,is_current,validation_status').eq('network_id',networkId),
    client.from('route_challenges').select('record_id,route_id').eq('network_id',networkId).in('outcome',['successful','unsuccessful']),
    client.from('network_activity_summaries').select('owner_id,distance_m').eq('network_id',networkId),
  ]);
  if(membersError)throw membersError;if(cellsError)throw cellsError;if(routesError)throw routesError;if(challengeError)throw challengeError;if(summaryError)throw summaryError;
  const profiles=(members??[]) as unknown as {player_id:string;player_profiles:{display_name:string}|null}[];
  const territory=expandRemoteTerritoryRows((cells??[]) as unknown as {cell_id:string;owner_id:string}[]).map(({row,cellId,areaM2})=>({cell_id:cellId,owner_id:row.owner_id,area_m2:areaM2}));
  const eligibleIds=new Set(((challenges??[]) as {record_id:string;route_id:string}[]).flatMap(row=>[row.record_id,row.route_id]));
  const performances=((routes??[]) as {id:string;owner_id:string;distance_m:number;duration_ms:number;is_current:boolean;validation_status:string}[]).map(row=>({...row,eligible_matching:eligibleIds.has(row.id)}));
  const activityTotals=(summaries??[]) as {owner_id:string;distance_m:number}[];
  return buildNetworkLeaderboard(profiles,territory,performances,category,activityTotals);
}

export function subscribeToNetwork(networkId:string,onChange:()=>void){
  if(!supabase)return()=>{};
  const channel=supabase.channel(`network:${networkId}`)
    .on('postgres_changes',{event:'*',schema:'public',table:'shared_territory_cells',filter:`network_id=eq.${networkId}`},onChange)
    .on('postgres_changes',{event:'*',schema:'public',table:'territory_transfers',filter:`network_id=eq.${networkId}`},onChange)
    .on('postgres_changes',{event:'*',schema:'public',table:'network_members',filter:`network_id=eq.${networkId}`},onChange)
    .subscribe();
  return()=>{void supabase?.removeChannel(channel);};
}
