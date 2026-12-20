import { cacheNetwork,removeCachedNetwork,markSyncOperation,getPendingSyncOperations,type CachedNetwork,makeUUID,setActiveNetwork } from '@/features/player/localPlayerStore';
import { ensureRemoteIdentity } from './authService';
import { withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { createRemoteNetwork,joinRemoteNetwork,leaveRemoteNetwork,syncActivitySummary,syncActivityTerritoryMetadata,syncClaimCells,syncRouteChallenge } from './backendRepository';
import { isSupabaseConfigured,supabase } from './supabaseClient';
import { publishRemoteRoute } from './backendRepository';
import { markActivitySummarySynced,markRouteSyncFromPayload,persistRemoteChallengeResult,syncFinishedActivityRoutes } from './networkRouteService';

export type SyncSummary={available:boolean;synced:number;pending:number;lastError:string|null};
let syncing:Promise<SyncSummary>|null=null;

export function syncPendingOperations():Promise<SyncSummary>{
  if(syncing)return syncing;
  syncing=runSync().finally(()=>{syncing=null;});return syncing;
}
async function runSync():Promise<SyncSummary>{
  if(!isSupabaseConfigured||!supabase)return {available:false,synced:0,pending:(await getPendingSyncOperations()).length,lastError:null};
  try{await ensureRemoteIdentity();}catch(error){return {available:true,synced:0,pending:(await getPendingSyncOperations()).length,lastError:message(error)};}
  let synced=0,lastError:string|null=null;
  for(const operation of await getPendingSyncOperations()){
    try{
      const payload=JSON.parse(operation.payload_json) as Record<string,unknown>;
      switch(operation.operation_type){
        case 'create_network':{
          const network=await createRemoteNetwork(String(payload.name),String(payload.networkId));await cacheNetwork(network.networkId,network.name,'synced');await setActiveNetwork(network.networkId);break;
        }
        case 'join_network': {const network=await joinRemoteNetwork(String(payload.code),operation.operation_id);await setActiveNetwork(network.networkId);break;}
        case 'leave_network': await leaveRemoteNetwork(String(payload.networkId),operation.operation_id);await removeCachedNetwork(String(payload.networkId));break;
        case 'claim_cells': await syncClaimCells(String(payload.networkId),payload.cells as string[],operation.operation_id,String(payload.activityId));break;
        case 'submit_route_challenge': await syncRouteChallenge(payload as never);break;
        case 'publish_route': await publishRemoteRoute(payload as never);await markRouteSyncFromPayload(payload);break;
        case 'challenge_route': {const result=await syncRouteChallenge(payload as never);await persistRemoteChallengeResult(payload,result);await markRouteSyncFromPayload(payload);break;}
        case 'evaluate_route': {
          await syncFinishedActivityRoutes(String(payload.activityId));
          const db=await import('@/features/activity/activityStore');const store=await db.getActivityDatabase();
          const state=await store.getFirstAsync<{sync_status:string}>(`SELECT sync_status FROM local_network_route_sync WHERE network_id=? AND segment_id=?`,String(payload.networkId),String(payload.segmentId));
          if(state?.sync_status!=='synced')throw new Error('Route evaluation is still pending.');
          break;
        }
        case 'activity_metadata': await syncActivityTerritoryMetadata(payload as never);break;
        case 'sync_activity_summary': await syncActivitySummary(payload as never);await markActivitySummarySynced(payload);break;
        case 'update_profile':{
          const {error}=await supabase.from('player_profiles').upsert({id:(await ensureRemoteIdentity())?.userId,display_name:String(payload.displayName),share_routes:Boolean(payload.shareRoutes)},{onConflict:'id'});if(error)throw error;break;
        }
        default: throw new Error(`Unknown pending sync operation: ${operation.operation_type}`);
      }
      await markSyncOperation(operation.operation_id);synced++;
    }catch(error){lastError=message(error);await markSyncOperation(operation.operation_id,lastError);}
  }
  return {available:true,synced,pending:(await getPendingSyncOperations()).length,lastError};
}
function message(error:unknown){return error instanceof Error?error.message:'Network synchronization failed.';}

export async function queueNetworkCreate(name:string):Promise<CachedNetwork>{
  const networkId=makeUUID();
  const network={networkId,name:name.trim().slice(0,48),syncStatus:'pending' as const,isActive:false,joinedAt:Date.now()};
  const {cacheNetwork:save,enqueueSyncOperation}=await import('@/features/player/localPlayerStore');
  await save(network.networkId,network.name,'pending');await enqueueSyncOperation(`create:${network.networkId}`,'create_network',{networkId:network.networkId,name:network.name});
  return network;
}
export async function queueNetworkJoin(code:string){
  const {enqueueSyncOperation}=await import('@/features/player/localPlayerStore');
  const operationId=makeUUID();
  await enqueueSyncOperation(operationId,'join_network',{code:code.trim()});
}
export async function queueNetworkLeave(networkId:string){
  const operationId=makeUUID(),now=Date.now();
  await withActivityDatabaseWrite(async write=>{
    await write.runAsync(`UPDATE local_network_cache SET sync_status='pending_leave',is_active=0 WHERE network_id=?`,networkId);
    await write.runAsync(`INSERT OR IGNORE INTO sync_outbox(operation_id,operation_type,payload_json,state,attempts,created_at,updated_at) VALUES(?,'leave_network',?,'pending',0,?,?)`,operationId,JSON.stringify({networkId}),now,now);
  });
}
export async function queueTerritoryClaims(activityId:string,networkId:string,cells:string[]){
  const {queueCellClaims}=await import('@/features/player/localPlayerStore');await queueCellClaims(activityId,networkId,cells);
}
