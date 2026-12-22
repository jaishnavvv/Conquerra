import * as Location from 'expo-location';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  ActionButton,
  AppIcon,
  Badge,
  Card,
  EmptyState,
  Header,
  Label,
  Screen,
  SectionTitle,
  SegmentedControl,
  Stat,
  StatusBanner,
} from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale, Typography } from '@/constants/theme';
import { formatDuration, formatPace } from '@/features/activity/activityFormat';
import {
  beginActivity,
  deleteActivitySafely,
  finishActivity,
  getRecentActivities,
  pauseActivity,
  resumeActivity,
  type ActivityRecord,
  type ActivityType,
} from '@/features/activity/activityStore';
import {
  backgroundTrackingAvailable,
  startTracking,
  stopTracking,
} from '@/features/activity/trackingService';
import { useActivitySnapshot } from '@/features/activity/useActivitySnapshot';
import {
  syncFinishedActivityRoutes,
  syncFinishedActivitySummary,
} from '@/features/backend/networkRouteService';
import { queueTerritoryClaims } from '@/features/backend/syncService';
import { getActiveNetworkId } from '@/features/player/localPlayerStore';
import {
  analyzeRouteChallenges,
  getChallengeHistory,
  type ChallengeAttempt,
} from '@/features/territory/routeChallengeService';
import { calculateActivityTerritory } from '@/features/territory/territoryEngine';
import { resolveSuccessfulChallenge } from '@/features/territory/territoryTransferService';

export default function ActivityScreen() {
  const { activity, currentPace, refresh } = useActivitySnapshot();
  const [mode, setMode] = useState<ActivityType>('walk');
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [challengeResults, setChallengeResults] = useState<ChallengeAttempt[]>([]);
  const [history, setHistory] = useState<ActivityRecord[]>([]);

  const refreshHistory = useCallback(async () => {
    setHistory(await getRecentActivities(12));
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory, activity?.status]);

  useEffect(() => {
    if (activity?.status !== 'recording') return undefined;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [activity?.status]);

  const activeElapsed = activity
    ? activity.elapsedMs +
      (activity.status === 'recording' && activity.runningSince
        ? Math.max(0, now - activity.runningSince)
        : 0)
    : 0;

  const start = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setError(
          'Location permission is required to record a route. Enable it in Android app settings and try again.',
        );
        return;
      }
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!servicesEnabled) {
        setError('Turn on device location services to start recording.');
        return;
      }

      const canBackground = await backgroundTrackingAvailable();
      let allowBackground = false;
      if (canBackground) {
        const current = await Location.getBackgroundPermissionsAsync();
        if (current.granted) allowBackground = true;
        else {
          const proceed = await new Promise<boolean>((resolve) =>
            Alert.alert(
              'Allow background location',
              'For a locked-screen activity, Android needs “Allow all the time”. Android may open Settings to change this permission.',
              [
                { text: 'Foreground only', onPress: () => resolve(false) },
                { text: 'Continue', onPress: () => resolve(true) },
              ],
              { cancelable: false },
            ),
          );
          if (proceed) {
            const backgroundPermission = await Location.requestBackgroundPermissionsAsync();
            allowBackground = backgroundPermission.granted;
          }
        }
      }

      const created = await beginActivity(mode);
      let backgroundStarted: boolean;
      try {
        backgroundStarted = await startTracking({ allowBackground });
      } catch (cause) {
        await finishActivity(created.id);
        await stopTracking();
        throw cause;
      }
      if (!backgroundStarted) {
        setNotice(
          canBackground
            ? allowBackground
              ? 'Background service could not start. Recording is foreground only.'
              : 'Background location is not enabled. Recording continues only while Conquerra is open.'
            : 'Background tracking needs an Android build with location services enabled here. Keep Conquerra open while tracking.',
        );
      }
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start location recording.');
    } finally {
      setBusy(false);
    }
  }, [mode, refresh]);

  const pause = useCallback(async () => {
    if (!activity) return;
    setBusy(true);
    try {
      await pauseActivity(activity.id);
      await stopTracking();
      await refresh();
    } catch {
      setError('Could not pause this activity.');
    } finally {
      setBusy(false);
    }
  }, [activity, refresh]);

  const resume = useCallback(async () => {
    if (!activity) return;
    setBusy(true);
    setError('');
    try {
      await resumeActivity(activity.id);
      const backgroundSupported = await backgroundTrackingAvailable();
      const backgroundPermission = backgroundSupported
        ? await Location.getBackgroundPermissionsAsync()
        : null;
      const backgroundStarted = await startTracking({
        allowBackground: !!backgroundPermission?.granted,
      });
      if (!backgroundStarted) {
        setNotice('Foreground recording only. Keep Conquerra open while tracking.');
      }
      await refresh();
    } catch {
      await pauseActivity(activity.id);
      setError('Could not resume location recording. Check your location permission.');
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [activity, refresh]);

  const finish = useCallback(async () => {
    if (!activity) return;
    setBusy(true);
    let saved = false;
    try {
      await finishActivity(activity.id);
      saved = true;
      await stopTracking();
      const syncMessage = await syncFinishedActivitySummary(activity.id);
      setNotice(`Activity saved on this device. ${syncMessage}`);
    } catch {
      setError(saved ? 'Activity saved on this device, but tracking or synchronization could not finish.' : 'Could not save this activity.');
    } finally {
      if (saved) {
        await refresh();
        await refreshHistory().catch((cause) => console.warn('Could not refresh recent activities.', cause));
      }
      setBusy(false);
    }
  }, [activity, refresh, refreshHistory]);

  const analyzeTerritory = useCallback(async () => {
    if (!activity || activity.status !== 'finished') return;
    setBusy(true);
    setError('');
    try {
      const result = await calculateActivityTerritory(activity.id);
      const networkId = await getActiveNetworkId();
      if (networkId && result.newlyClaimedCellIds.length) {
        await queueTerritoryClaims(activity.id, networkId, result.newlyClaimedCellIds);
      }
      const challenges = await analyzeRouteChallenges(activity.id);
      const networkSyncMessage = await syncFinishedActivityRoutes(activity.id);
      let transferred = 0;
      const resolvedChallenges: ChallengeAttempt[] = [];
      for (const challenge of challenges) {
        if (challenge.outcome === 'successful' && challenge.resolution_status === 'unresolved') {
          const transfer = await resolveSuccessfulChallenge(challenge.challenge_id);
          transferred += transfer.transferredCells;
          resolvedChallenges.push({
            ...challenge,
            resolution_status: transfer.outcome,
            transferred_cells: transfer.transferredCells,
            reason: transfer.reason,
          });
        } else {
          resolvedChallenges.push(challenge);
        }
      }
      setChallengeResults(resolvedChallenges);
      setNotice(
        `Claimed ${result.newlyClaimed} new cells · ${result.alreadyOwned} already yours · ${result.contested} contested left unchanged.${challenges.length ? ` ${challenges.length} local route challenge${challenges.length === 1 ? '' : 's'} recorded · ${transferred} cells transferred.` : ' No matching local route record found.'} ${networkSyncMessage}`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not analyze this route.');
    } finally {
      setBusy(false);
    }
  }, [activity]);

  useEffect(() => {
    void getChallengeHistory(5)
      .then(setChallengeResults)
      .catch(() => setChallengeResults([]));
  }, [activity?.id]);

  const isRecording = activity?.status === 'recording';
  const isPaused = activity?.status === 'paused';
  const isFinished = activity?.status === 'finished';
  const isActive = isRecording || isPaused;

  const statusBadge = isRecording
    ? { label: 'RECORDING', color: ConquerraColors.lime }
    : isPaused
      ? { label: 'PAUSED', color: ConquerraColors.warning }
      : isFinished
        ? { label: 'SAVED', color: ConquerraColors.blue }
        : { label: 'READY', color: ConquerraColors.textSecondary };

  return (
    <Screen>
      <Header
        eyebrow="FIELD TELEMETRY"
        title="Activity"
        right={
          <Badge color={statusBadge.color} dot={isRecording || isPaused}>
            {statusBadge.label}
          </Badge>
        }
      />

      {/* Mode Switcher */}
      <SegmentedControl
        options={[
          {
            key: 'walk',
            label: 'Walking',
            icon: { ios: 'figure.walk', android: 'directions_walk', web: 'directions_walk' },
          },
          {
            key: 'run',
            label: 'Running',
            icon: { ios: 'figure.run', android: 'directions_run', web: 'directions_run' },
          },
        ]}
        value={mode}
        onChange={setMode}
        disabled={isActive}
      />

      {/* Hero Telemetry Stage */}
      <Card
        variant="hero"
        style={[
          styles.heroCard,
          isRecording && styles.heroRecording,
          isPaused && styles.heroPaused,
          isFinished && styles.heroFinished,
        ]}>
        <View style={styles.heroTopRow}>
          <Text style={styles.heroEyebrow}>
            {activity
              ? `${activity.type === 'walk' ? 'WALKING' : 'RUNNING'} SESSION`
              : `${mode === 'walk' ? 'WALKING' : 'RUNNING'} · READY`}
          </Text>
          <View style={styles.gpsPill}>
            <View
              style={[
                styles.gpsDot,
                {
                  backgroundColor: isRecording
                    ? ConquerraColors.lime
                    : isPaused
                      ? ConquerraColors.warning
                      : ConquerraColors.textMuted,
                },
              ]}
            />
            <Text style={styles.gpsText}>
              {isRecording ? 'GPS LIVE' : activity ? 'GPS SAVED' : 'GPS READY'}
            </Text>
          </View>
        </View>

        <Text style={[styles.timer, isPaused && styles.timerPaused]}>
          {formatDuration(activeElapsed)}
        </Text>

        <View style={styles.metricsDivider} />

        <View style={styles.metricsRow}>
          <Stat
            value={activity ? `${(activity.distanceM / 1000).toFixed(2)}` : '0.00'}
            label="DISTANCE (KM)"
            accent={isRecording ? ConquerraColors.lime : ConquerraColors.text}
          />
          <Stat
            value={formatPace(currentPace).replace(' /km', '')}
            label="CURRENT /KM"
            accent={ConquerraColors.blue}
          />
          <Stat
            value={activity ? formatPace(activity.averagePace).replace(' /km', '') : '—'}
            label="AVG /KM"
            accent={ConquerraColors.text}
          />
        </View>
      </Card>

      {/* Primary Action Controls */}
      <View style={styles.controls}>
        {!activity || isFinished ? (
          <ActionButton
            title={
              busy
                ? 'Preparing GPS…'
                : mode === 'walk'
                  ? 'Start Walking'
                  : 'Start Running'
            }
            icon={{ ios: 'play.fill', android: 'play_arrow', web: 'play_arrow' }}
            onPress={() => void start()}
            loading={busy}
          />
        ) : (
          <View style={styles.activeControlsRow}>
            {isRecording ? (
              <ActionButton
                title={busy ? 'Saving…' : 'Pause'}
                icon={{ ios: 'pause.fill', android: 'pause', web: 'pause' }}
                onPress={() => void pause()}
                disabled={busy}
                style={styles.controlHalf}
              />
            ) : (
              <ActionButton
                title={busy ? 'Resuming…' : 'Resume'}
                icon={{ ios: 'play.fill', android: 'play_arrow', web: 'play_arrow' }}
                onPress={() => void resume()}
                disabled={busy}
                style={styles.controlHalf}
              />
            )}
            <ActionButton
              title="Finish & Save"
              icon={{ ios: 'stop.fill', android: 'stop', web: 'stop' }}
              variant="secondary"
              onPress={() => void finish()}
              disabled={busy}
              style={styles.controlHalf}
            />
          </View>
        )}

        {isFinished && (
          <View style={styles.claimBanner}>
            <View style={styles.claimHeader}>
              <AppIcon
                name={{ ios: 'hexagon.fill', android: 'hexagon', web: 'hexagon' }}
                size={20}
                color={ConquerraColors.lime}
              />
              <View style={styles.flex}>
                <Text style={styles.claimTitle}>Territory & Route Challenge Ready</Text>
                <Label>
                  Analyze your finished route to claim unclaimed H3 cells or challenge rival
                  records.
                </Label>
              </View>
            </View>
            <ActionButton
              title={busy ? 'Analyzing route…' : 'Claim & Analyze Territory'}
              variant="secondary"
              icon={{ ios: 'flag.checkered', android: 'flag', web: 'flag' }}
              onPress={() => void analyzeTerritory()}
              disabled={busy}
            />
          </View>
        )}

        {!!error && <StatusBanner variant="error" message={error} />}
        {!!notice && <StatusBanner variant="warning" message={notice} />}
        {!notice && !error && (
          <Label style={styles.hintText}>
            GPS points are accuracy-filtered and stored privately on this device.
          </Label>
        )}
      </View>

      {/* Route Challenges */}
      {challengeResults.length > 0 && (
        <View style={styles.sectionBlock}>
          <SectionTitle>Recent Route Challenges</SectionTitle>
          <Card style={styles.listCard}>
            {challengeResults.slice(0, 3).map((item, idx) => {
              const badgeColor =
                item.outcome === 'successful'
                  ? ConquerraColors.lime
                  : item.outcome === 'unsuccessful'
                    ? ConquerraColors.warning
                    : ConquerraColors.textMuted;
              const headline =
                item.outcome === 'successful'
                  ? item.resolution_status === 'transferred'
                    ? `Record beaten · ${item.transferred_cells} cells transferred`
                    : item.resolution_status === 'stale'
                      ? 'Record beaten · transfer blocked'
                      : item.resolution_status === 'no_transfer'
                        ? 'Record beaten · no opponent territory'
                        : 'Record beaten'
                  : item.outcome === 'unsuccessful'
                    ? 'Record held'
                    : 'Ineligible';
              return (
                <View
                  key={item.challenge_id}
                  style={[styles.challengeRow, idx > 0 && styles.rowBorder]}>
                  <View style={styles.flex}>
                    <Text style={styles.rowTitle}>{headline}</Text>
                    <Text style={styles.rowMeta}>
                      Your {formatPace(item.average_pace)} · Record {formatPace(item.record_pace)} ·{' '}
                      {Math.round((item.overlap_ratio ?? 0) * 100)}% overlap
                    </Text>
                    <Text style={styles.rowSub}>{item.reason}</Text>
                  </View>
                  <Badge color={badgeColor}>{item.outcome.toUpperCase()}</Badge>
                </View>
              );
            })}
          </Card>
        </View>
      )}

      {/* Activity History */}
      <View style={styles.sectionBlock}>
        <SectionTitle
          right={
            history.length > 0 ? (
              <Text style={styles.countLabel}>{history.length} saved</Text>
            ) : null
          }>
          Recent Activities
        </SectionTitle>
        <View style={styles.historyList}>
          {history.length === 0 ? (
            <EmptyState
              icon={{ ios: 'figure.run', android: 'directions_run', web: 'directions_run' }}
              title="No recorded activities yet"
              description="Completed walks and runs saved on this device will appear here."
            />
          ) : (
            history.map((item, idx) => (
              <View key={item.id} style={[styles.historyRow, idx > 0 && styles.rowBorder]}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({ pathname: '/activity/[id]', params: { id: item.id } })
                  }
                  style={({ pressed }) => [styles.historyMain, pressed && styles.pressed]}>
                  <View
                    style={[
                      styles.routeColorBar,
                      { backgroundColor: item.routeColor || ConquerraColors.lime },
                    ]}
                  />
                  <View style={styles.flex}>
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {item.name.trim() ||
                        `${item.type === 'walk' ? 'Walking' : 'Running'} · ${new Date(item.startedAt).toLocaleDateString()}`}
                    </Text>
                    <Text style={styles.rowMeta}>
                      {(item.distanceM / 1000).toFixed(2)} km · {formatDuration(item.elapsedMs)} ·{' '}
                      {formatPace(item.averagePace)}
                    </Text>
                  </View>
                  <Badge
                    color={
                      item.status === 'finished' ? ConquerraColors.lime : ConquerraColors.warning
                    }>
                    {item.status.toUpperCase()}
                  </Badge>
                  <AppIcon
                    name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
                    size={18}
                    color={ConquerraColors.textMuted}
                  />
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Delete activity"
                  hitSlop={8}
                  onPress={() =>
                    Alert.alert(
                      'Delete activity?',
                      'This removes its private route and activity details. Activities linked to territory claims, challenge records, transfers, or synchronized routes are protected.',
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () =>
                            void deleteActivitySafely(item.id)
                              .then((result) => {
                                if (result.deleted) {
                                  void refreshHistory();
                                  void refresh();
                                  if (activity?.id === item.id) {
                                    setNotice('Activity deleted from this device.');
                                  }
                                } else {
                                  Alert.alert(
                                    'Activity protected',
                                    result.reason ?? 'This activity cannot be deleted safely.',
                                  );
                                }
                              })
                              .catch((cause) =>
                                Alert.alert(
                                  'Delete failed',
                                  cause instanceof Error ? cause.message : 'Try again.',
                                ),
                              ),
                        },
                      ],
                    )
                  }
                  style={({ pressed }) => [styles.deleteIconBtn, pressed && styles.pressed]}>
                  <AppIcon
                    name={{ ios: 'trash', android: 'delete_outline', web: 'delete_outline' }}
                    size={18}
                    color={ConquerraColors.error}
                  />
                </Pressable>
              </View>
            ))
          )}
        </View>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  heroCard: {
    borderColor: ConquerraColors.border,
    gap: Scale.sm,
  },
  heroRecording: {
    backgroundColor: '#10180F',
    borderColor: ConquerraColors.limeBorder,
  },
  heroPaused: {
    backgroundColor: '#19140E',
    borderColor: ConquerraColors.warningBorder,
  },
  heroFinished: {
    backgroundColor: '#10161F',
    borderColor: ConquerraColors.blueBorder,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heroEyebrow: {
    ...Typography.eyebrow,
    color: ConquerraColors.textSecondary,
  },
  gpsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ConquerraColors.inset,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    borderRadius: Radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  gpsDot: { width: 6, height: 6, borderRadius: 3 },
  gpsText: {
    fontSize: 11,
    fontWeight: '700',
    color: ConquerraColors.textSecondary,
    letterSpacing: 0.6,
  },
  timer: {
    ...Typography.displayHero,
    color: ConquerraColors.text,
    fontVariant: ['tabular-nums'],
    paddingVertical: 2,
  },
  timerPaused: {
    color: ConquerraColors.warning,
  },
  metricsDivider: {
    height: 1,
    backgroundColor: ConquerraColors.borderSubtle,
  },
  metricsRow: {
    flexDirection: 'row',
    gap: Scale.sm,
  },
  controls: {
    gap: Scale.sm,
  },
  activeControlsRow: {
    flexDirection: 'row',
    gap: Scale.sm,
  },
  controlHalf: {
    flex: 1,
  },
  claimBanner: {
    backgroundColor: ConquerraColors.elevated,
    borderRadius: Radii.lg,
    borderWidth: 1,
    borderColor: ConquerraColors.limeBorder,
    padding: Scale.md,
    gap: Scale.sm,
  },
  claimHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Scale.sm,
  },
  claimTitle: {
    color: ConquerraColors.text,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 2,
  },
  hintText: {
    textAlign: 'center',
    fontSize: 12,
    color: ConquerraColors.textMuted,
  },
  sectionBlock: {
    gap: Scale.xs,
  },
  countLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: ConquerraColors.textMuted,
  },
  listCard: {
    paddingVertical: Scale.xs,
    paddingHorizontal: Scale.md,
    gap: 0,
  },
  historyList: {
    backgroundColor: ConquerraColors.surface,
    borderRadius: Radii.lg,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    paddingHorizontal: Scale.md,
  },
  rowBorder: {
    borderTopWidth: 1,
    borderTopColor: ConquerraColors.borderSubtle,
  },
  challengeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
    paddingVertical: Scale.sm,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.xs,
    paddingVertical: Scale.sm,
  },
  historyMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
  },
  routeColorBar: {
    width: 4,
    height: 30,
    borderRadius: 2,
  },
  rowTitle: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  rowMeta: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  rowSub: {
    color: ConquerraColors.textMuted,
    fontSize: 12,
    marginTop: 2,
    lineHeight: 16,
  },
  deleteIconBtn: {
    width: 36,
    height: 36,
    borderRadius: Radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: ConquerraColors.inset,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
  },
  pressed: { opacity: 0.78 },
});
