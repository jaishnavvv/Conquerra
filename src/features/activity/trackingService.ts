import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

export const LOCATION_TASK_NAME = 'conquerra-activity-location';
let foregroundSubscription: Location.LocationSubscription | null = null;
let starting: Promise<boolean> | null = null;

export async function backgroundTrackingAvailable() {
  return Platform.OS === 'android' && TaskManager.isAvailableAsync ? TaskManager.isAvailableAsync() : false;
}

export async function startTracking(options: { allowBackground?: boolean } = {}): Promise<boolean> {
  if (starting) return starting;
  starting = (async () => {
    const available = options.allowBackground !== false && await backgroundTrackingAvailable();
    if (available) {
      try {
        if (!await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME)) {
          await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, {
            accuracy: Location.Accuracy.High,
            timeInterval: 3000,
            distanceInterval: 3,
            pausesUpdatesAutomatically: false,
            foregroundService: {
              notificationTitle: 'Conquerra activity recording',
              notificationBody: 'Your route is being recorded.',
              notificationColor: '#B9F36B',
              killServiceOnDestroy: false,
            },
          });
        }
        return true;
      } catch (error) {
        console.warn('Background location service could not start; using foreground tracking.', error);
      }
    }
    if (!foregroundSubscription) {
      foregroundSubscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 3 },
        (location) => {
          // The module task persists fixes on native builds. Expo Go uses this foreground-only callback.
          void import('./activityStore').then(({ appendLocationBatch }) => appendLocationBatch([location])).catch((error) => console.warn('Could not save location.', error));
        }
      );
    }
    return false;
  })();
  try { return await starting; } finally { starting = null; }
}

export async function stopTracking(): Promise<void> {
  foregroundSubscription?.remove();
  foregroundSubscription = null;
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME)) await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
  } catch (error) {
    console.warn('Could not stop the location task cleanly.', error);
  }
}

export async function recoverTrackingState(): Promise<boolean> {
  if (foregroundSubscription) return true;
  try {
    return await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
  } catch {
    return false;
  }
}
