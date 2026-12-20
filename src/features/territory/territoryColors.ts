export const LOCAL_TERRITORY_COLOR = '#B9F36B';
export const NETWORK_TERRITORY_COLOR = '#4DA3FF';
export const UNCLAIMED_TERRITORY_COLOR = '#6E8296';

export function territoryOwnershipColor(ownership: 'unclaimed' | 'player_owned' | 'other_player_owned') {
  if (ownership === 'player_owned') return LOCAL_TERRITORY_COLOR;
  if (ownership === 'other_player_owned') return NETWORK_TERRITORY_COLOR;
  return null;
}
