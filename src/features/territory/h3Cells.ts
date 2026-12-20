import { isValidCell, latLngToCell } from 'h3-js';

import { TERRITORY_H3_RESOLUTION } from './territoryConfig';

export function coordinateToTerritoryCell(latitude: number, longitude: number): string | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  try {
    const cellId = latLngToCell(latitude, longitude, TERRITORY_H3_RESOLUTION);
    return isValidCell(cellId) ? cellId : null;
  } catch {
    return null;
  }
}
