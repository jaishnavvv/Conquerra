import { comparePerformance, compareRoutes, type MatchRoute } from './routeMatching';
import { planOwnershipTransfer, type TransferCellState } from './ownershipTransferRules';
import type { RouteSample } from './routeCoverage';

export type TransferOutcome='transferred'|'no_transfer'|'stale'|'ineligible'|'already_resolved';
export type TransferResult={challengeId:string;outcome:TransferOutcome;transferredCells:number;reason:string};
export type TransferChallengeRow={challenge_id:string;existing_segment_id:string;challenger_activity_id:string;challenger_segment_id:string|null;outcome:string;eligible:number;resolution_status:string;activity_type:string;distance_m:number;duration_ms:number;average_pace:number|null;overlap_ratio:number|null;match_confidence:number|null};
export type TransferSegmentRow={segment_id:string;activity_id:string;player_id:string;activity_type:string;distance_m:number;duration_ms:number;average_pace:number|null;route_points_json:string;validation_status:string;coverage_reliable:number;activity_status:string};
export type TransferTx={
  getChallenge(id:string):Promise<TransferChallengeRow|null>;
  getSegment(id:string):Promise<TransferSegmentRow|null>;
  isCurrentRecord(id:string):Promise<boolean>;
  getRouteCells(segmentId:string):Promise<TransferCellState[]>;
  transferCell(cellId:string,previousOwnerId:string,newOwnerId:string,updatedAt:number):Promise<number>;
  saveTransfer(challenge:TransferChallengeRow,previousOwnerId:string,newOwnerId:string,cells:string[],at:number):Promise<void>;
  saveTransferCell(transferId:string,cellId:string,previousOwnerId:string,newOwnerId:string):Promise<void>;
  resolve(challengeId:string,status:TransferOutcome,at:number):Promise<void>;
  updateRecordHead(previousRecordId:string,newRecordId:string,at:number):Promise<void>;
};

export class OwnershipChangedError extends Error {}

function routeSamples(segment:TransferSegmentRow):RouteSample[]{
  try{return (JSON.parse(segment.route_points_json) as number[][]).map(([latitude,longitude,timestamp,accuracy])=>({latitude,longitude,timestamp,accuracy:Number.isFinite(accuracy)?accuracy:10,trackingSegment:0,routeVisible:true}));}
  catch{return [];}
}
function matchSegment(segment:TransferSegmentRow):MatchRoute{return {segmentId:segment.segment_id,activityType:segment.activity_type as 'walk'|'run',distanceM:segment.distance_m,durationMs:segment.duration_ms,samples:routeSamples(segment),coverageReliable:segment.coverage_reliable===1};}

/** Core transaction operation is adapter-driven so ownership rules can be tested without native SQLite. */
export async function resolveChallengeInTransaction(challengeId:string,tx:TransferTx,now:number):Promise<TransferResult>{
  const challenge=await tx.getChallenge(challengeId);
  if(!challenge)return {challengeId,outcome:'ineligible',transferredCells:0,reason:'Challenge record was not found.'};
  if(challenge.resolution_status!=='unresolved')return {challengeId,outcome:'already_resolved',transferredCells:0,reason:`Challenge is already resolved (${challenge.resolution_status}).`};
  if(challenge.outcome!=='successful'||challenge.eligible!==1||!challenge.challenger_segment_id)return {challengeId,outcome:'ineligible',transferredCells:0,reason:'Only successful eligible route challenges can transfer territory.'};

  const previous=await tx.getSegment(challenge.existing_segment_id), challenger=await tx.getSegment(challenge.challenger_segment_id);
  if(!previous||!challenger||challenger.activity_id!==challenge.challenger_activity_id||previous.activity_status!=='finished'||challenger.activity_status!=='finished'||previous.activity_type!==challenger.activity_type||challenge.activity_type!==challenger.activity_type||previous.validation_status!=='gps_filtered_local'||challenger.validation_status!=='gps_filtered_local'||previous.coverage_reliable!==1||challenger.coverage_reliable!==1||!(await tx.isCurrentRecord(previous.segment_id))){
    await tx.resolve(challengeId,'stale',now);
    return {challengeId,outcome:'stale',transferredCells:0,reason:'The challenged record is no longer an eligible current record.'};
  }
  const challengerRoute=matchSegment(challenger), previousRoute=matchSegment(previous);
  const match=compareRoutes(challengerRoute,previousRoute);
  if(!match.eligible||!comparePerformance(challengerRoute,previousRoute)||challenge.distance_m!==challenger.distance_m||challenge.duration_ms!==challenger.duration_ms||Math.abs((challenge.overlap_ratio??-1)-match.overlapRatio)>0.000001||Math.abs((challenge.match_confidence??-1)-match.confidence)>0.000001){
    await tx.resolve(challengeId,'stale',now);
    return {challengeId,outcome:'stale',transferredCells:0,reason:'The stored challenge no longer matches the current route evidence or record.'};
  }

  const oldOwner=previous.player_id,newOwner=challenger.player_id;
  if(oldOwner===newOwner){
    await tx.updateRecordHead(previous.segment_id,challenger.segment_id,now);
    await tx.resolve(challengeId,'no_transfer',now);
    return {challengeId,outcome:'no_transfer',transferredCells:0,reason:'The record improved, but both performances belong to the same local player.'};
  }
  const plan=planOwnershipTransfer(await tx.getRouteCells(previous.segment_id),oldOwner,newOwner);
  if(!plan){
    // The performance is still valid/current; only ownership transfer is stale.
    await tx.updateRecordHead(previous.segment_id,challenger.segment_id,now);
    await tx.resolve(challengeId,'stale',now);
    return {challengeId,outcome:'stale',transferredCells:0,reason:'At least one route cell is no longer owned by the challenged player or challenger; no cells were changed.'};
  }
  if(!plan.transferable.length){
    await tx.updateRecordHead(previous.segment_id,challenger.segment_id,now);
    await tx.resolve(challengeId,'no_transfer',now);
    return {challengeId,outcome:'no_transfer',transferredCells:0,reason:'The challenger already owns every eligible cell on this route.'};
  }
  for(const cellId of plan.transferable){
    if(await tx.transferCell(cellId,oldOwner,newOwner,now)!==1)throw new OwnershipChangedError(`Ownership changed while transferring ${cellId}.`);
  }
  await tx.saveTransfer(challenge,oldOwner,newOwner,plan.transferable,now);
  const transferId=`territory-transfer-${challenge.challenge_id}`;
  for(const cellId of plan.transferable)await tx.saveTransferCell(transferId,cellId,oldOwner,newOwner);
  await tx.updateRecordHead(previous.segment_id,challenger.segment_id,now);
  await tx.resolve(challengeId,'transferred',now);
  return {challengeId,outcome:'transferred',transferredCells:plan.transferable.length,reason:'Eligible route cells transferred to the challenger.'};
}
