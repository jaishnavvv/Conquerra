import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import {
  ActionButton,
  AppIcon,
  Avatar,
  Badge,
  Card,
  EmptyState,
  Header,
  Label,
  Screen,
  SectionTitle,
  SegmentedControl,
  StatusBanner,
} from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale } from '@/constants/theme';
import {
  loadNetworkLeaderboard,
  type NetworkRank,
  type RankingCategory,
} from '@/features/backend/backendRepository';
import { isSupabaseConfigured } from '@/features/backend/supabaseClient';
import { getActiveNetworkId } from '@/features/player/localPlayerStore';

const categories: { key: RankingCategory; title: string; shortLabel: string }[] = [
  { key: 'territory', title: 'Territory Area', shortLabel: 'Territory' },
  { key: 'distance', title: 'Total Distance', shortLabel: 'Distance' },
  { key: 'best_route', title: 'Best Route Pace', shortLabel: 'Best Pace' },
];

export default function LeaderboardScreen() {
  const [category, setCategory] = useState<RankingCategory>('territory');
  const [rows, setRows] = useState<NetworkRank[]>([]);
  const [network, setNetwork] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const id = await getActiveNetworkId();
      setNetwork(id);
      setRows(id && isSupabaseConfigured ? await loadNetworkLeaderboard(id, category) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Rankings are unavailable.');
    } finally {
      setBusy(false);
    }
  }, [category]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const activeCategory = categories.find((c) => c.key === category) ?? categories[0];

  return (
    <Screen>
      <Header
        eyebrow="NETWORK STANDINGS"
        title="Ranks"
        right={
          <Badge color={network ? ConquerraColors.lime : ConquerraColors.warning} dot>
            {network ? 'LIVE DATA' : 'NO NETWORK'}
          </Badge>
        }
      />

      <SegmentedControl
        options={categories.map((item) => ({ key: item.key, label: item.shortLabel }))}
        value={category}
        onChange={setCategory}
      />

      {error ? (
        <StatusBanner
          variant="error"
          message={error}
          actionLabel="RETRY"
          onAction={() => void load()}
        />
      ) : null}

      <Card variant="elevated" style={styles.boardCard}>
        <SectionTitle
          right={
            rows.length > 0 ? (
              <Text style={styles.memberCount}>
                {rows.length} {rows.length === 1 ? 'member' : 'members'}
              </Text>
            ) : null
          }>
          {activeCategory.title}
        </SectionTitle>
        <Label>Standings reflect verified records from your active network only.</Label>

        {busy ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={ConquerraColors.lime} />
            <Label>Loading network standings…</Label>
          </View>
        ) : !isSupabaseConfigured ? (
          <EmptyState
            icon={{ ios: 'icloud.slash', android: 'cloud_off', web: 'cloud_off' }}
            title="Multiplayer not connected"
            description="Configure Supabase in your environment to view synchronized network standings."
            accent={ConquerraColors.warning}
          />
        ) : !network ? (
          <EmptyState
            icon={{ ios: 'person.3.fill', android: 'groups', web: 'groups' }}
            title="No active network"
            description="Create or join a network to compare territory, distance, and route pace with members."
            actionLabel="Open Network"
            onAction={() => router.push('/network')}
            accent={ConquerraColors.blue}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={{ ios: 'chart.bar.fill', android: 'leaderboard', web: 'leaderboard' }}
            title="No member records yet"
            description="Standings appear once network members record territory, distance, or eligible matching-route pace."
            actionLabel="Record Activity"
            onAction={() => router.push('/activity')}
            accent={ConquerraColors.lime}
          />
        ) : (
          <View style={styles.rowsContainer}>
            {rows.map((row, index) => {
              const isFirst = index === 0;
              const isPodium = index < 3 && rows.length > 1;
              const rankColor = isFirst
                ? ConquerraColors.lime
                : index === 1
                  ? ConquerraColors.text
                  : index === 2
                    ? ConquerraColors.blue
                    : ConquerraColors.textMuted;

              return (
                <View
                  key={row.playerId}
                  style={[
                    styles.rankRow,
                    index > 0 && styles.rowBorder,
                    isFirst && rows.length > 1 && styles.leaderHighlight,
                  ]}>
                  <View
                    style={[
                      styles.rankBadge,
                      isPodium && {
                        backgroundColor: `${rankColor}1A`,
                        borderColor: `${rankColor}55`,
                      },
                    ]}>
                    <Text style={[styles.rankText, { color: rankColor }]}>
                      {String(index + 1).padStart(2, '0')}
                    </Text>
                  </View>

                  <Avatar
                    initials={row.displayName.slice(0, 2).toUpperCase()}
                    size={40}
                    color={isFirst ? ConquerraColors.lime : ConquerraColors.blue}
                  />

                  <View style={styles.flex}>
                    <View style={styles.nameRow}>
                      <Text numberOfLines={1} style={styles.playerName}>
                        {row.displayName}
                      </Text>
                      {isFirst && rows.length > 1 ? (
                        <AppIcon
                          name={{ ios: 'crown.fill', android: 'emoji_events', web: 'emoji_events' }}
                          size={14}
                          color={ConquerraColors.lime}
                        />
                      ) : null}
                    </View>
                    <Text style={styles.playerMeta}>
                      {row.secondary === null
                        ? 'Eligible local route record'
                        : `${row.secondary} ${category === 'territory' ? 'cells' : 'records'}`}
                    </Text>
                  </View>

                  <Text
                    style={[
                      styles.scoreValue,
                      isFirst && { color: ConquerraColors.lime },
                    ]}>
                    {formatScore(row.score, category)}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </Card>

      {rows.length === 1 && network && isSupabaseConfigured ? (
        <Card variant="inset" style={styles.invitePrompt}>
          <View style={styles.invitePromptHeader}>
            <AppIcon
              name={{ ios: 'person.badge.plus', android: 'person_add', web: 'person_add' }}
              size={20}
              color={ConquerraColors.blue}
            />
            <View style={styles.flex}>
              <Text style={styles.invitePromptTitle}>You are the only ranked member</Text>
              <Label>
                Share an invitation code from the Network tab to compete for territory and pace
                records.
              </Label>
            </View>
          </View>
          <ActionButton
            title="Invite Members"
            variant="secondary"
            compact
            icon={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
            onPress={() => router.push('/network')}
          />
        </Card>
      ) : null}

      <Label style={styles.footnote}>
        Performances are locally GPS-filtered evidence and are not independently verified. Precise
        live coordinates are never shared.
      </Label>
    </Screen>
  );
}

function formatScore(value: number, category: RankingCategory) {
  if (category === 'territory') {
    return value >= 1e6 ? `${(value / 1e6).toFixed(2)} km²` : `${Math.round(value).toLocaleString()} m²`;
  }
  if (category === 'distance') {
    return value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${Math.round(value)} m`;
  }
  return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')} /km`;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  boardCard: {
    gap: Scale.sm,
  },
  memberCount: {
    color: ConquerraColors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  loadingWrap: {
    paddingVertical: Scale.lg,
    alignItems: 'center',
    gap: Scale.xs,
  },
  rowsContainer: {
    marginTop: 4,
  },
  rankRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
    paddingVertical: Scale.sm,
    paddingHorizontal: Scale.xs,
  },
  rowBorder: {
    borderTopWidth: 1,
    borderTopColor: ConquerraColors.borderSubtle,
  },
  leaderHighlight: {
    backgroundColor: ConquerraColors.limeTint,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: ConquerraColors.limeBorder,
    marginBottom: 4,
  },
  rankBadge: {
    width: 32,
    height: 32,
    borderRadius: Radii.sm,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankText: {
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  playerName: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  playerMeta: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  scoreValue: {
    color: ConquerraColors.text,
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  invitePrompt: {
    gap: Scale.sm,
    padding: Scale.md,
  },
  invitePromptHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Scale.sm,
  },
  invitePromptTitle: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 2,
  },
  footnote: {
    fontSize: 12,
    color: ConquerraColors.textMuted,
  },
});
