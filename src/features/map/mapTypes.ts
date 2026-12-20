export type PlayerLocation = {
  latitude: number;
  longitude: number;
};

export type PlayerHeading = number | null;

export type LeafletMapStatus = 'loading' | 'ready' | 'error' | 'tile-error';

export type LeafletMapMessage =
  | { type: 'ready' }
  | { type: 'tilesLoaded' }
  | { type: 'error'; message?: string }
  | { type: 'tileError' }
  | { type: 'territoryTap'; cellId: string }
  | { type: 'userInteraction' };
