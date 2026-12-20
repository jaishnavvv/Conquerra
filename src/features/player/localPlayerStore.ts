import { cellArea,isValidCell } from 'h3-js';
import { getActivityDatabase,getOrCreateLocalPlayerId,withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { TERRITORY_H3_RESOLUTION } from '@/features/territory/territoryConfig';

export type LocalPlayerProfile={displayName:string;remoteUserId:string|null;shareRoutes:boolean;updatedAt:number};
export type LocalPlayerStats={activityCount:number;distanceM:number;ownedCells:number;ownedAreaM2:number;bestPace:number|null};
export type CachedNetwork={networkId:string;name:string;syncStatus:'pending'|'synced'|'pending_leave';isActive:boolean;joinedAt:number};
export type PendingOperation={operation_id:string;operation_type:string;payload_json:string;attempts:number};

export function makeStableLocalId(prefix:string):string{
  const uuid=globalThis.crypto?.randomUUID?.();
  return uuid??`${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`;
}
export function makeUUID():string{return globalThis.crypto?.randomUUID?.()??'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:(r&3)|8).toString(16);});}

export async function getLocalPlayerProfile():Promise<LocalPlayerProfile>{
  const db=await getActivityDatabase();
  await withActivityDatabaseWrite(async write=>{await write.runAsync(`INSERT OR IGNORE INTO local_player_profile(profile_key,display_name,updated_at) VALUES('self','Explorer',?)`,Date.now());});
  const row=await db.getFirstAsync<{display_name:string;remote_user_id:string|null;share_routes:number;updated_at:number}>(`SELECT display_name,remote_user_id,share_routes,updated_at FROM local_player_profile WHERE profile_key='self'`);
  return {displayName:row?.display_name??'Explorer',remoteUserId:row?.remote_user_id??null,shareRoutes:row?.share_routes===1,updatedAt:row?.updated_at??Date.now()};
}

export async function updateLocalPlayerProfile(patch:{displayName?:string;shareRoutes?:boolean}):Promise<void>{
  const current=await getLocalPlayerProfile();
  const displayName=(patch.displayName??current.displayName).trim().slice(0,32)||'Explorer';
  const shareRoutes=patch.shareRoutes??current.shareRoutes,now=Date.now();
  await withActivityDatabaseWrite(async db=>{
    await db.runAsync(`UPDATE local_player_profile SET display_name=?,share_routes=?,updated_at=? WHERE profile_key='self'`,displayName,shareRoutes?1:0,now);
    await enqueueSyncOperationWithDatabase(db,`profile-${now}-${Math.random().toString(36).slice(2,8)}`,'update_profile',{displayName,shareRoutes});
  });
}

export async function setRemotePlayerId(userId:string){await withActivityDatabaseWrite(async db=>{await db.runAsync(`UPDATE local_player_profile SET remote_user_id=?,updated_at=? WHERE profile_key='self'`,userId,Date.now());});}

export async function getLocalPlayerStats():Promise<LocalPlayerStats>{
  const db=await getActivityDatabase(),playerId=await getOrCreateLocalPlayerId();
  const activity=await db.getFirstAsync<{count:number;distance:number;best:number|null}>(`SELECT COUNT(*) AS count,COALESCE(SUM(distance_m),0) AS distance,MIN(average_pace) AS best FROM activities WHERE status='finished'`);
  const cells=await db.getAllAsync<{cell_id:string;area_m2:number|null}>(`SELECT cell_id,area_m2 FROM territory_cells WHERE resolution=? AND ownership='player_owned' AND owner_id=?`,TERRITORY_H3_RESOLUTION,playerId);
  let area=0;for(const {cell_id,area_m2} of cells){try{if(isValidCell(cell_id))area+=area_m2??cellArea(cell_id,'m2');}catch{}}
  return {activityCount:activity?.count??0,distanceM:activity?.distance??0,ownedCells:cells.length,ownedAreaM2:area,bestPace:activity?.best??null};
}

export async function listCachedNetworks():Promise<CachedNetwork[]>{
  const db=await getActivityDatabase();const rows=await db.getAllAsync<{network_id:string;name:string;sync_status:CachedNetwork['syncStatus'];is_active:number;joined_at:number}>("SELECT network_id,name,sync_status,is_active,joined_at FROM local_network_cache WHERE sync_status<>'pending_leave' ORDER BY joined_at DESC");
  return rows.map(row=>({networkId:row.network_id,name:row.name,syncStatus:row.sync_status,isActive:row.is_active===1,joinedAt:row.joined_at}));
}
export async function getActiveNetworkId(){const db=await getActivityDatabase();return (await db.getFirstAsync<{network_id:string}>('SELECT network_id FROM local_network_cache WHERE is_active=1 AND sync_status=\'synced\' LIMIT 1'))?.network_id??null;}
export async function cacheNetwork(networkId:string,name:string,status:CachedNetwork['syncStatus']='synced'){
  await withActivityDatabaseWrite(async db=>{await db.runAsync('INSERT INTO local_network_cache(network_id,name,sync_status,is_active,joined_at) VALUES(?,?,?,0,?) ON CONFLICT(network_id) DO UPDATE SET name=excluded.name,sync_status=excluded.sync_status',networkId,name,status,Date.now());});
}
export async function removeCachedNetwork(networkId:string){await withActivityDatabaseWrite(async db=>{await db.runAsync('DELETE FROM local_network_cache WHERE network_id=?',networkId);});}
export async function setActiveNetwork(networkId:string|null){await withActivityDatabaseWrite(async db=>{await db.runAsync('UPDATE local_network_cache SET is_active=0');if(networkId)await db.runAsync('UPDATE local_network_cache SET is_active=1 WHERE network_id=? AND sync_status=\'synced\'',networkId);});}
export async function cacheNetworkMembers(networkId:string,members:{playerId:string;displayName:string;joinedAt:number;isSelf?:boolean}[]){
  await withActivityDatabaseWrite(async db=>db.withTransactionAsync(async()=>{await db.runAsync('DELETE FROM local_network_members_cache WHERE network_id=?',networkId);for(const member of members)await db.runAsync('INSERT OR REPLACE INTO local_network_members_cache(network_id,player_id,display_name,joined_at,is_self) VALUES(?,?,?,?,?)',networkId,member.playerId,member.displayName,member.joinedAt,member.isSelf?1:0);}));
}
export async function getCachedNetworkMembers(networkId:string){const db=await getActivityDatabase();return db.getAllAsync<{player_id:string;display_name:string;joined_at:number;is_self:number}>('SELECT player_id,display_name,joined_at,is_self FROM local_network_members_cache WHERE network_id=? ORDER BY joined_at',networkId);}
export async function enqueueSyncOperation(operationId:string,type:string,payload:unknown){await withActivityDatabaseWrite(db=>enqueueSyncOperationWithDatabase(db,operationId,type,payload));}
async function enqueueSyncOperationWithDatabase(db:Awaited<ReturnType<typeof getActivityDatabase>>,operationId:string,type:string,payload:unknown){const now=Date.now();await db.runAsync(`INSERT OR IGNORE INTO sync_outbox(operation_id,operation_type,payload_json,state,attempts,created_at,updated_at) VALUES(?,?,?,'pending',0,?,?)`,operationId,type,JSON.stringify(payload),now,now);}
export async function getPendingSyncOperations(limit=50):Promise<PendingOperation[]>{const db=await getActivityDatabase();return db.getAllAsync<PendingOperation>(`SELECT operation_id,operation_type,payload_json,attempts FROM sync_outbox WHERE state IN ('pending','failed') ORDER BY created_at LIMIT ?`,limit);}
export async function getSyncQueueCounts(){const db=await getActivityDatabase();const rows=await db.getAllAsync<{state:string;count:number}>('SELECT state,COUNT(*) AS count FROM sync_outbox GROUP BY state');return {pending:rows.find(row=>row.state==='pending')?.count??0,failed:rows.find(row=>row.state==='failed')?.count??0};}
export async function markSyncOperation(operationId:string,error?:string){await withActivityDatabaseWrite(async db=>{if(error)await db.runAsync(`UPDATE sync_outbox SET state='failed',attempts=attempts+1,last_error=?,updated_at=? WHERE operation_id=?`,error.slice(0,500),Date.now(),operationId);else await db.runAsync('DELETE FROM sync_outbox WHERE operation_id=?',operationId);});}
export async function queueCellClaims(activityId:string,networkId:string,cells:string[]){if(!cells.length)return;await enqueueSyncOperation(`claim:${networkId}:${activityId}`,'claim_cells',{networkId,activityId,cells});}
