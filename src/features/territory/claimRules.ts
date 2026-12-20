export type ClaimDisposition = 'claim'|'already_owned'|'contested';
/** Keep an existing owner intact; only an unclaimed cell can be claimed locally. */
export function claimDisposition(ownership:string|undefined, ownerId:string|null|undefined, localPlayerId:string):ClaimDisposition {
  if(ownership==='unclaimed') return 'claim';
  if(ownership==='player_owned' && ownerId===localPlayerId) return 'already_owned';
  return 'contested';
}
