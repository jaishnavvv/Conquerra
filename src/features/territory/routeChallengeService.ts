import { getActivityDatabase, withActivityDatabaseWrite } from '@/features/activity/activityStore';
import { comparePerformance, compareRoutes, type MatchRoute } from './routeMatching';
import type { RouteSample } from './routeCoverage';
import { resolveSuccessfulChallenge } from './territoryTransferService';

type ActivityInfo = { id:string;type:'walk'|'run';status:string;distance_m:number;elapsed_ms:number };
type Point = { latitude:number;longitude:number;timestamp:number;accuracy:number;segment:number;route_visible:number };
type Segment = { segment_id:string;activity_id:string;tracking_segment:number;activity_type:'walk'|'run';distance_m:number;duration_ms:number;average_pace:number|null;route_points_json:string;geometry_version:number;coverage_reliable:number };
export type ChallengeAttempt = { challenge_id:string;activity_type:'walk'|'run';distance_m:number;duration_ms:number;average_pace:number|null;overlap_ratio:number|null;match_confidence:number|null;outcome:'successful'|'unsuccessful'|'ineligible';reason:string;created_at:number;existing_segment_id:string;record_distance_m:number;record_duration_ms:number;record_pace:number|null;eligible:number;resolution_status:string;resolved_at:number|null;transferred_cells:number;challenger_activity_id?:string };

function pointsToSamples(points: Point[]): RouteSample[] { return points.map(p=>({latitude:p.latitude,longitude:p.longitude,timestamp:p.timestamp,accuracy:p.accuracy,trackingSegment:p.segment,routeVisible:p.route_visible===1})); }
function parseGeometry(segment: Segment): RouteSample[] {
  try {
    const rows=JSON.parse(segment.route_points_json) as number[][];
    return rows.map(([latitude,longitude,timestamp,accuracy],index)=>({latitude,longitude,timestamp,accuracy:Number.isFinite(accuracy)?accuracy:10,trackingSegment:index===0?0:0,routeVisible:true}));
  } catch { return []; }
}
function asMatch(segment: Segment, samples: RouteSample[]): MatchRoute { return {segmentId:segment.segment_id,activityType:segment.activity_type,distanceM:segment.distance_m,durationMs:segment.duration_ms,samples,coverageReliable:segment.coverage_reliable===1}; }

/** Calculates local route challenges. This records eligibility only and never changes cell ownership. */
export async function analyzeRouteChallenges(activityId:string):Promise<ChallengeAttempt[]> {
  const database=await getActivityDatabase();
  const activity=await database.getFirstAsync<ActivityInfo>('SELECT id,type,status,distance_m,elapsed_ms FROM activities WHERE id=?',activityId);
  if(!activity || activity.status!=='finished') throw new Error('Only a finished activity can be checked against route records.');
  const pending=await database.getAllAsync<{challenge_id:string}>(`SELECT challenge_id FROM route_challenge_attempts WHERE outcome='successful' AND eligible=1 AND resolution_status='unresolved' ORDER BY created_at`);
  for(const challenge of pending)await resolveSuccessfulChallenge(challenge.challenge_id);
  const pointRows=await database.getAllAsync<Point>('SELECT latitude,longitude,timestamp,accuracy,segment,route_visible FROM activity_points WHERE activity_id=? ORDER BY timestamp,id',activityId);
  const chunks=new Map<number,Point[]>();
  for(const p of pointRows){const a=chunks.get(p.segment)??[];a.push(p);chunks.set(p.segment,a);}
  const challengerSegments=await database.getAllAsync<Segment>('SELECT segment_id,activity_id,tracking_segment,activity_type,distance_m,duration_ms,average_pace,route_points_json,geometry_version,coverage_reliable FROM route_segments WHERE activity_id=? ORDER BY tracking_segment',activityId);
  const records=await database.getAllAsync<Segment>(`SELECT s.segment_id,s.activity_id,s.tracking_segment,s.activity_type,s.distance_m,s.duration_ms,s.average_pace,s.route_points_json,s.geometry_version,s.coverage_reliable FROM route_segments s JOIN activities a ON a.id=s.activity_id WHERE s.activity_id<>? AND a.status='finished' AND s.superseded_by_segment_id IS NULL AND NOT EXISTS(SELECT 1 FROM route_record_heads h WHERE h.route_anchor_segment_id=s.segment_id AND h.current_record_segment_id<>s.segment_id) ORDER BY s.recorded_at`,activityId);
  const results:ChallengeAttempt[]=[];
  const now=Date.now();
  await withActivityDatabaseWrite(async write=>write.withTransactionAsync(async()=>{
    for(const segment of challengerSegments){
      const samples=pointsToSamples(chunks.get(segment.tracking_segment)??[]);
      const challenger=asMatch(segment,samples);
      const candidates:{record:Segment;comparison:ReturnType<typeof compareRoutes>;match:MatchRoute}[]=[];
      for(const record of records){
        if(record.activity_type!==activity.type) continue;
        const matched=asMatch(record,parseGeometry(record));
        const comparison=compareRoutes(challenger,matched);
        if(comparison.routeMatched)candidates.push({record,comparison,match:matched});
      }
      // One activity is judged against the best current eligible record for its matching route.
      candidates.sort((a,b)=>Number(b.comparison.eligible)-Number(a.comparison.eligible)||a.match.durationMs/a.match.distanceM-b.match.durationMs/b.match.distanceM||b.comparison.overlapRatio-a.comparison.overlapRatio);
      const selected=candidates[0];
      if(!selected)continue;
      const {record,comparison,match}=selected;
      const success=comparison.eligible && comparePerformance(challenger,match);
      const outcome=comparison.eligible?(success?'successful':'unsuccessful'):'ineligible';
      const attemptId=`challenge-${segment.segment_id}-${record.segment_id}`;
      await write.runAsync(`INSERT INTO route_challenge_attempts(challenge_id,existing_segment_id,challenger_activity_id,challenger_segment_id,activity_type,distance_m,duration_ms,average_pace,overlap_ratio,match_confidence,outcome,reason,created_at,eligible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(existing_segment_id,challenger_activity_id) DO NOTHING`,attemptId,record.segment_id,activityId,segment.segment_id,activity.type,segment.distance_m,segment.duration_ms,segment.average_pace,comparison.overlapRatio,comparison.confidence,outcome,comparison.eligible?(success?'Beat the eligible local record.':'Did not beat the eligible local record.'):comparison.reason,now,comparison.eligible?1:0);
      const saved=await write.getFirstAsync<ChallengeAttempt>(`SELECT c.*,s.distance_m AS record_distance_m,s.duration_ms AS record_duration_ms,s.average_pace AS record_pace,(SELECT COUNT(*) FROM territory_ownership_transfer_cells x JOIN territory_ownership_transfers t ON t.transfer_id=x.transfer_id WHERE t.challenge_id=c.challenge_id) AS transferred_cells FROM route_challenge_attempts c JOIN route_segments s ON s.segment_id=c.existing_segment_id WHERE c.existing_segment_id=? AND c.challenger_activity_id=?`,record.segment_id,activityId);
      if(saved)results.push(saved);
    }
  }));
  return results;
}

export async function getChallengeHistory(limit=20):Promise<ChallengeAttempt[]> {
  const database=await getActivityDatabase();
  return database.getAllAsync<ChallengeAttempt>(`SELECT c.*,s.distance_m AS record_distance_m,s.duration_ms AS record_duration_ms,s.average_pace AS record_pace,(SELECT COUNT(*) FROM territory_ownership_transfer_cells x JOIN territory_ownership_transfers t ON t.transfer_id=x.transfer_id WHERE t.challenge_id=c.challenge_id) AS transferred_cells FROM route_challenge_attempts c JOIN route_segments s ON s.segment_id=c.existing_segment_id ORDER BY c.created_at DESC LIMIT ?`,limit);
}
