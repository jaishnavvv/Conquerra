import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import {
  ActionButton,
  AppIcon,
  Avatar,
  Badge,
  Card,
  Header,
  Label,
  Screen,
  SectionTitle,
  Stat,
} from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale } from '@/constants/theme';
import { formatPace } from '@/features/activity/activityFormat';
import { ensureRemoteIdentity } from '@/features/backend/authService';
import { isSupabaseConfigured } from '@/features/backend/supabaseClient';
import { syncPendingOperations } from '@/features/backend/syncService';
import {
  getLocalPlayerProfile,
  getLocalPlayerStats,
  listCachedNetworks,
  updateLocalPlayerProfile,
  type LocalPlayerProfile,
  type LocalPlayerStats,
} from '@/features/player/localPlayerStore';

export default function ProfileScreen() {
  const [profile, setProfile] = useState<LocalPlayerProfile | null>(null);
  const [stats, setStats] = useState<LocalPlayerStats | null>(null);
  const [name, setName] = useState('');
  const [networks, setNetworks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [p, s, n] = await Promise.all([
      getLocalPlayerProfile(),
      getLocalPlayerStats(),
      listCachedNetworks(),
    ]);
    setProfile(p);
    setName(p.displayName);
    setStats(s);
    setNetworks(n.map((x) => x.name));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const save = async () => {
    setBusy(true);
    try {
      await updateLocalPlayerProfile({ displayName: name });
      if (isSupabaseConfigured) {
        await ensureRemoteIdentity();
        await syncPendingOperations();
      }
      await load();
      Alert.alert(
        'Profile saved',
        'Your display name is saved on this device and queued for synchronization.',
      );
    } catch (e) {
      Alert.alert(
        'Could not save profile',
        e instanceof Error ? e.message : 'Try again later.',
      );
    } finally {
      setBusy(false);
    }
  };

  const share = async (value: boolean) => {
    try {
      await updateLocalPlayerProfile({ shareRoutes: value });
      if (isSupabaseConfigured) {
        await ensureRemoteIdentity();
        await syncPendingOperations();
      }
      await load();
    } catch (e) {
      Alert.alert(
        'Privacy setting not synchronized',
        e instanceof Error ? e.message : 'Try again when online.',
      );
    }
  };

  const identity = profile?.remoteUserId
    ? `ID ${profile.remoteUserId.slice(0, 8)} · Authenticated`
    : isSupabaseConfigured
      ? 'Not connected yet'
      : 'Local-only identity';

  return (
    <Screen>
      <Header
        eyebrow="COMMAND CENTRE"
        title="Profile"
        right={
          <Badge
            color={isSupabaseConfigured ? ConquerraColors.lime : ConquerraColors.warning}
            dot>
            {isSupabaseConfigured ? 'ACCOUNT READY' : 'LOCAL PROFILE'}
          </Badge>
        }
      />

      {/* Identity Hero */}
      <Card variant="hero" style={styles.identityCard}>
        <View style={styles.identityRow}>
          <Avatar initials={(name.slice(0, 2) || 'EX').toUpperCase()} size={60} />
          <View style={styles.flex}>
            <Text numberOfLines={1} style={styles.displayName}>
              {profile?.displayName ?? 'Explorer'}
            </Text>
            <Label>{identity}</Label>
          </View>
        </View>

        <View style={styles.fieldGroup}>
          <Text style={styles.fieldLabel}>DISPLAY NAME</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            maxLength={32}
            placeholder="Explorer"
            placeholderTextColor={ConquerraColors.textMuted}
            style={styles.input}
          />
        </View>

        <ActionButton
          title={busy ? 'Saving…' : 'Save Profile'}
          icon={{ ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' }}
          onPress={() => void save()}
          loading={busy}
        />
      </Card>

      {/* Lifetime & Territory Stats */}
      <View style={styles.sectionBlock}>
        <SectionTitle>Career Telemetry</SectionTitle>
        <Card variant="elevated" style={styles.statsCard}>
          <View style={styles.statsRow}>
            <Stat
              value={String(stats?.activityCount ?? 0)}
              label="ACTIVITIES"
              accent={ConquerraColors.text}
            />
            <Stat
              value={`${((stats?.distanceM ?? 0) / 1000).toFixed(1)} km`}
              label="DISTANCE"
              accent={ConquerraColors.blue}
            />
          </View>
          <View style={styles.divider} />
          <View style={styles.statsRow}>
            <Stat
              value={String(stats?.ownedCells ?? 0)}
              label="OWNED CELLS"
              accent={ConquerraColors.lime}
            />
            <Stat
              value={formatArea(stats?.ownedAreaM2 ?? 0)}
              label="OWNED AREA"
              accent={ConquerraColors.lime}
            />
          </View>
          <View style={styles.divider} />
          <View style={styles.paceRow}>
            <Text style={styles.paceLabel}>Best local pace</Text>
            <Text style={styles.paceValue}>{formatPace(stats?.bestPace ?? null)}</Text>
          </View>
        </Card>
      </View>

      {/* Privacy & Data */}
      <View style={styles.sectionBlock}>
        <SectionTitle>Privacy & Data</SectionTitle>
        <Card>
          <View style={styles.privacyRow}>
            <View style={styles.flex}>
              <Text style={styles.settingTitle}>Share routes for challenges</Text>
              <Label>
                Shares coarse H3 route cells and pace performance only with members of your active
                network. Exact GPS coordinates never leave this device.
              </Label>
            </View>
            <Switch
              value={profile?.shareRoutes ?? false}
              onValueChange={(value) => void share(value)}
              trackColor={{ false: '#2A3544', true: '#4A6E2A' }}
              thumbColor={profile?.shareRoutes ? ConquerraColors.lime : '#9BA7B4'}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.privacyNoteRow}>
            <AppIcon
              name={{ ios: 'lock.shield.fill', android: 'verified_user', web: 'verified_user' }}
              size={18}
              color={ConquerraColors.textSecondary}
            />
            <Label style={styles.flex}>
              Uses an anonymous Supabase session when configured. Your activity history and raw GPS
              tracks remain in local SQLite storage.
            </Label>
          </View>
        </Card>
      </View>

      {/* Joined Networks & Sync */}
      <View style={styles.sectionBlock}>
        <SectionTitle
          right={
            networks.length > 0 ? (
              <Text style={styles.countText}>{networks.length} joined</Text>
            ) : null
          }>
          Joined Networks
        </SectionTitle>
        <Card style={styles.networksCard}>
          {networks.length > 0 ? (
            networks.map((item, idx) => (
              <View
                key={item}
                style={[styles.networkRow, idx > 0 && styles.networkRowBorder]}>
                <AppIcon
                  name={{ ios: 'person.3.fill', android: 'groups', web: 'groups' }}
                  size={16}
                  color={ConquerraColors.blue}
                />
                <Text style={styles.networkName}>{item}</Text>
              </View>
            ))
          ) : (
            <Label>You have not joined a network yet.</Label>
          )}

          <ActionButton
            title="Retry Pending Sync"
            variant="secondary"
            compact
            icon={{ ios: 'arrow.clockwise', android: 'sync', web: 'sync' }}
            onPress={() => void syncPendingOperations()}
          />
        </Card>
      </View>
    </Screen>
  );
}

function formatArea(area: number) {
  return area >= 1e6 ? `${(area / 1e6).toFixed(2)} km²` : `${Math.round(area).toLocaleString()} m²`;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  identityCard: {
    gap: Scale.md,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.md,
  },
  displayName: {
    color: ConquerraColors.text,
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 2,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    color: ConquerraColors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.9,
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
  sectionBlock: {
    gap: Scale.xs,
  },
  statsCard: {
    gap: Scale.sm,
  },
  statsRow: {
    flexDirection: 'row',
    gap: Scale.md,
  },
  divider: {
    height: 1,
    backgroundColor: ConquerraColors.borderSubtle,
  },
  paceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  paceLabel: {
    color: ConquerraColors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  paceValue: {
    color: ConquerraColors.text,
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
  },
  settingTitle: {
    color: ConquerraColors.text,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 3,
  },
  privacyNoteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Scale.xs,
  },
  countText: {
    color: ConquerraColors.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  networksCard: {
    gap: Scale.sm,
  },
  networkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.xs,
    paddingVertical: 6,
  },
  networkRowBorder: {
    borderTopWidth: 1,
    borderTopColor: ConquerraColors.borderSubtle,
  },
  networkName: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
