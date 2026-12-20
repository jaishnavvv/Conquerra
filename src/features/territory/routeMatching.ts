import { ROUTE_MATCH_LIMITS } from './territoryConfig';
import { traceRouteCrossings, uniqueActivityCellVisits, type RouteSample } from './routeCoverage';
import { cellToParent, getResolution } from 'h3-js';

export type MatchRoute = { segmentId: string; activityType: 'walk'|'run'; distanceM: number; durationMs: number; samples: RouteSample[]; coverageReliable?:boolean };
export type RouteMatch = { compatible: boolean; routeMatched:boolean; overlapRatio: number; distanceRatio: number; confidence: number; eligible: boolean; reason: string };

function signature(route: MatchRoute) {
  const visits = traceRouteCrossings(route.samples);
  const unique = uniqueActivityCellVisits(visits);
  const cells = new Set(unique.map((visit) => visit.cellId));
  const edges = new Set<string>();
  for (let i=1;i<visits.length;i++) {
    const a=visits[i-1], b=visits[i];
    if (a.component !== b.component || a.trackingSegment !== b.trackingSegment || a.cellId === b.cellId) continue;
    edges.add([a.cellId,b.cellId].sort().join('|'));
  }
  return { cells, edges };
}
function ratio(a:Set<string>,b:Set<string>) {
  if (!a.size || !b.size) return 0;
  let shared=0; for(const item of a) if(b.has(item)) shared++;
  return shared/(a.size+b.size-shared);
}

/** Sampling-insensitive H3 route overlap, requiring both route cells and adjacent-cell edges. */
export function compareRoutes(challenger: MatchRoute, record: MatchRoute): RouteMatch {
  if (challenger.activityType !== record.activityType) return { compatible:false,routeMatched:false, overlapRatio:0,distanceRatio:0,confidence:0,eligible:false,reason:'Activity types do not match.' };
  const distanceRatio=Math.abs(challenger.distanceM-record.distanceM)/Math.max(challenger.distanceM,record.distanceM);
  const a=signature(challenger), b=signature(record);
  const cellOverlap=ratio(a.cells,b.cells), edgeOverlap=ratio(a.edges,b.edges);
  const overlapRatio=Math.min(cellOverlap,edgeOverlap);
  const routeMatched=distanceRatio<=ROUTE_MATCH_LIMITS.maxDistanceDifferenceRatio && overlapRatio>=ROUTE_MATCH_LIMITS.minOverlapRatio;
  const enoughEvidence=challenger.distanceM>=ROUTE_MATCH_LIMITS.minChallengeDistanceM && record.distanceM>=ROUTE_MATCH_LIMITS.minChallengeDistanceM && challenger.durationMs>=ROUTE_MATCH_LIMITS.minRouteDurationMs && record.durationMs>=ROUTE_MATCH_LIMITS.minRouteDurationMs;
  const reliable=challenger.coverageReliable!==false && record.coverageReliable!==false;
  const eligible=routeMatched && enoughEvidence && reliable;
  const reason=eligible?'Matching route.':routeMatched&&!reliable?'Route matched, but its GPS coverage contains rejected or unreliable gaps.':routeMatched?'Route matched, but its recorded distance or duration is too short.':'Route overlap or distance is outside the match tolerance.';
  return { compatible:true,routeMatched,overlapRatio,distanceRatio,confidence:overlapRatio*(1-distanceRatio),eligible,reason };
}

export function comparePerformance(challenger: Pick<MatchRoute,'distanceM'|'durationMs'>, record: Pick<MatchRoute,'distanceM'|'durationMs'>) {
  if (challenger.distanceM <= 0 || record.distanceM <= 0 || challenger.durationMs <= 0 || record.durationMs <= 0) return false;
  // Normalize elapsed time for small tolerated differences in measured route distance.
  return challenger.durationMs/challenger.distanceM < record.durationMs/record.distanceM;
}

/** Coarse shared-route match used before sending challenge evidence to the backend. */
export function compareNetworkRouteEvidence(challengerType:'walk'|'run',recordType:'walk'|'run',challengerCells:string[],recordCells:string[],challengerDistanceM:number,recordDistanceM:number){
  const activityCompatible=challengerType===recordType;
  const distanceRatio=Math.abs(challengerDistanceM-recordDistanceM)/Math.max(challengerDistanceM,recordDistanceM,1);
  const overlapRatio=(a:Set<string>,b:Set<string>)=>{let shared=0;for(const item of a)if(b.has(item))shared++;return a.size+b.size-shared?shared/(a.size+b.size-shared):0;};
  const resolutions=[...challengerCells,...recordCells].map(cell=>{try{return getResolution(cell);}catch{return -1;}});
  const mixedLegacy=resolutions.includes(10)&&resolutions.includes(11);
  const canonical=(cells:string[])=>{const result:string[]=[];for(const cell of cells){let value=cell;try{if(mixedLegacy&&getResolution(cell)===11)value=cellToParent(cell,10);}catch{/* Keep invalid evidence unmatched as supplied. */}if(result.at(-1)!==value)result.push(value);}return result;};
  const left=canonical(challengerCells),right=canonical(recordCells);
  const a=new Set(left),b=new Set(right),aEdges=new Set<string>(),bEdges=new Set<string>();
  for(let i=1;i<left.length;i++)if(left[i]!==left[i-1])aEdges.add([left[i-1],left[i]].sort().join('|'));
  for(let i=1;i<right.length;i++)if(right[i]!==right[i-1])bEdges.add([right[i-1],right[i]].sort().join('|'));
  const overlap=Math.min(overlapRatio(a,b),overlapRatio(aEdges,bEdges));
  return {activityCompatible,distanceRatio,overlap,matched:activityCompatible&&distanceRatio<=ROUTE_MATCH_LIMITS.maxDistanceDifferenceRatio&&overlap>=ROUTE_MATCH_LIMITS.minOverlapRatio};
}
