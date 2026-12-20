import { cellArea, isValidCell } from 'h3-js';
import type { NetworkRank, RankingCategory } from './backendRepository';

export type RankingMember={player_id:string;player_profiles:{display_name:string}|null};
export type RankingCell={cell_id:string;owner_id:string;area_m2?:number};
export type RankingRoute={owner_id:string;distance_m:number;duration_ms:number;is_current:boolean;validation_status:string;eligible_matching?:boolean};
export type RankingActivity={owner_id:string;distance_m:number};

export function buildNetworkLeaderboard(members:RankingMember[],territory:RankingCell[],performances:RankingRoute[],category:RankingCategory,activities:RankingActivity[]=[]):NetworkRank[]{
 return members.map(member=>{
  const ownedCells=territory.filter(cell=>cell.owner_id===member.player_id);let area=0;
  for(const row of ownedCells){try{if(isValidCell(row.cell_id))area+=row.area_m2??cellArea(row.cell_id,'m2');}catch{}}
  const routes=performances.filter(route=>route.owner_id===member.player_id);const distance=activities.length?activities.filter(activity=>activity.owner_id===member.player_id).reduce((sum,row)=>sum+Number(row.distance_m),0):routes.reduce((sum,row)=>sum+Number(row.distance_m),0);
  const best=routes.filter(row=>row.is_current&&row.eligible_matching===true&&row.validation_status==='gps_filtered_local'&&row.distance_m>0&&row.duration_ms>0).reduce<number|null>((value,row)=>{const pace=Number(row.duration_ms)/1000/(Number(row.distance_m)/1000);return value===null||pace<value?pace:value;},null);
  return {playerId:member.player_id,displayName:member.player_profiles?.display_name??'Explorer',score:category==='territory'?area:category==='distance'?distance:best??Number.POSITIVE_INFINITY,secondary:category==='territory'?ownedCells.length:category==='distance'?routes.length:null};
 }).filter(row=>Number.isFinite(row.score)).sort((a,b)=>category==='best_route'?a.score-b.score:b.score-a.score);
}
