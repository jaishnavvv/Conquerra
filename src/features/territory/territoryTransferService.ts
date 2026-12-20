import { getActivityDatabase, withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { notifyTerritoryCellsChanged } from './territoryEvents';
import { resolveChallengeInTransaction, OwnershipChangedError, type TransferTx, type TransferOutcome, type TransferChallengeRow, type TransferSegmentRow, type TransferResult } from './ownershipTransferResolver';
import type { TransferCellState } from './ownershipTransferRules';
export type { TransferOutcome,TransferResult } from './ownershipTransferResolver';

class SQLiteTransferTx implements TransferTx{
  constructor(private readonly database:Awaited<ReturnType<typeof getActivityDatabase>>){}
  getChallenge(id:string){return this.database.getFirstAsync<TransferChallengeRow>('SELECT challenge_id,existing_segment_id,challenger_activity_id,challenger_segment_id,outcome,eligible,resolution_status,activity_type,distance_m,duration_ms,average_pace,overlap_ratio,match_confidence FROM route_challenge_attempts WHERE challenge_id=?',id);}
  getSegment(id:string){return this.database.getFirstAsync<TransferSegmentRow>(`SELECT s.segment_id,s.activity_id,s.player_id,s.activity_type,s.distance_m,s.duration_ms,s.average_pace,s.route_points_json,s.validation_status,s.coverage_reliable,a.status AS activity_status FROM route_segments s JOIN activities a ON a.id=s.activity_id WHERE s.segment_id=?`,id);}
  async isCurrentRecord(id:string){const row=await this.database.getFirstAsync<{current:string|null;anchor:string|null;superseded:string|null}>(`SELECT (SELECT current_record_segment_id FROM route_record_heads WHERE current_record_segment_id=?) AS current,(SELECT current_record_segment_id FROM route_record_heads WHERE route_anchor_segment_id=?) AS anchor,(SELECT superseded_by_segment_id FROM route_segments WHERE segment_id=?) AS superseded`,id,id,id);return (row?.anchor===null||row?.anchor===undefined||row.anchor===id)&&row?.superseded===null;}
  getRouteCells(id:string){return this.database.getAllAsync<TransferCellState>(`WITH source_cells(cell_id,sequence) AS (SELECT cell_id,sequence FROM route_segment_claim_cells WHERE segment_id=? UNION ALL SELECT r.cell_id,r.sequence FROM route_segment_cells r WHERE r.segment_id=? AND NOT EXISTS(SELECT 1 FROM route_segment_claim_cells x WHERE x.segment_id=r.segment_id)), expanded(cell_id) AS (SELECT c.cell_id FROM source_cells r JOIN territory_cells source ON source.cell_id=r.cell_id JOIN territory_cells c ON c.cell_id=r.cell_id WHERE source.resolution=11 OR NOT EXISTS(SELECT 1 FROM territory_cell_lineage l WHERE l.parent_cell_id=r.cell_id) UNION SELECT c.cell_id FROM source_cells r JOIN territory_cell_lineage l ON l.parent_cell_id=r.cell_id JOIN territory_cells c ON c.cell_id=l.child_cell_id) SELECT c.cell_id AS cellId,c.ownership,c.owner_id AS ownerId FROM expanded e JOIN territory_cells c ON c.cell_id=e.cell_id ORDER BY c.cell_id`,id,id);}
  async transferCell(cellId:string,previousOwnerId:string,newOwnerId:string,updatedAt:number){const r=await this.database.runAsync(`UPDATE territory_cells SET owner_id=?,updated_at=? WHERE cell_id=? AND ownership='player_owned' AND owner_id=?`,newOwnerId,updatedAt,cellId,previousOwnerId);return r.changes;}
  async saveTransfer(challenge:TransferChallengeRow,previousOwnerId:string,newOwnerId:string,cells:string[],at:number){
    if(!cells.length)throw new Error('Cannot create an empty territory transfer.');
    await this.database.runAsync(`INSERT INTO territory_ownership_transfers(transfer_id,challenge_id,previous_owner_id,new_owner_id,record_segment_id,evidence_status,created_at) VALUES(?,?,?,?,?,'gps_filtered_local',?)`, `territory-transfer-${challenge.challenge_id}`,challenge.challenge_id,previousOwnerId,newOwnerId,challenge.existing_segment_id,at);
  }
  async saveTransferCell(transferId:string,cellId:string,previousOwnerId:string,newOwnerId:string){await this.database.runAsync('INSERT INTO territory_ownership_transfer_cells(transfer_id,cell_id,previous_owner_id,new_owner_id) VALUES(?,?,?,?)',transferId,cellId,previousOwnerId,newOwnerId);}
  async resolve(id:string,status:TransferOutcome,at:number){const r=await this.database.runAsync(`UPDATE route_challenge_attempts SET resolution_status=?,resolved_at=? WHERE challenge_id=? AND resolution_status='unresolved'`,status,at,id);if(r.changes!==1)throw new OwnershipChangedError('Challenge was resolved by another operation.');}
  async updateRecordHead(previousRecordId:string,newRecordId:string,at:number){
    const old=await this.database.runAsync('UPDATE route_segments SET superseded_by_segment_id=? WHERE segment_id=? AND superseded_by_segment_id IS NULL',newRecordId,previousRecordId);
    if(old.changes!==1)throw new OwnershipChangedError('The route record has already been superseded.');
    await this.database.runAsync('UPDATE route_segments SET superseded_by_segment_id=NULL WHERE segment_id=?',newRecordId);
    const updated=await this.database.runAsync('UPDATE route_record_heads SET current_record_segment_id=?,updated_at=? WHERE current_record_segment_id=?',newRecordId,at,previousRecordId);
    if(updated.changes===0)await this.database.runAsync('INSERT INTO route_record_heads(route_anchor_segment_id,current_record_segment_id,updated_at) VALUES(?,?,?) ON CONFLICT(route_anchor_segment_id) DO UPDATE SET current_record_segment_id=excluded.current_record_segment_id,updated_at=excluded.updated_at',previousRecordId,newRecordId,at);
  }
}

export async function resolveSuccessfulChallenge(challengeId:string):Promise<TransferResult>{
  try{
    let result:TransferResult={challengeId,outcome:'ineligible',transferredCells:0,reason:'Transfer did not run.'};
    await withActivityDatabaseWrite(write=>write.withTransactionAsync(async()=>{result=await resolveChallengeInTransaction(challengeId,new SQLiteTransferTx(write),Date.now());}));
    if(result.outcome==='transferred')notifyTerritoryCellsChanged();
    return result;
  }catch(error){
    if(!(error instanceof OwnershipChangedError))throw error;
    const marked=await withActivityDatabaseWrite(write=>write.withTransactionAsync(async()=>{
      const row=await write.getFirstAsync<{resolution_status:string}>('SELECT resolution_status FROM route_challenge_attempts WHERE challenge_id=?',challengeId);
      if(row?.resolution_status==='unresolved')await write.runAsync(`UPDATE route_challenge_attempts SET resolution_status='stale',resolved_at=? WHERE challenge_id=? AND resolution_status='unresolved'`,Date.now(),challengeId);
    }));
    void marked;
    return {challengeId,outcome:'stale',transferredCells:0,reason:'The challenge or cell ownership changed during resolution; the transaction was rolled back.'};
  }
}
