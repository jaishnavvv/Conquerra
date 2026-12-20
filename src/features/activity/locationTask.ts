import * as TaskManager from 'expo-task-manager';
import type * as Location from 'expo-location';

import { appendLocationBatch } from './activityStore';
import { LOCATION_TASK_NAME } from './trackingService';

// Expo requires this task to be defined at module scope and imported by the root layout.
TaskManager.defineTask<{ locations?: Location.LocationObject[] }>(LOCATION_TASK_NAME, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  try {
    await appendLocationBatch(data.locations);
  } catch (cause) {
    console.warn('Conquerra could not save a background location batch.', cause);
  }
});
