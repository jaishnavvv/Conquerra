import { getActivityDatabase, withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { getActiveNetworkId, getLocalPlayerProfile, makeUUID } from '@/features/player/localPlayerStore';
import { getPendingSyncOperations, enqueueSyncOperation } from '@/features/player/localPlayerStore';
import { isSupabaseConfigured } from './supabaseClient';
import { listChallengeableRoutes, publishRemoteRoute, syncActivitySummary, syncActivityTerritoryMetadata, syncRouteChallenge } from './backendRepository';
import { compareNetworkRouteEvidence } from '@/features/territory/routeMatching';
import { ROUTE_MATCH_LIMITS } from '@/features/territory/territoryConfig';

type SegmentRow={segment_id:string;activity_type:'walk'|'run';distance_m:number;duration_ms:number;coverage_reliable:number;route_color:string};
type RemoteRoute={id:string;ownerId:string;activityType:'walk'|'run';distanceM:number;durationMs:number;routeCells:string[]};
type ChallengeResult={outcome:'successful'|'unsuccessful'|'ineligible';reason:string;overlap?:number;transferred_cells?:number;transfer_id?:string|null};
async function effectiveRouteCells(database:Awaited<ReturnType<typeof getActivityDatabase>>,segmentId:string){const rows=await database.getAllAsync<{cell_id:string}>(`SELECT cell_id FROM (SELECT l.child_cell_id AS cell_id,r.sequence AS sequence FROM route_segment_cells r JOIN territory_cell_lineage l ON l.parent_cell_id=r.cell_id WHERE r.segment_id=? UNION ALL SELECT r.cell_id AS cell_id,r.sequence AS sequence FROM route_segment_cells r JOIN territory_cells c ON c.cell_id=r.cell_id WHERE r.segment_id=? AND (c.resolution=11 OR NOT EXISTS(SELECT 1 FROM territory_cell_lineage l WHERE l.parent_cell_id=r.cell_id))) ORDER BY sequence,cell_id`,segmentId,segmentId);return [...new Set(rows.map(row=>row.cell_id))];}
async function effectiveTerritoryCells(database:Awaited<ReturnType<typeof getActivityDatabase>>,segmentId:string){const captured=await database.getAllAsync<{cell_id:string}>(`SELECT cell_id FROM route_segment_claim_cells WHERE segment_id=? ORDER BY sequence`,segmentId);if(!captured.length)return effectiveRouteCells(database,segmentId);const rows=await database.getAllAsync<{cell_id:string}>(`SELECT cell_id FROM (SELECT l.child_cell_id AS cell_id,r.sequence AS sequence FROM route_segment_claim_cells r JOIN territory_cell_lineage l ON l.parent_cell_id=r.cell_id WHERE r.segment_id=? UNION ALL SELECT r.cell_id AS cell_id,r.sequence AS sequence FROM route_segment_claim_cells r JOIN territory_cells c ON c.cell_id=r.cell_id WHERE r.segment_id=? AND (c.resolution=11 OR NOT EXISTS(SELECT 1 FROM territory_cell_lineage l WHERE l.parent_cell_id=r.cell_id))) ORDER BY sequence,cell_id`,segmentId,segmentId);return [...new Set(rows.map(row=>row.cell_id))];}
export async function persistRemoteChallengeResult(payload:Record<string,unknown>,result:unknown){
 const activityId=payload.activityId,networkId=payload.networkId,recordId=payload.recordId,challengeId=payload.challengeId;if(typeof activityId!=='string'||typeof networkId!=='string'||typeof recordId!=='string'||typeof challengeId!=='string')return;
 const value=result as Partial<ChallengeResult>;const outcome=value?.outcome;if(outcome!=='successful'&&outcome!=='unsuccessful'&&outcome!=='ineligible')throw new Error('The server returned an invalid challenge result.');
 await withActivityDatabaseWrite(write=>write.runAsync(`INSERT INTO network_challenge_history(challenge_id,activity_id,network_id,record_id,outcome,reason,overlap_ratio,transferred_cells,transfer_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(challenge_id) DO UPDATE SET outcome=excluded.outcome,reason=excluded.reason,overlap_ratio=excluded.overlap_ratio,transferred_cells=excluded.transferred_cells,transfer_id=excluded.transfer_id`,challengeId,activityId,networkId,recordId,outcome,value.reason??'',Number(value.overlap??0),Number(value.transferred_cells??0),value.transfer_id??null,Date.now()));
}

export async function getRemoteChallengeHistory(activityId:string){const database=await getActivityDatabase();return database.getAllAsync<{challenge_id:string;network_id:string;outcome:string;reason:string;overlap_ratio:number;transferred_cells:number;created_at:number}>('SELECT challenge_id,network_id,outcome,reason,overlap_ratio,transferred_cells,created_at FROM network_challenge_history WHERE activity_id=? ORDER BY created_at DESC',activityId);}

export async function syncFinishedActivitySummary(activityId:string):Promise<string>{
 const profile=await getLocalPlayerProfile();if(!profile.shareRoutes)return 'Activity statistics remain local because sharing is off.';
 const networkId=await getActiveNetworkId();if(!networkId)return 'No active network; activity statistics remain local.';
 const db=await getActivityDatabase();const activity=await db.getFirstAsync<{type:'walk'|'run';status:string;distance_m:number;elapsed_ms:number;average_pace:number|null;ended_at:number|null}>('SELECT type,status,distance_m,elapsed_ms,average_pace,ended_at FROM activities WHERE id=?',activityId);
 if(!activity||activity.status!=='finished')return 'Only finished activity statistics can sync.';
 const payload={networkId,activityId,activityType:activity.type,distanceM:activity.distance_m,durationMs:activity.elapsed_ms,averagePace:activity.average_pace,finishedAt:activity.ended_at??Date.now()};
 const old=await db.getFirstAsync<{sync_status:string}>('SELECT sync_status FROM local_network_activity_sync WHERE network_id=? AND activity_id=?',networkId,activityId);if(old?.sync_status==='synced')return 'Activity statistics synchronized.';
 await withActivityDatabaseWrite(write=>write.runAsync(`INSERT INTO local_network_activity_sync(network_id,activity_id,sync_status,updated_at) VALUES(?,?,'pending',?) ON CONFLICT(network_id,activity_id) DO UPDATE SET sync_status='pending',updated_at=excluded.updated_at`,networkId,activityId,Date.now()));
 if(!isSupabaseConfigured){await enqueueSyncOperation(`activity-summary:${networkId}:${activityId}`,'sync_activity_summary',payload);return 'Activity statistics queued for synchronization.';}
 try{await syncActivitySummary(payload);await withActivityDatabaseWrite(write=>write.runAsync(`UPDATE local_network_activity_sync SET sync_status='synced',updated_at=? WHERE network_id=? AND activity_id=?`,Date.now(),networkId,activityId));return 'Activity statistics synchronized.';}catch(error){await enqueueSyncOperation(`activity-summary:${networkId}:${activityId}`,'sync_activity_summary',payload);return error instanceof Error?`Activity statistics sync pending: ${error.message}`:'Activity statistics sync pending.';}
}

export async function syncFinishedActivityRoutes(activityId:string):Promise<string>{
 const profile=await getLocalPlayerProfile();if(!profile.shareRoutes)return 'Route sharing is off; this GPS route remains local.';
 const networkId=await getActiveNetworkId();if(!networkId)return 'Join and select a network before sharing route evidence.';
 const summaryMessage=await syncFinishedActivitySummary(activityId);
 const db=await getActivityDatabase();const segments=await db.getAllAsync<SegmentRow>(`SELECT s.segment_id,s.activity_type,s.distance_m,s.duration_ms,s.coverage_reliable,a.route_color FROM route_segments s JOIN activities a ON a.id=s.activity_id WHERE s.activity_id=? AND s.coverage_reliable=1 ORDER BY s.tracking_segment`,activityId);
 if(!segments.length)return `${summaryMessage} No sufficiently reliable route segments are available to share.`;
 try{
  if(!isSupabaseConfigured)throw new Error('Supabase is not configured.');
  const remote=await listChallengeableRoutes(networkId);let attempted=0;const challengeSummary:string[]=[];
  for(const segment of segments){
   const existing=await db.getFirstAsync<{route_id:string;sync_status:string;challenge_id:string|null;record_id:string|null}>(`SELECT route_id,sync_status,challenge_id,record_id FROM local_network_route_sync WHERE network_id=? AND segment_id=?`,networkId,segment.segment_id);
   if(existing?.sync_status==='synced'||existing?.sync_status==='ineligible')continue;
   const cells=await effectiveRouteCells(db,segment.segment_id);
   const territoryCells=await effectiveTerritoryCells(db,segment.segment_id);
   if(cells.length<2||segment.distance_m<ROUTE_MATCH_LIMITS.minChallengeDistanceM||segment.duration_ms<ROUTE_MATCH_LIMITS.minRouteDurationMs)continue;
   const candidates=remote.filter(route=>route.ownerId!==profile.remoteUserId).map(route=>({route,match:compareNetworkRouteEvidence(segment.activity_type,route.activityType,cells,route.routeCells,segment.distance_m,route.distanceM)})).filter(row=>row.match.matched).sort((x,y)=>y.match.overlap-x.match.overlap);
   const routeId=existing?.route_id??makeUUID();const targetRecordId=existing?.record_id??candidates[0]?.route.id??null;const challengeId=existing?.challenge_id??(targetRecordId?makeUUID():null);
   await withActivityDatabaseWrite(write=>write.runAsync(`INSERT INTO local_network_route_sync(network_id,segment_id,route_id,challenge_id,record_id,sync_status,updated_at) VALUES(?,?,?,?,?, 'pending',?) ON CONFLICT(network_id,segment_id) DO UPDATE SET route_id=excluded.route_id,challenge_id=COALESCE(local_network_route_sync.challenge_id,excluded.challenge_id),record_id=COALESCE(local_network_route_sync.record_id,excluded.record_id),sync_status='pending',updated_at=excluded.updated_at`,networkId,segment.segment_id,routeId,challengeId,targetRecordId,Date.now()));
   if(targetRecordId&&challengeId){const payload={networkId,activityId,segmentId:segment.segment_id,recordId:targetRecordId,routeId,activityType:segment.activity_type,distanceM:segment.distance_m,durationMs:segment.duration_ms,routeCells:cells,territoryCells,challengeId,routeColor:segment.route_color};const result=await syncRouteChallenge(payload);await persistRemoteChallengeResult(payload,result);const challenge=result as ChallengeResult;challengeSummary.push(`${challenge.outcome}${challenge.transferred_cells?` · ${challenge.transferred_cells} cells transferred`:''}`);}
   else await publishRemoteRoute({routeId,networkId,activityId,activityType:segment.activity_type,distanceM:segment.distance_m,durationMs:segment.duration_ms,routeCells:cells,territoryCells,routeColor:segment.route_color});
   await withActivityDatabaseWrite(write=>write.runAsync(`UPDATE local_network_route_sync SET sync_status='synced',updated_at=? WHERE network_id=? AND segment_id=?`,Date.now(),networkId,segment.segment_id));attempted++;
  }
  return `${summaryMessage} ${attempted?`${attempted} route segment${attempted===1?'':'s'} synchronized.${challengeSummary.length?` Network challenge: ${challengeSummary.join(', ')}.`:''}`:'No new eligible route segments to synchronize.'}`;
 }catch(error){
  const operations=await getPendingSyncOperations();
  for(const segment of segments){
   let row=await db.getFirstAsync<{route_id:string;challenge_id:string|null;record_id:string|null;sync_status:string}>(`SELECT route_id,challenge_id,record_id,sync_status FROM local_network_route_sync WHERE network_id=? AND segment_id=?`,networkId,segment.segment_id);
   if(!row){row={route_id:makeUUID(),challenge_id:null,record_id:null,sync_status:'pending'};await withActivityDatabaseWrite(write=>write.runAsync(`INSERT OR IGNORE INTO local_network_route_sync(network_id,segment_id,route_id,challenge_id,record_id,sync_status,updated_at) VALUES(?,?,?,NULL,NULL,'pending',?)`,networkId,segment.segment_id,row!.route_id,Date.now()));}
   if(row.sync_status!=='pending')continue;
   const cells=await effectiveRouteCells(db,segment.segment_id);
   const territoryCells=await effectiveTerritoryCells(db,segment.segment_id);
   const remote=await listChallengeableRoutes(networkId).catch(()=>null);
   if(!remote){const operationId=`route:${networkId}:${segment.segment_id}`;if(!operations.some(op=>op.operation_id===operationId))await enqueueSyncOperation(operationId,'evaluate_route',{networkId,activityId,segmentId:segment.segment_id});continue;}
   const matched=remote.filter(route=>route.ownerId!==profile.remoteUserId).map(route=>({route,match:compareNetworkRouteEvidence(segment.activity_type,route.activityType,cells,route.routeCells,segment.distance_m,route.distanceM)})).filter(result=>result.match.matched).sort((a,b)=>b.match.overlap-a.match.overlap)[0];
   const target=row.record_id??matched?.route.id??null;
   const payload=target?{networkId,activityId,segmentId:segment.segment_id,recordId:target,routeId:row.route_id,activityType:segment.activity_type,distanceM:segment.distance_m,durationMs:segment.duration_ms,routeCells:cells,territoryCells,challengeId:row.challenge_id??makeUUID(),routeColor:segment.route_color}:{routeId:row.route_id,networkId,activityId,segmentId:segment.segment_id,activityType:segment.activity_type,distanceM:segment.distance_m,durationMs:segment.duration_ms,routeCells:cells,territoryCells,routeColor:segment.route_color};
   const operationId=`route:${networkId}:${segment.segment_id}`;
   if(!operations.some(op=>op.operation_id===operationId))await enqueueSyncOperation(operationId,matched?'challenge_route':'publish_route',payload);
  }
  return error instanceof Error?`Route sync pending: ${error.message}`:'Route sync pending.';
 }
}

export async function markRouteSyncFromPayload(payload:Record<string,unknown>){const networkId=payload.networkId,segmentId=payload.segmentId;if(typeof networkId!=='string'||typeof segmentId!=='string')return;await withActivityDatabaseWrite(write=>write.runAsync(`UPDATE local_network_route_sync SET sync_status='synced',updated_at=? WHERE network_id=? AND segment_id=?`,Date.now(),networkId,segmentId));}
export async function markActivitySummarySynced(payload:Record<string,unknown>){const networkId=payload.networkId,activityId=payload.activityId;if(typeof networkId!=='string'||typeof activityId!=='string')return;await withActivityDatabaseWrite(write=>write.runAsync(`UPDATE local_network_activity_sync SET sync_status='synced',updated_at=? WHERE network_id=? AND activity_id=?`,Date.now(),networkId,activityId));}

export async function syncActivityMetadata(activityId:string){
 const networkId=await getActiveNetworkId();if(!networkId)return 'Territory metadata is saved locally; select a network to sync it.';
 const db=await getActivityDatabase();const activity=await db.getFirstAsync<{route_color:string;activity_name:string}>('SELECT route_color,activity_name FROM activities WHERE id=?',activityId);const name=await db.getFirstAsync<{name:string}>('SELECT name FROM activity_territory_names WHERE activity_id=?',activityId);
 const rows=await db.getAllAsync<{route_id:string;sync_status:string}>(`SELECT l.route_id,l.sync_status FROM local_network_route_sync l JOIN route_segments r ON r.segment_id=l.segment_id WHERE l.network_id=? AND r.activity_id=?`,networkId,activityId);const routeIds=rows.filter(row=>row.sync_status==='synced').map(row=>row.route_id);
 const payload={networkId,activityId,activityName:activity?.activity_name??'',territoryName:name?.name??'',color:activity?.route_color??'#B9F36B',routeIds};
 if(!isSupabaseConfigured||rows.some(row=>row.sync_status==='pending')){await enqueueSyncOperation(`metadata:${networkId}:${activityId}`,'activity_metadata',payload);return 'Territory metadata saved locally and queued for synchronization.';}
 try{await syncActivityTerritoryMetadata(payload);return 'Territory metadata synchronized.';}catch(error){await enqueueSyncOperation(`metadata:${networkId}:${activityId}`,'activity_metadata',payload);return error instanceof Error?`Metadata sync pending: ${error.message}`:'Metadata sync pending.';}
}
