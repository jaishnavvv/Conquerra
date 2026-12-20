/** Resolution 11 averages about 2,150 m² per cell with roughly 28 m edges. */
export const TERRITORY_H3_RESOLUTION = 11;

export const ROUTE_COVERAGE_LIMITS = {
  maxInterpolationGapMs: 15_000,
  maxInterpolationDistanceM: 120,
  maxInterpolationSpeedMps: 8.5,
  maxInterpolationAccuracyM: 10,
  maxCaptureAccuracyM: 10,
  maxGridDistance: 4,
  minimumStepM: 3,
  maximumNoiseFloorM: 8,
  minimumCrossingLengthM: 4,
} as const;

export const CLOSED_LOOP_LIMITS = {
  minimumPoints: 8,
  minimumPerimeterM: 250,
  minimumAreaM2: 15_000,
  maximumAreaM2: 2_000_000,
  maximumPerimeterM: 5_000,
  maximumClosureM: 12,
  maximumClosureAccuracyRatio: 1.25,
  maximumCells: 2_000,
} as const;

export const ROUTE_MATCH_LIMITS = {
  minChallengeDistanceM: 300,
  minRouteDurationMs: 30_000,
  maxDistanceDifferenceRatio: 0.15,
  minOverlapRatio: 0.7,
} as const;
