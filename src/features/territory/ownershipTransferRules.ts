export type TransferCellState = { cellId:string; ownership:string; ownerId:string|null };
export type TransferPlan = { transferable:string[]; alreadyOwned:string[] };

/** Every challenged route cell must still belong to its recorded owner or the challenger. */
export function planOwnershipTransfer(cells:TransferCellState[], previousOwnerId:string, challengerId:string):TransferPlan|null {
  if(!cells.length || !previousOwnerId || !challengerId) return null;
  const transferable:string[]=[], alreadyOwned:string[]=[];
  for(const cell of cells){
    if(cell.ownership==='player_owned' && cell.ownerId===challengerId) alreadyOwned.push(cell.cellId);
    else if(cell.ownership==='player_owned' && cell.ownerId===previousOwnerId) transferable.push(cell.cellId);
    else return null;
  }
  return {transferable,alreadyOwned};
}
