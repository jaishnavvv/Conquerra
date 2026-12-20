import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { AppState } from 'react-native';

import { getActivitySnapshot, recoverInterruptedActivity, type ActivitySnapshot } from './activityStore';
import { recoverTrackingState } from './trackingService';

const empty: ActivitySnapshot = { activity: null, segments: [], currentPace: null, latestLocation: null };

function sameSnapshot(left: ActivitySnapshot, right: ActivitySnapshot) {
  if (left.activity?.id !== right.activity?.id || left.activity?.status !== right.activity?.status || left.activity?.distanceM !== right.activity?.distanceM || left.activity?.elapsedMs !== right.activity?.elapsedMs || left.currentPace !== right.currentPace || left.segments.length !== right.segments.length || left.latestLocation?.latitude !== right.latestLocation?.latitude || left.latestLocation?.longitude !== right.latestLocation?.longitude) return false;
  return left.segments.every((segment, index) => {
    const other = right.segments[index];
    if (!other || segment.length !== other.length) return false;
    const last = segment[segment.length - 1], otherLast = other[other.length - 1];
    return !last || (last.timestamp === otherLast.timestamp && last.latitude === otherLast.latitude && last.longitude === otherLast.longitude);
  });
}

export function useActivitySnapshot() {
  const [snapshot, setSnapshot] = useState<ActivitySnapshot>(empty);
  const refresh = useCallback(async () => {
    try {
      const next = await getActivitySnapshot();
      setSnapshot((current) => sameSnapshot(current, next) ? current : next);
    } catch (error) { console.warn('Could not load saved activity.', error); }
  }, []);

  useFocusEffect(useCallback(() => {
    let active = true;
    const restore = async () => {
      const serviceRunning = await recoverTrackingState();
      if (!serviceRunning) await recoverInterruptedActivity();
      if (active) await refresh();
    };
    void restore();
    const timer = setInterval(() => { if (active && AppState.currentState === 'active') void refresh(); }, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [refresh]));

  return { ...snapshot, refresh };
}
