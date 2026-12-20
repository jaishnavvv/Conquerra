export const ACTIVITY_ROUTE_COLORS=['#B9F36B','#70B8FF','#FF9F5A','#B69AFF','#3ED6C5','#FF7B8B','#F1CE63'] as const;
export function activityDeletionBlockReason(input:{status?:string;claims:number;challenges:number;transfers:number;remoteRoutes:number;routeHeads:number}){
  if(input.status&&input.status!=='finished')return 'Finish the activity before deleting it so live location tracking can stop safely.';
  if(input.claims>0)return 'This activity created territory claims. Deletion is blocked to preserve ownership and claim history.';
  if(input.challenges>0||input.transfers>0)return 'This activity is linked to challenge or transfer history. Deletion is blocked to preserve that evidence.';
  if(input.remoteRoutes>0)return 'This activity has synchronized or pending network route records. Deletion is blocked so shared evidence cannot be orphaned.';
  if(input.routeHeads>0)return 'This activity is a current or historical route record. Deletion is blocked to preserve record history.';
  return null;
}
export function normalizeTerritoryName(name:string){return name.trim().slice(0,48);}
