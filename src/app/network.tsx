import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Share, StyleSheet, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import {
  ActionButton,
  Avatar,
  Badge,
  Card,
  EmptyState,
  Header,
  Label,
  Screen,
  SectionTitle,
  StatusBanner,
} from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale } from '@/constants/theme';
import { isSupabaseConfigured, supabaseSetupMessage } from '@/features/backend/supabaseClient';
import {
  createNetworkInvitation,
  listRemoteMembers,
  listRemoteNetworks,
  type RemoteMember,
  type RemoteNetwork,
} from '@/features/backend/backendRepository';
import {
  getActiveNetworkId,
  getSyncQueueCounts,
  listCachedNetworks,
  setActiveNetwork,
} from '@/features/player/localPlayerStore';
import {
  queueNetworkCreate,
  queueNetworkJoin,
  queueNetworkLeave,
  syncPendingOperations,
} from '@/features/backend/syncService';

export default function NetworkScreen() {
  const params = useLocalSearchParams<{ invite?: string }>();
  const [networks, setNetworks] = useState<RemoteNetwork[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [members, setMembers] = useState<RemoteMember[]>([]);
  const [name, setName] = useState('');
  const [code, setCode] = useState(params.invite ?? '');
  const [invitation, setInvitation] = useState<{
    networkId: string;
    code: string;
    link: string;
    expiresAt: number;
    maxUses: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [syncCounts, setSyncCounts] = useState({ pending: 0, failed: 0 });

  useEffect(()=>{if(typeof params.invite==='string'&&params.invite)setCode(params.invite);},[params.invite]);

  const load = useCallback(async () => {
    const [selected, counts] = await Promise.all([getActiveNetworkId(), getSyncQueueCounts()]);
    setSyncCounts(counts);
    setActive(selected);
    if (isSupabaseConfigured) {
      try {
        const remote = await listRemoteNetworks();
        setNetworks(remote);
        const id = selected ?? remote[0]?.networkId ?? null;
        if (id) {
          if (!selected) await setActiveNetwork(id);
          setActive(id);
          setMembers(await listRemoteMembers(id));
        } else {
          setMembers([]);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load network data.');
      }
    } else {
      const local = await listCachedNetworks();
      setNetworks(
        local.map((n) => ({ networkId: n.networkId, name: n.name, joinedAt: n.joinedAt })),
      );
      setMembers([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Network action failed.');
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    act(async () => {
      if (!name.trim()) throw new Error('Enter a network name.');
      await queueNetworkCreate(name);
      if (isSupabaseConfigured) {
        const result = await syncPendingOperations();
        if (result.lastError) throw new Error(result.lastError);
        setName('');
        setMessage('Network created. Every member can invite others.');
      } else {
        setName('');
        setMessage('Network creation queued locally. Configure Supabase and sync to create it.');
      }
    });

  const join = () =>
    act(async () => {
      if (!code.trim()) throw new Error('Enter an invitation code.');
      await queueNetworkJoin(code);
      if (isSupabaseConfigured) {
        const result = await syncPendingOperations();
        if (result.lastError) throw new Error(result.lastError);
        setCode('');
        setMessage('Joined the network.');
      } else {
        setMessage('Join request saved on this device and will sync after backend setup.');
      }
    });

  const invite = () =>
    act(async () => {
      if (!active) throw new Error('Select a synced network first.');
      if (invitation?.networkId === active) return;
      const result = await createNetworkInvitation(active);
      setInvitation({ networkId: active, ...result });
      setMessage('Invitation created. Share the link or copy the code below.');
    });

  const shareInvitation = () =>
    act(async () => {
      const current = invitation?.networkId === active ? invitation : null;
      if (!active || !current) throw new Error('Create an invitation first.');
      await Share.share({
        title: 'Join my Conquerra network',
        message: `Join my Conquerra network.\nInvitation code: ${current.code}\nOpen Conquerra: ${current.link}\nExpires: ${new Date(current.expiresAt).toLocaleString()}`,
      });
    });

  const copyInvitation = () =>
    act(async () => {
      const current = invitation?.networkId === active ? invitation : null;
      if (!current) throw new Error('Create an invitation first.');
      await Clipboard.setStringAsync(current.code);
      setMessage('Invitation code copied.');
    });

  const leave = () =>
    act(async () => {
      if (!active) return;
      await queueNetworkLeave(active);
      if (isSupabaseConfigured) {
        const result = await syncPendingOperations();
        if (result.lastError) throw new Error(result.lastError);
        setMessage('You left the network.');
      } else {
        setMessage('Leave request queued for synchronization.');
      }
      if (invitation?.networkId === active) setInvitation(null);
    });

  const retrySync = () =>
    void act(async () => {
      const result = await syncPendingOperations();
      setMessage(`${result.synced} operations synced · ${result.pending} pending.`);
      if (result.lastError) throw new Error(result.lastError);
    });

  const activeNetwork = networks.find((n) => n.networkId === active) ?? null;
  const otherNetworks = networks.filter((n) => n.networkId !== active);

  return (
    <Screen>
      <Header
        eyebrow="MULTIPLAYER HUB"
        title="Network"
        right={
          <Badge
            color={isSupabaseConfigured ? ConquerraColors.lime : ConquerraColors.warning}
            dot>
            {isSupabaseConfigured ? 'CONNECTED' : 'OFFLINE SETUP'}
          </Badge>
        }
      />

      {!isSupabaseConfigured && (
        <StatusBanner
          variant="warning"
          message={`${supabaseSetupMessage()} No network data is fabricated; local activity remains available.`}
        />
      )}

      {(syncCounts.pending > 0 || syncCounts.failed > 0) && (
        <StatusBanner
          variant={syncCounts.failed > 0 ? 'warning' : 'info'}
          message={`Sync queue: ${syncCounts.pending} pending · ${syncCounts.failed} failed and will retry when online.`}
          actionLabel={isSupabaseConfigured ? 'RETRY' : undefined}
          onAction={isSupabaseConfigured ? retrySync : undefined}
        />
      )}

      {!!message && <StatusBanner variant="success" message={message} />}
      {!!error && <StatusBanner variant="error" message={error} />}

      {/* Active Network Hub */}
      {activeNetwork ? (
        <Card variant="hero" style={styles.activeCard}>
          <View style={styles.activeHeader}>
            <View style={styles.flex}>
              <Text style={styles.activeEyebrow}>ACTIVE NETWORK</Text>
              <Text style={styles.activeTitle}>{activeNetwork.name}</Text>
            </View>
            <Badge color={ConquerraColors.lime}>
              {members.length} {members.length === 1 ? 'MEMBER' : 'MEMBERS'}
            </Badge>
          </View>

          <View style={styles.membersList}>
            {members.map((m, idx) => (
              <View
                key={m.playerId}
                style={[styles.memberRow, idx > 0 && styles.memberRowBorder]}>
                <Avatar
                  initials={m.displayName.slice(0, 2).toUpperCase()}
                  size={38}
                  color={m.isSelf ? ConquerraColors.lime : ConquerraColors.blue}
                />
                <View style={styles.flex}>
                  <View style={styles.memberNameRow}>
                    <Text numberOfLines={1} style={styles.memberName}>
                      {m.displayName}
                    </Text>
                    {m.isSelf ? <Badge color={ConquerraColors.lime}>YOU</Badge> : null}
                  </View>
                  <Text style={styles.memberMeta}>
                    Joined {new Date(m.joinedAt).toLocaleDateString()} · {m.ownedCells} cells ·{' '}
                    {(m.ownedAreaM2 / 1_000_000).toFixed(3)} km²
                  </Text>
                </View>
              </View>
            ))}
          </View>

          {/* Invitation Panel */}
          {invitation?.networkId === active ? (
            <Card variant="inset" style={styles.inviteBox}>
              <Text style={styles.inviteEyebrow}>INVITATION CODE</Text>
              <Text selectable style={styles.inviteCode}>
                {invitation.code}
              </Text>
              <Label>
                Reusable up to {invitation.maxUses} joins · Expires{' '}
                {new Date(invitation.expiresAt).toLocaleString()}
              </Label>
              <View style={styles.inviteActionsRow}>
                <ActionButton
                  title="Share Invitation"
                  icon={{ ios: 'square.and.arrow.up', android: 'share', web: 'share' }}
                  onPress={() => void shareInvitation()}
                  disabled={busy}
                  compact
                  style={styles.flex}
                />
                <ActionButton
                  title="Copy Code"
                  variant="secondary"
                  icon={{ ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' }}
                  onPress={() => void copyInvitation()}
                  disabled={busy}
                  compact
                  style={styles.flex}
                />
              </View>
              <Text style={styles.inviteNote}>
                The app link opens this join screen when Conquerra is installed.
              </Text>
            </Card>
          ) : (
            <ActionButton
              title="Create Invitation"
              variant="secondary"
              icon={{ ios: 'person.badge.plus', android: 'person_add', web: 'person_add' }}
              onPress={() => void invite()}
              disabled={busy || !isSupabaseConfigured}
            />
          )}

          <ActionButton
            title="Leave Network"
            variant="danger"
            compact
            icon={{ ios: 'rectangle.portrait.and.arrow.right', android: 'logout', web: 'logout' }}
            onPress={() => void leave()}
            disabled={busy}
          />
        </Card>
      ) : (
        <Card>
          <EmptyState
            icon={{ ios: 'person.3.fill', android: 'groups', web: 'groups' }}
            title="No active network yet"
            description="Create a new network for your group or join an existing one with an invitation code below."
            accent={ConquerraColors.blue}
          />
        </Card>
      )}

      {/* Switch Between Other Joined Networks */}
      {otherNetworks.length > 0 && (
        <View style={styles.sectionBlock}>
          <SectionTitle>Switch Network</SectionTitle>
          <Card style={styles.switchList}>
            {otherNetworks.map((n, idx) => (
              <View
                key={n.networkId}
                style={[styles.switchRow, idx > 0 && styles.memberRowBorder]}>
                <View style={styles.flex}>
                  <Text style={styles.memberName}>{n.name}</Text>
                  <Label>
                    Member since {new Date(n.joinedAt).toLocaleDateString()} ·{' '}
                    {isSupabaseConfigured ? 'Synchronized' : 'Pending/local'}
                  </Label>
                </View>
                <ActionButton
                  title="Select"
                  variant="secondary"
                  compact
                  disabled={busy || !isSupabaseConfigured}
                  onPress={() =>
                    void act(async () => {
                      if (n.networkId && isSupabaseConfigured) {
                        await setActiveNetwork(n.networkId);
                      }
                    })
                  }
                />
              </View>
            ))}
          </Card>
        </View>
      )}

      {/* Create & Join Flows */}
      <View style={styles.sectionBlock}>
        <SectionTitle>Create or Join</SectionTitle>
        <Card>
          <Text style={styles.formTitle}>Create a network</Text>
          <Label>Start a private group to share territory overlays and route challenges.</Label>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Network name"
            placeholderTextColor={ConquerraColors.textMuted}
            maxLength={48}
            style={styles.input}
          />
          <ActionButton
            title={busy ? 'Working…' : 'Create Network'}
            icon={{ ios: 'plus.circle.fill', android: 'add_circle', web: 'add_circle' }}
            onPress={() => void create()}
            disabled={busy}
          />
        </Card>

        <Card>
          <Text style={styles.formTitle}>Join by invitation</Text>
          <Label>Enter an invitation code shared by a network member.</Label>
          <TextInput
            value={code}
            onChangeText={setCode}
            placeholder="Invitation code"
            placeholderTextColor={ConquerraColors.textMuted}
            autoCapitalize="none"
            style={styles.input}
          />
          <ActionButton
            title={busy ? 'Joining…' : 'Join Network'}
            variant="secondary"
            icon={{ ios: 'arrow.right.circle.fill', android: 'login', web: 'login' }}
            onPress={() => void join()}
            disabled={busy}
          />
        </Card>
      </View>

      {isSupabaseConfigured && (
        <ActionButton
          title="Retry Pending Synchronization"
          variant="ghost"
          compact
          icon={{ ios: 'arrow.clockwise', android: 'sync', web: 'sync' }}
          onPress={retrySync}
          disabled={busy}
        />
      )}

      <Label style={styles.footnote}>
        Invitation codes are random, expiring, and reusable until their use limit. Route sharing is
        optional; exact live GPS locations are never shared.
      </Label>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  activeCard: {
    borderColor: ConquerraColors.border,
    gap: Scale.md,
  },
  activeHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Scale.sm,
  },
  activeEyebrow: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    color: ConquerraColors.lime,
    marginBottom: 2,
  },
  activeTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: ConquerraColors.text,
  },
  membersList: {
    gap: 0,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
    paddingVertical: Scale.xs,
  },
  memberRowBorder: {
    borderTopWidth: 1,
    borderTopColor: ConquerraColors.borderSubtle,
  },
  memberNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.xs,
  },
  memberName: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  memberMeta: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  inviteBox: {
    padding: Scale.md,
    gap: Scale.xs,
    borderColor: ConquerraColors.border,
  },
  inviteEyebrow: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    color: ConquerraColors.textMuted,
  },
  inviteCode: {
    color: ConquerraColors.lime,
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: 2,
    fontVariant: ['tabular-nums'],
  },
  inviteActionsRow: {
    flexDirection: 'row',
    gap: Scale.xs,
    marginTop: 4,
  },
  inviteNote: {
    color: ConquerraColors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  sectionBlock: {
    gap: Scale.xs,
  },
  switchList: {
    paddingVertical: Scale.xs,
    gap: 0,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Scale.sm,
    paddingVertical: Scale.xs,
  },
  formTitle: {
    color: ConquerraColors.text,
    fontSize: 15,
    fontWeight: '700',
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
  footnote: {
    fontSize: 12,
    color: ConquerraColors.textMuted,
  },
});
