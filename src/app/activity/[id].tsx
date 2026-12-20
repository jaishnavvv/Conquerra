import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  ActionButton,
  AppIcon,
  Badge,
  Card,
  Header,
  Label,
  Screen,
  SectionTitle,
  Stat,
  StatusBanner,
} from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale } from '@/constants/theme';
import { formatDuration, formatPace } from '@/features/activity/activityFormat';
import {
  ACTIVITY_ROUTE_COLORS,
  getActivityById,
  getActivityClaimedCellCount,
  getActivityRoutePoints,
  getActivityTerritoryName,
  setActivityColor,
  setActivityName,
  setActivityTerritoryName,
  type ActivityPoint,
  type ActivityRecord,
} from '@/features/activity/activityStore';
import {
  getRemoteChallengeHistory,
  syncActivityMetadata,
} from '@/features/backend/networkRouteService';
import LeafletMap from '@/features/map/LeafletMap';
import type { LeafletMapStatus } from '@/features/map/mapTypes';
import { getChallengeHistory } from '@/features/territory/routeChallengeService';

type RemoteChallenge = {
  challenge_id: string;
  network_id: string;
  outcome: string;
  reason: string;
  overlap_ratio: number;
  transferred_cells: number;
  created_at: number;
};

export default function ActivityDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [record, setRecord] = useState<ActivityRecord | null>(null);
  const [segments, setSegments] = useState<ActivityPoint[][]>([]);
  const [loading, setLoading] = useState(true);
  const [challengeCount, setChallengeCount] = useState(0);
  const [claimedCount, setClaimedCount] = useState(0);
  const [name, setName] = useState('');
  const [territoryName, setTerritoryName] = useState('');
  const [remoteChallenges, setRemoteChallenges] = useState<RemoteChallenge[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    const [activity, route, challenges, cellCount, territoryLabel, remote] = await Promise.all([
      getActivityById(id),
      getActivityRoutePoints(id),
      getChallengeHistory(50),
      getActivityClaimedCellCount(id),
      getActivityTerritoryName(id),
      getRemoteChallengeHistory(id),
    ]);
    setRecord(activity);
    setSegments(route);
    setClaimedCount(cellCount);
    setName(activity?.name ?? '');
    setTerritoryName(territoryLabel);
    setChallengeCount(
      challenges.filter((challenge) => challenge.challenger_activity_id === id).length,
    );
    setRemoteChallenges(remote as RemoteChallenge[]);
  }, [id]);

  useEffect(() => {
    let alive = true;
    void load()
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : 'Could not load this activity.'),
      )
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const save = async (operation: () => Promise<unknown>, success: string) => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await operation();
      const sync = await syncActivityMetadata(id!);
      await load();
      setMessage(`${success} ${sync}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this change.');
    } finally {
      setSaving(false);
    }
  };

  const totalPoints = segments.reduce((n, segment) => n + segment.length, 0);

  return (
    <Screen>
      <Header
        eyebrow="SAVED ROUTE"
        title={
          record?.name ||
          (record
            ? record.type === 'walk'
              ? 'Walking Activity'
              : 'Running Activity'
            : 'Activity Details')
        }
        right={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}>
            <AppIcon
              name={{ ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }}
              size={18}
              color={ConquerraColors.text}
            />
            <Text style={styles.backText}>Back</Text>
          </Pressable>
        }
      />

      {loading ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator color={ConquerraColors.lime} size="large" />
        </View>
      ) : !record ? (
        <Card>
          <Label>That activity is not available in local storage.</Label>
        </Card>
      ) : (
        <>
          <Card variant="elevated" style={styles.statsCard}>
            <Stat
              value={`${(record.distanceM / 1000).toFixed(2)} km`}
              label="DISTANCE"
              accent={ConquerraColors.lime}
            />
            <Stat value={formatDuration(record.elapsedMs)} label="DURATION" />
            <Stat
              value={formatPace(record.averagePace).replace(' /km', '')}
              label="AVG PACE /KM"
              accent={ConquerraColors.blue}
            />
          </Card>

          <View style={styles.mapFrame}>
            <LeafletMap
              location={null}
              headingDegrees={null}
              recenterToken={0}
              routeSegments={segments}
              routeColor={record.routeColor}
              territories={[]}
              onTerritoryPress={() => {}}
              onStatus={(_status: LeafletMapStatus) => {}}
            />
          </View>

          <Label>
            {totalPoints} filtered GPS points across {segments.length} route segment
            {segments.length === 1 ? '' : 's'}. Exact GPS coordinates stay on this device.{' '}
            {challengeCount} local and {remoteChallenges.length} synchronized challenge attempt
            {challengeCount + remoteChallenges.length === 1 ? '' : 's'}.
          </Label>

          {!!message && <StatusBanner variant="success" message={message} />}
          {!!error && <StatusBanner variant="error" message={error} />}

          {/* Setting 1: Activity Name */}
          <Card>
            <SectionTitle>Activity name</SectionTitle>
            <Label>Identifies this recorded walk or run in your activity history.</Label>
            <TextInput
              accessibilityLabel="Activity name"
              value={name}
              onChangeText={setName}
              maxLength={48}
              placeholder="e.g. Evening river walk"
              placeholderTextColor={ConquerraColors.textMuted}
              style={styles.input}
            />
            <ActionButton
              title={saving ? 'Saving…' : 'Save activity name'}
              variant="secondary"
              compact
              disabled={saving}
              onPress={() =>
                void save(() => setActivityName(record.id, name), 'Activity name saved.')
              }
            />
          </Card>

          {/* Setting 2: Route Color */}
          <Card>
            <View style={styles.sectionHeaderRow}>
              <SectionTitle>Route color</SectionTitle>
              <View style={styles.colorPreviewPill}>
                <View style={[styles.colorPreviewDot, { backgroundColor: record.routeColor }]} />
                <Text style={styles.colorPreviewText}>Active</Text>
              </View>
            </View>
            <Label>
              This color controls the route line for this activity on the map, independent of
              territory ownership.
            </Label>
            <View style={styles.colorsRow}>
              {ACTIVITY_ROUTE_COLORS.map((color) => {
                const isSelected = record.routeColor === color;
                return (
                  <Pressable
                    key={color}
                    accessibilityRole="button"
                    accessibilityLabel={`Set route color ${color}`}
                    accessibilityState={{ selected: isSelected }}
                    onPress={() =>
                      void save(() => setActivityColor(record.id, color), 'Route color updated.')
                    }
                    style={({ pressed }) => [
                      styles.swatch,
                      { backgroundColor: color },
                      isSelected && styles.swatchSelected,
                      pressed && styles.pressed,
                    ]}>
                    {isSelected ? (
                      <AppIcon
                        name={{ ios: 'checkmark', android: 'check', web: 'check' }}
                        size={16}
                        color="#090C10"
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </Card>

          {/* Setting 3: Territory Name */}
          <Card>
            <View style={styles.sectionHeaderRow}>
              <SectionTitle>Territory name</SectionTitle>
              {claimedCount > 0 ? (
                <Badge color={ConquerraColors.lime}>{claimedCount} CELLS</Badge>
              ) : null}
            </View>
            {claimedCount === 0 ? (
              <Label>No territory claimed by this activity yet.</Label>
            ) : (
              <>
                <Label>
                  Labels only the {claimedCount} territory cell{claimedCount === 1 ? '' : 's'}{' '}
                  claimed through this activity.
                </Label>
                <TextInput
                  accessibilityLabel="Territory name"
                  value={territoryName}
                  onChangeText={setTerritoryName}
                  maxLength={48}
                  placeholder="e.g. Riverside loop"
                  placeholderTextColor={ConquerraColors.textMuted}
                  style={styles.input}
                />
                <ActionButton
                  title={saving ? 'Saving…' : 'Save territory name'}
                  variant="secondary"
                  compact
                  disabled={saving || !territoryName.trim()}
                  onPress={() =>
                    void save(
                      () => setActivityTerritoryName(record.id, territoryName),
                      'Territory name saved.',
                    )
                  }
                />
              </>
            )}
          </Card>

          {remoteChallenges.length > 0 && (
            <View style={styles.challengesSection}>
              <SectionTitle>Network Challenges</SectionTitle>
              {remoteChallenges.map((challenge) => (
                <Card key={challenge.challenge_id} variant="inset">
                  <View style={styles.challengeHeader}>
                    <Text style={styles.challengeTitle}>Network challenge</Text>
                    <Badge
                      color={
                        challenge.outcome === 'successful'
                          ? ConquerraColors.lime
                          : ConquerraColors.warning
                      }>
                      {challenge.outcome.toUpperCase()}
                    </Badge>
                  </View>
                  <Label>
                    {challenge.reason} · {Math.round(challenge.overlap_ratio * 100)}% overlap
                    {challenge.transferred_cells
                      ? ` · ${challenge.transferred_cells} cells transferred`
                      : ''}
                  </Label>
                </Card>
              ))}
            </View>
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: ConquerraColors.elevated,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    borderRadius: Radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  backText: {
    color: ConquerraColors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  loadingWrap: {
    paddingVertical: Scale.xxl,
    alignItems: 'center',
  },
  statsCard: {
    flexDirection: 'row',
    gap: Scale.sm,
  },
  mapFrame: {
    height: 320,
    overflow: 'hidden',
    borderRadius: Radii.xl,
    borderColor: ConquerraColors.border,
    borderWidth: 1,
    backgroundColor: ConquerraColors.background,
  },
  input: {
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    backgroundColor: ConquerraColors.inset,
    borderRadius: Radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: ConquerraColors.text,
    fontSize: 14,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Scale.xs,
  },
  colorPreviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  colorPreviewDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  colorPreviewText: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  colorsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  swatch: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchSelected: {
    borderWidth: 3,
    borderColor: '#FFFFFF',
  },
  challengesSection: {
    gap: Scale.xs,
  },
  challengeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  challengeTitle: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  pressed: { opacity: 0.78 },
});
