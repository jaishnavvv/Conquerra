export type DefendingRecordCandidate = {
  ownerId: string;
  sourceActivityId?: string;
  activityType: 'walk' | 'run';
  distanceM: number;
  durationMs: number;
  territoryCells: string[];
};

export function selectDefendingRecord(candidates: DefendingRecordCandidate[], ownerId: string, equivalentCellIds: string[], activityId?: string | null) {
  const relevant = new Set(equivalentCellIds);
  const record = candidates.find(candidate => candidate.ownerId === ownerId
    && (!activityId || candidate.sourceActivityId === activityId)
    && Number.isFinite(candidate.distanceM) && candidate.distanceM > 0
    && Number.isFinite(candidate.durationMs) && candidate.durationMs > 0
    && candidate.territoryCells.some(cellId => relevant.has(cellId)));
  if (!record) return null;
  return {
    activityType: record.activityType,
    distanceM: record.distanceM,
    durationMs: record.durationMs,
    averagePaceMinPerKm: record.durationMs / 60_000 * 1000 / record.distanceM,
  };
}
