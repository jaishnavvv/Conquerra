import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { getTerritoryCellsForMap, getTerritoryStats, type TerritoryCellView, type TerritoryStats } from './territoryEngine';
import { subscribeTerritoryCells } from './territoryEvents';

export function useTerritoryCells() {
  const [territories, setTerritories] = useState<TerritoryCellView[]>([]);
  const [stats, setStats] = useState<TerritoryStats | null>(null);
  const requestId = useRef(0);
  const refresh = useCallback(async () => {
    const currentRequest = ++requestId.current;
    try {
      const [cells, nextStats] = await Promise.all([getTerritoryCellsForMap(), getTerritoryStats()]);
      if (currentRequest === requestId.current) {
        setTerritories(cells);
        setStats(nextStats);
      }
    }
    catch (error) { console.warn('Could not load territory cells.', error); }
  }, []);

  useFocusEffect(useCallback(() => {
    void refresh();
  }, [refresh]));

  useEffect(() => subscribeTerritoryCells(() => { refresh(); }), [refresh]);
  return { territories, stats, refresh };
}
