import * as Location from 'expo-location';
import { cellToBoundary } from 'h3-js';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionButton, AppIcon, Badge } from '@/components/ui/game-ui';
import { ConquerraColors, Radii, Scale } from '@/constants/theme';
import LeafletMap from '@/features/map/LeafletMap';
import type { LeafletMapStatus, PlayerLocation } from '@/features/map/mapTypes';
import { useActivitySnapshot } from '@/features/activity/useActivitySnapshot';
import { getTerritoryCellDetails, type TerritoryCellDetails } from '@/features/territory/territoryEngine';
import { useTerritoryCells } from '@/features/territory/useTerritoryCells';
import {
  fetchSharedCellHistory,
  fetchSharedTerritory,
  subscribeToNetwork,
  type SharedTerritory,
  type SharedTransferHistory,
} from '@/features/backend/backendRepository';
import { isSupabaseConfigured } from '@/features/backend/supabaseClient';
import { ensureRemoteIdentity } from '@/features/backend/authService';
import { getActiveNetworkId, getLocalPlayerProfile } from '@/features/player/localPlayerStore';
import {
  LOCAL_TERRITORY_COLOR,
  NETWORK_TERRITORY_COLOR,
  UNCLAIMED_TERRITORY_COLOR,
} from '@/features/territory/territoryColors';

type LocationStatus =
  | 'requesting'
  | 'provisional'
  | 'available'
  | 'poor_accuracy'
  | 'timeout'
  | 'denied'
  | 'unavailable';

const FRESH_FIX_TIMEOUT_MS = 12_000;
const POOR_ACCURACY_THRESHOLD_M = 50;
const CAMERA_REFINE_MIN_DISTANCE_M = 15;

function haversineMeters(a: PlayerLocation, b: PlayerLocation): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export default function MapScreen() {
  const insets = useSafeAreaInsets();
  const { activity, segments, latestLocation } = useActivitySnapshot();
  const { territories, stats } = useTerritoryCells();
  const [location, setLocation] = useState<PlayerLocation | null>(null);
  const [headingDegrees, setHeadingDegrees] = useState<number | null>(null);
  const [locationStatus, setLocationStatus] = useState<LocationStatus>('requesting');
  const [locationAccuracyM, setLocationAccuracyM] = useState<number | null>(null);
  const [sensorsAllowed, setSensorsAllowed] = useState(false);
  const userInteractedRef = useRef(false);
  const hasFreshFixRef = useRef(false);
  const provisionalLocationRef = useRef<PlayerLocation | null>(null);
  const initRequestIdRef = useRef(0);
  const [mapStatus, setMapStatus] = useState<LeafletMapStatus>('loading');
  const [mapError, setMapError] = useState<string | undefined>();
  const [mapAttempt, setMapAttempt] = useState(0);
  const [recenterToken, setRecenterToken] = useState(0);
  const [topHudBottom, setTopHudBottom] = useState(144);
  const [selectedTerritory, setSelectedTerritory] = useState<TerritoryCellDetails | null>(null);
  const [sharedCells, setSharedCells] = useState<SharedTerritory[]>([]);
  const [remoteSelected, setRemoteSelected] = useState<SharedTerritory | null>(null);
  const [remoteHistory, setRemoteHistory] = useState<SharedTransferHistory[]>([]);
  const [syncState, setSyncState] = useState<'local' | 'loading' | 'synced' | 'offline'>('local');
  const [remotePlayerId, setRemotePlayerId] = useState<string | null>(null);
  const [localDisplayName, setLocalDisplayName] = useState<string>('You');

  const loadShared = useCallback(async () => {
    const profile = await getLocalPlayerProfile();
    setLocalDisplayName(profile.displayName || 'Explorer');
    setRemotePlayerId(profile.remoteUserId);

    if (!isSupabaseConfigured) {
      setSharedCells([]);
      setSyncState('local');
      return;
    }
    setSyncState('loading');
    try {
      await ensureRemoteIdentity();
      const updatedProfile = await getLocalPlayerProfile();
      setLocalDisplayName(updatedProfile.displayName || 'Explorer');
      setRemotePlayerId(updatedProfile.remoteUserId);
      const networkId = await getActiveNetworkId();
      if (!networkId) {
        setSharedCells([]);
        setSyncState('local');
        return;
      }
      setSharedCells(await fetchSharedTerritory(networkId));
      setSyncState('synced');
    } catch {
      setSyncState('offline');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let unsubscribe = () => {};
      let active = true;
      void (async () => {
        await loadShared();
        const networkId = await getActiveNetworkId();
        if (active && networkId && isSupabaseConfigured) {
          unsubscribe = subscribeToNetwork(networkId, () => {
            void loadShared();
          });
        }
      })();
      return () => {
        active = false;
        unsubscribe();
      };
    }, [loadShared]),
  );

  const mapTerritories = useMemo(() => {
    const combined = new Map(territories.map((cell) => [cell.cellId, cell]));
    for (const cell of sharedCells) {
      try {
        const boundary = cellToBoundary(cell.cellId) as [number, number][];
        combined.set(cell.cellId, {
          cellId: cell.cellId,
          ownership: cell.ownerId === remotePlayerId ? 'player_owned' : 'other_player_owned',
          boundary,
          ownerId: cell.ownerId,
          ownerName: cell.ownerName,
          ownerColor:
            cell.ownerId === remotePlayerId ? LOCAL_TERRITORY_COLOR : NETWORK_TERRITORY_COLOR,
        });
      } catch {
        /* Ignore malformed remote cell IDs. */
      }
    }
    return [...combined.values()];
  }, [territories, sharedCells, remotePlayerId]);

  const handleTerritoryPress = useCallback(
    async (cellId: string) => {
      const shared = sharedCells.find((cell) => cell.cellId === cellId);
      if (shared) {
        setRemoteSelected(shared);
        setSelectedTerritory(null);
        setRemoteHistory([]);
        const networkId = await getActiveNetworkId();
        if (networkId && isSupabaseConfigured) {
          void fetchSharedCellHistory(networkId, cellId)
            .then(setRemoteHistory)
            .catch(() => setRemoteHistory([]));
        }
        return;
      }
      setRemoteSelected(null);
      try {
        setSelectedTerritory(await getTerritoryCellDetails(cellId));
      } catch (error) {
        console.warn('Could not load territory details.', error);
      }
    },
    [sharedCells],
  );

  useEffect(() => {
    if (!selectedTerritory) return;
    void getTerritoryCellDetails(selectedTerritory.cellId)
      .then(setSelectedTerritory)
      .catch((error) => console.warn('Could not refresh territory details.', error));
  }, [territories, selectedTerritory?.cellId]);

  const applyFreshReading = useCallback(
    (coords: { latitude: number; longitude: number; accuracy: number | null }, forceCenter = false) => {
      const next: PlayerLocation = { latitude: coords.latitude, longitude: coords.longitude };
      const acc = typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) ? coords.accuracy : null;
      const isPoor = acc !== null && acc > POOR_ACCURACY_THRESHOLD_M;
      const wasProvisional = !hasFreshFixRef.current;

      if (wasProvisional && isPoor && provisionalLocationRef.current) {
        // Keep provisional fix if fresh is poor, but still record poor accuracy state
        setLocationAccuracyM(acc);
        setLocationStatus('poor_accuracy');
        return;
      }

      hasFreshFixRef.current = true;
      setLocation(next);
      setLocationAccuracyM(acc);
      setLocationStatus(isPoor ? 'poor_accuracy' : 'available');

      if (forceCenter) {
        setRecenterToken((current) => current + 1);
      } else if (wasProvisional && !userInteractedRef.current && provisionalLocationRef.current) {
        const driftM = haversineMeters(provisionalLocationRef.current, next);
        if (driftM >= CAMERA_REFINE_MIN_DISTANCE_M) {
          setRecenterToken((current) => current + 1);
        }
      }
    },
    [],
  );

  const requestLocation = useCallback(
    async (recenterAfterFix = false) => {
      const requestId = ++initRequestIdRef.current;
      const isCurrent = () => initRequestIdRef.current === requestId;

      if (!provisionalLocationRef.current && !hasFreshFixRef.current) {
        setLocationStatus('requesting');
      }

      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!isCurrent()) return;
        if (!permission.granted) {
          setSensorsAllowed(false);
          setLocationStatus('denied');
          return;
        }

        const servicesEnabled = await Location.hasServicesEnabledAsync();
        if (!isCurrent()) return;
        if (!servicesEnabled) {
          setSensorsAllowed(false);
          setLocationStatus('unavailable');
          return;
        }

        setSensorsAllowed(true);

        // Kick off cached lookup and fresh high-accuracy fix simultaneously
        const cachedPromise = Location.getLastKnownPositionAsync({
          maxAge: 24 * 60 * 60 * 1000,
          requiredAccuracy: 1500,
        }).catch(() => Location.getLastKnownPositionAsync().catch(() => null));

        const freshPromise = Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
          new Promise<null>((_, reject) =>
            setTimeout(() => reject(new Error('GPS_TIMEOUT')), FRESH_FIX_TIMEOUT_MS),
          ),
        ]);

        void cachedPromise.then((cached) => {
          if (!isCurrent() || !cached || hasFreshFixRef.current) return;
          const cachedLoc: PlayerLocation = {
            latitude: cached.coords.latitude,
            longitude: cached.coords.longitude,
          };
          provisionalLocationRef.current = cachedLoc;
          setLocation(cachedLoc);
          setLocationAccuracyM(
            typeof cached.coords.accuracy === 'number' && Number.isFinite(cached.coords.accuracy)
              ? cached.coords.accuracy
              : null,
          );
          setLocationStatus('provisional');
          if (recenterAfterFix && !userInteractedRef.current) {
            setRecenterToken((current) => current + 1);
          }
        });

        const fresh = await freshPromise;
        if (!isCurrent() || !fresh) return;
        applyFreshReading(fresh.coords, recenterAfterFix && !userInteractedRef.current);
      } catch (err) {
        if (!isCurrent()) return;
        if (err instanceof Error && err.message === 'GPS_TIMEOUT') {
          if (!hasFreshFixRef.current) {
            setLocationStatus('timeout');
          }
        } else if (!hasFreshFixRef.current && !provisionalLocationRef.current) {
          setLocationStatus('unavailable');
        }
      }
    },
    [applyFreshReading],
  );

  useEffect(() => {
    void requestLocation();
  }, [requestLocation]);

  useFocusEffect(
    useCallback(() => {
      if (!sensorsAllowed || Platform.OS === 'web') return undefined;

      let focused = true;
      let session = 0;
      let sensorsStarting = false;
      let positionSubscription: Location.LocationSubscription | null = null;
      let headingSubscription: Location.LocationSubscription | null = null;

      const stopSensors = () => {
        session += 1;
        sensorsStarting = false;
        positionSubscription?.remove();
        headingSubscription?.remove();
        positionSubscription = null;
        headingSubscription = null;
      };

      const startSensors = () => {
        if (
          !focused ||
          AppState.currentState !== 'active' ||
          sensorsStarting ||
          positionSubscription ||
          headingSubscription
        ) {
          return;
        }
        const currentSession = ++session;
        sensorsStarting = true;
        const followDeviceLocation = activity?.status !== 'recording';
        let pendingSubscriptions = followDeviceLocation ? 2 : 1;
        const isCurrent = () =>
          focused && session === currentSession && AppState.currentState === 'active';
        const finishSubscriptionRequest = () => {
          pendingSubscriptions -= 1;
          if (pendingSubscriptions === 0 && session === currentSession) sensorsStarting = false;
        };

        if (followDeviceLocation) {
          void Location.watchPositionAsync(
            { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 3000 },
            (position) => {
              if (isCurrent()) {
                applyFreshReading(position.coords, false);
              }
            },
          )
            .then((subscription) => {
              if (isCurrent()) positionSubscription = subscription;
              else subscription.remove();
              finishSubscriptionRequest();
            })
            .catch(() => finishSubscriptionRequest());
        }

        void Location.watchHeadingAsync(
          (reading) => {
            if (!isCurrent()) return;
            const reliable = Number.isFinite(reading.accuracy) && reading.accuracy >= 2;
            const trueHeading = reading.trueHeading;
            const magneticHeading = reading.magHeading;
            const heading =
              Number.isFinite(trueHeading) && trueHeading >= 0
                ? trueHeading
                : Number.isFinite(magneticHeading) && magneticHeading >= 0
                  ? magneticHeading
                  : null;
            setHeadingDegrees(reliable ? heading : null);
          },
          () => {
            if (isCurrent()) setHeadingDegrees(null);
          },
        )
          .then((subscription) => {
            if (isCurrent()) headingSubscription = subscription;
            else subscription.remove();
            finishSubscriptionRequest();
          })
          .catch(() => {
            if (isCurrent()) setHeadingDegrees(null);
            finishSubscriptionRequest();
          });
      };

      startSensors();
      const appStateSubscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') startSensors();
        else {
          stopSensors();
          setHeadingDegrees(null);
        }
      });

      return () => {
        focused = false;
        appStateSubscription.remove();
        stopSensors();
        setHeadingDegrees(null);
      };
    }, [activity?.status, applyFreshReading, sensorsAllowed]),
  );

  const recenter = useCallback(async () => {
    userInteractedRef.current = false;
    if (location) {
      setRecenterToken((current) => current + 1);
      void requestLocation(true);
      return;
    }
    await requestLocation(true);
  }, [location, requestLocation]);

  const handleMapStatus = (status: LeafletMapStatus, message?: string) => {
    setMapStatus(status);
    setMapError(message);
  };

  const syncMeta = useMemo(() => {
    if (syncState === 'synced') {
      const yours = sharedCells.filter((c) => c.ownerId === remotePlayerId).length;
      return {
        label: `NETWORK · ${yours}/${sharedCells.length}`,
        color: ConquerraColors.lime,
      };
    }
    if (syncState === 'loading') {
      return { label: 'SYNCING', color: ConquerraColors.blue };
    }
    if (syncState === 'offline') {
      return { label: 'OFFLINE', color: ConquerraColors.warning };
    }
    return { label: 'LOCAL', color: ConquerraColors.textSecondary };
  }, [syncState, sharedCells, remotePlayerId]);

  const locationSummary =
    locationStatus === 'denied'
      ? 'Location off'
      : locationStatus === 'unavailable'
        ? 'GPS unavailable'
        : locationStatus === 'timeout'
          ? location
            ? 'Last known · GPS timed out'
            : 'GPS timed out'
          : locationStatus === 'poor_accuracy'
            ? `Weak GPS${locationAccuracyM ? ` (±${Math.round(locationAccuracyM)}m)` : ''}`
            : locationStatus === 'provisional'
              ? 'Approximate · Updating GPS…'
              : locationStatus === 'requesting'
                ? 'Locating GPS…'
                : headingDegrees !== null
                  ? 'GPS + Compass'
                  : 'GPS ready';

  const hasSheetOpen = Boolean(selectedTerritory || remoteSelected);
  const bottomOffset = Math.max(22, insets.bottom + 14);

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="light-content" />

      <LeafletMap
        key={mapAttempt}
        location={activity?.status === 'recording' && latestLocation ? latestLocation : location}
        headingDegrees={headingDegrees}
        recenterToken={recenterToken}
        routeSegments={segments}
        routeColor={activity?.routeColor}
        territories={mapTerritories}
        controlsTopOffset={topHudBottom + 12}
        onTerritoryPress={handleTerritoryPress}
        onUserInteraction={() => {
          userInteractedRef.current = true;
        }}
        onStatus={handleMapStatus}
      />

      {mapStatus === 'loading' && (
        <View pointerEvents="none" style={styles.loadingOverlay}>
          <ActivityIndicator color={ConquerraColors.lime} size="large" />
          <Text style={styles.loadingText}>Loading street map…</Text>
        </View>
      )}

      {mapStatus === 'error' && (
        <View style={styles.errorOverlay}>
          <View style={styles.errorCard}>
            <AppIcon
              name={{ ios: 'map.fill', android: 'map', web: 'map' }}
              size={28}
              color={ConquerraColors.error}
            />
            <Text style={styles.errorTitle}>Map unavailable</Text>
            <Text style={styles.errorText}>
              {mapError ?? 'Check your internet connection and try again.'}
            </Text>
            <ActionButton
              title="Retry map"
              compact
              onPress={() => {
                setMapStatus('loading');
                setMapError(undefined);
                setMapAttempt((value) => value + 1);
              }}
            />
          </View>
        </View>
      )}

      {/* Floating Top HUD */}
      <View
        pointerEvents="box-none"
        onLayout={(e) => {
          const { y, height } = e.nativeEvent.layout;
          setTopHudBottom(Math.ceil(y + height));
        }}
        style={[styles.topHud, { top: insets.top + 8 }]}>
        <View pointerEvents="box-none" style={styles.brandRow}>
          <View style={styles.brandPill}>
            <View
              style={[
                styles.brandDot,
                {
                  backgroundColor:
                    activity?.status === 'recording'
                      ? ConquerraColors.lime
                      : ConquerraColors.textSecondary,
                },
              ]}
            />
            <Text style={styles.brandText}>CONQUERRA</Text>
            {activity?.status === 'recording' ? (
              <Text style={styles.recordingTag}>LIVE</Text>
            ) : null}
          </View>

          <Badge color={syncMeta.color} dot>
            {syncMeta.label}
          </Badge>
        </View>

        <View style={styles.telemetryStrip}>
          <TelemetryCell value={stats ? String(stats.ownedCells) : '—'} label="OWNED" accent />
          <View style={styles.telemetryDivider} />
          <TelemetryCell value={stats ? formatArea(stats.ownedAreaM2) : '—'} label="AREA" />
          <View style={styles.telemetryDivider} />
          <TelemetryCell
            value={stats ? String(stats.unclaimedDiscovered) : '—'}
            label="UNCLAIMED"
          />
          <View style={styles.telemetryDivider} />
          <TelemetryCell
            value={
              stats
                ? stats.successfulTransfers > 0
                  ? `${stats.successfulClaims}·${stats.successfulTransfers}`
                  : String(stats.successfulClaims)
                : '—'
            }
            label={stats && stats.successfulTransfers > 0 ? 'CLAIMS·XFER' : 'CLAIMS'}
          />
        </View>

        {mapStatus === 'tile-error' && mapError ? (
          <View pointerEvents="none" style={styles.tileNotice}>
            <AppIcon
              name={{ ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' }}
              size={14}
              color={ConquerraColors.warning}
            />
            <Text numberOfLines={2} style={styles.tileNoticeText}>
              {mapError}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Floating Bottom Controls (hidden when territory sheet is open) */}
      {!hasSheetOpen && (
        <View pointerEvents="box-none" style={[styles.bottomHud, { bottom: bottomOffset }]}>
          <View pointerEvents="box-none" style={styles.bottomLeft}>
            <View style={styles.legendPill}>
              <LegendSwatch color={LOCAL_TERRITORY_COLOR} label="Yours" />
              <LegendSwatch color={NETWORK_TERRITORY_COLOR} label="Network" />
              <LegendSwatch color={UNCLAIMED_TERRITORY_COLOR} label="Unclaimed" />
            </View>

            <View style={styles.gpsChip}>
              <View
                style={[
                  styles.gpsDot,
                  {
                    backgroundColor:
                      locationStatus === 'available'
                        ? ConquerraColors.lime
                        : locationStatus === 'provisional' || locationStatus === 'requesting'
                          ? ConquerraColors.blue
                          : ConquerraColors.warning,
                  },
                ]}
              />
              <Text style={styles.gpsChipText}>{locationSummary}</Text>
              {(locationStatus === 'denied' || locationStatus === 'timeout') ? (
                <Pressable onPress={() => void requestLocation(true)} hitSlop={8}>
                  <Text style={styles.allowAction}>
                    {locationStatus === 'denied' ? 'ALLOW' : 'RETRY'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Recenter on your current location"
            onPress={() => void recenter()}
            style={({ pressed }) => [styles.recenterFab, pressed && styles.pressed]}>
            <AppIcon
              name={{ ios: 'location.fill', android: 'my_location', web: 'my_location' }}
              size={20}
              color={ConquerraColors.lime}
            />
          </Pressable>
        </View>
      )}

      {/* Local Territory Bottom Sheet */}
      {selectedTerritory && (
        <TerritoryDetailsSheet
          details={selectedTerritory}
          localDisplayName={localDisplayName}
          bottomInset={Math.max(14, insets.bottom + 8)}
          onClose={() => setSelectedTerritory(null)}
        />
      )}

      {/* Remote Network Territory Bottom Sheet */}
      {remoteSelected && (
        <RemoteTerritorySheet
          territory={remoteSelected}
          isOwnedBySelf={remoteSelected.ownerId === remotePlayerId}
          history={remoteHistory}
          bottomInset={Math.max(14, insets.bottom + 8)}
          onClose={() => setRemoteSelected(null)}
        />
      )}
    </View>
  );
}

function TelemetryCell({
  value,
  label,
  accent = false,
}: {
  value: string;
  label: string;
  accent?: boolean;
}) {
  return (
    <View style={styles.telemetryCell}>
      <Text
        numberOfLines={1}
        style={[styles.telemetryValue, accent && { color: ConquerraColors.lime }]}>
        {value}
      </Text>
      <Text numberOfLines={1} style={styles.telemetryLabel}>
        {label}
      </Text>
    </View>
  );
}

function LegendSwatch({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.legendSwatch, { backgroundColor: `${color}38`, borderColor: color }]} />
      <Text style={styles.legendLabel}>{label}</Text>
    </View>
  );
}

function TerritoryDetailsSheet({
  details,
  localDisplayName,
  bottomInset,
  onClose,
}: {
  details: TerritoryCellDetails;
  localDisplayName: string;
  bottomInset: number;
  onClose: () => void;
}) {
  const isConquered = details.localStatus !== 'unclaimed';
  const badgeColor =
    details.localStatus === 'you'
      ? LOCAL_TERRITORY_COLOR
      : details.localStatus === 'another_player'
        ? NETWORK_TERRITORY_COLOR
        : UNCLAIMED_TERRITORY_COLOR;
  const statusLabel =
    details.localStatus === 'you'
      ? 'OWNED BY YOU'
      : details.localStatus === 'another_player'
        ? 'CONQUERED TERRITORY'
        : 'UNCLAIMED CELL';
  const ownerDisplay =
    details.localStatus === 'you'
      ? localDisplayName
      : details.currentOwnerId || 'Another player';
  const activityLabel = details.ownerActivityType
    ? details.ownerActivityType === 'walk'
      ? 'Walk'
      : 'Run'
    : details.latestActivityType
      ? details.latestActivityType === 'walk'
        ? 'Walk'
        : 'Run'
      : null;
  const claimDate = new Date(
    details.latestTransferAt ?? details.latestClaimAt ?? details.discoveredAt,
  ).toLocaleDateString();
  const formattedPace = formatPaceMinPerKm(details.ownerClaimPaceMinPerKm);

  return (
    <View style={[styles.sheet, { bottom: bottomInset }]}>
      <View style={styles.sheetHandle} />
      <View style={styles.sheetHeader}>
        <View style={styles.sheetHeaderLeft}>
          <Badge color={badgeColor} dot>
            {statusLabel}
          </Badge>
          {details.territoryName ? (
            <Text numberOfLines={1} style={styles.sheetTitle}>
              {details.territoryName}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close territory details"
          onPress={onClose}
          hitSlop={10}
          style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
          <AppIcon
            name={{ ios: 'xmark', android: 'close', web: 'close' }}
            size={18}
            color={ConquerraColors.text}
          />
        </Pressable>
      </View>

      {isConquered ? (
        <View style={[styles.paceHeroBox, { borderColor: `${badgeColor}44` }]}>
          <View style={styles.paceHeroTop}>
            <Text style={styles.paceHeroEyebrow}>
              OWNER&apos;S CLAIMING PACE{activityLabel ? ` · ${activityLabel.toUpperCase()}` : ''}
            </Text>
            <Text numberOfLines={1} style={styles.ownerNamePill}>
              {ownerDisplay}
            </Text>
          </View>
          <Text
            style={[
              styles.paceHeroValue,
              {
                color: formattedPace ? badgeColor : ConquerraColors.textSecondary,
              },
            ]}>
            {formattedPace ?? 'Pace unavailable'}
          </Text>
        </View>
      ) : (
        <Text style={styles.sheetSummary}>
          Unclaimed cell available to capture through eligible recorded movement.
        </Text>
      )}

      <View style={styles.metaGrid}>
        <View style={styles.metaCell}>
          <Text style={styles.metaLabel}>AREA</Text>
          <Text style={styles.metaValue}>{formatArea(details.areaM2)}</Text>
        </View>
        <View style={styles.metaCell}>
          <Text style={styles.metaLabel}>{isConquered ? 'CLAIMED' : 'DISCOVERED'}</Text>
          <Text style={styles.metaValue}>{claimDate}</Text>
        </View>
        <View style={styles.metaCellWide}>
          <Text style={styles.metaLabel}>H3 CELL ID</Text>
          <Text numberOfLines={1} style={styles.metaCellId}>
            {details.cellId}
          </Text>
        </View>
      </View>

      {details.latestTransferAt !== null && (
        <Text style={styles.sheetMeta}>
          Transferred {new Date(details.latestTransferAt).toLocaleDateString()} from{' '}
          {details.previousOwnerId === details.currentOwnerId
            ? 'previous owner'
            : details.previousOwnerId}
        </Text>
      )}
    </View>
  );
}

function RemoteTerritorySheet({
  territory,
  isOwnedBySelf,
  history,
  bottomInset,
  onClose,
}: {
  territory: SharedTerritory;
  isOwnedBySelf: boolean;
  history: SharedTransferHistory[];
  bottomInset: number;
  onClose: () => void;
}) {
  const accentColor = isOwnedBySelf ? LOCAL_TERRITORY_COLOR : NETWORK_TERRITORY_COLOR;
  const formattedPace = territory.defendingRecord
    ? formatPaceMinPerKm(territory.defendingRecord.averagePaceMinPerKm)
    : null;
  const claimDate = territory.claimedAt
    ? new Date(territory.claimedAt).toLocaleDateString()
    : 'Synced';

  return (
    <View style={[styles.sheet, { bottom: bottomInset }]}>
      <View style={styles.sheetHandle} />
      <View style={styles.sheetHeader}>
        <View style={styles.sheetHeaderLeft}>
          <Badge color={accentColor} dot>
            {isOwnedBySelf ? 'OWNED BY YOU' : 'NETWORK TERRITORY'}
          </Badge>
          {territory.territoryName ? (
            <Text numberOfLines={1} style={styles.sheetTitle}>
              {territory.territoryName}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close territory details"
          onPress={onClose}
          hitSlop={10}
          style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}>
          <AppIcon
            name={{ ios: 'xmark', android: 'close', web: 'close' }}
            size={18}
            color={ConquerraColors.text}
          />
        </Pressable>
      </View>

      <View style={[styles.paceHeroBox, { borderColor: `${accentColor}44` }]}>
        <View style={styles.paceHeroTop}>
          <Text style={styles.paceHeroEyebrow}>
            OWNER&apos;S CLAIMING PACE
            {territory.defendingRecord
              ? ` · ${territory.defendingRecord.activityType.toUpperCase()}`
              : ''}
          </Text>
          <Text numberOfLines={1} style={styles.ownerNamePill}>
            {territory.ownerName}
          </Text>
        </View>
        <Text
          style={[
            styles.paceHeroValue,
            { color: formattedPace ? accentColor : ConquerraColors.textSecondary },
          ]}>
          {formattedPace ?? 'Pace unavailable'}
        </Text>
        {!isOwnedBySelf && formattedPace ? (
          <Text style={styles.defendingHint}>
            Beat {formattedPace} on a matching route to conquer this territory.
          </Text>
        ) : !formattedPace ? (
          <Text style={styles.defendingHint}>
            No eligible matching-route record is linked to this territory.
          </Text>
        ) : null}
      </View>

      <View style={styles.metaGrid}>
        <View style={styles.metaCell}>
          <Text style={styles.metaLabel}>AREA</Text>
          <Text style={styles.metaValue}>{formatArea(territory.areaM2)}</Text>
        </View>
        <View style={styles.metaCell}>
          <Text style={styles.metaLabel}>CLAIMED</Text>
          <Text style={styles.metaValue}>{claimDate}</Text>
        </View>
        <View style={styles.metaCellWide}>
          <Text style={styles.metaLabel}>H3 CELL ID</Text>
          <Text numberOfLines={1} style={styles.metaCellId}>
            {territory.cellId}
          </Text>
        </View>
      </View>

      {history.slice(0, 2).map((item, index) => (
        <Text key={`${item.createdAt}-${index}`} style={styles.sheetMeta}>
          Transferred {new Date(item.createdAt).toLocaleDateString()} · {item.previousOwner} →{' '}
          {item.newOwner}
        </Text>
      ))}
    </View>
  );
}

function formatArea(areaM2: number) {
  if (areaM2 >= 1_000_000) return `${(areaM2 / 1_000_000).toFixed(2)} km²`;
  if (areaM2 >= 10_000) return `${(areaM2 / 1_000).toFixed(1)}k m²`;
  return `${Math.round(areaM2).toLocaleString()} m²`;
}

function formatPaceMinPerKm(value: number | null) {
  if (value === null || !Number.isFinite(value) || value <= 0 || value > 60) return null;
  const total = Math.round(value * 60);
  if (total <= 0) return null;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} min/km`;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: ConquerraColors.background },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(9, 12, 16, 0.84)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Scale.sm,
  },
  loadingText: {
    color: ConquerraColors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  errorOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(9, 12, 16, 0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Scale.xl,
  },
  errorCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: ConquerraColors.surface,
    borderRadius: Radii.xl,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    padding: Scale.lg,
    alignItems: 'center',
    gap: Scale.sm,
  },
  errorTitle: {
    color: ConquerraColors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  errorText: {
    color: ConquerraColors.textSecondary,
    textAlign: 'center',
    fontSize: 13,
    lineHeight: 19,
  },
  topHud: {
    position: 'absolute',
    left: Scale.sm,
    right: Scale.sm,
    gap: Scale.xs,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Scale.xs,
  },
  brandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(17, 22, 30, 0.94)',
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    borderRadius: Radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  brandDot: { width: 7, height: 7, borderRadius: 4 },
  brandText: {
    color: ConquerraColors.text,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  recordingTag: {
    color: ConquerraColors.lime,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  telemetryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(17, 22, 30, 0.94)',
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    borderRadius: Radii.lg,
    paddingVertical: 9,
    paddingHorizontal: 6,
  },
  telemetryCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  telemetryValue: {
    color: ConquerraColors.text,
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  telemetryLabel: {
    color: ConquerraColors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  telemetryDivider: {
    width: 1,
    height: 24,
    backgroundColor: ConquerraColors.borderSubtle,
  },
  tileNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(17, 22, 30, 0.94)',
    borderColor: ConquerraColors.warningBorder,
    borderWidth: 1,
    borderRadius: Radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  tileNoticeText: {
    color: ConquerraColors.warning,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  bottomHud: {
    position: 'absolute',
    left: 16,
    right: 20,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: Scale.sm,
  },
  bottomLeft: {
    gap: 6,
    alignItems: 'flex-start',
  },
  legendPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(17, 22, 30, 0.94)',
    borderColor: ConquerraColors.border,
    borderWidth: 1,
    borderRadius: Radii.md,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendSwatch: { width: 10, height: 10, borderWidth: 1.2, borderRadius: 3 },
  legendLabel: {
    color: ConquerraColors.text,
    fontSize: 11,
    fontWeight: '700',
  },
  gpsChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(17, 22, 30, 0.94)',
    borderColor: ConquerraColors.border,
    borderWidth: 1,
    borderRadius: Radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  gpsDot: { width: 7, height: 7, borderRadius: 4 },
  gpsChipText: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  allowAction: {
    color: ConquerraColors.lime,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
    marginLeft: 4,
  },
  recenterFab: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: ConquerraColors.elevated,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 8,
    marginBottom: 4,
    marginRight: 2,
  },
  pressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
  sheet: {
    position: 'absolute',
    left: Scale.sm,
    right: Scale.sm,
    backgroundColor: 'rgba(17, 22, 30, 0.98)',
    borderColor: ConquerraColors.border,
    borderWidth: 1,
    borderRadius: Radii.xl,
    paddingHorizontal: Scale.md,
    paddingTop: 10,
    paddingBottom: Scale.md,
    gap: Scale.sm,
    elevation: 12,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: ConquerraColors.border,
    alignSelf: 'center',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Scale.sm,
  },
  sheetHeaderLeft: {
    flex: 1,
    alignItems: 'flex-start',
    gap: 6,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: ConquerraColors.elevated,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    color: ConquerraColors.text,
    fontSize: 18,
    fontWeight: '800',
  },
  sheetSummary: {
    color: ConquerraColors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  paceHeroBox: {
    backgroundColor: ConquerraColors.inset,
    borderWidth: 1,
    borderRadius: Radii.md,
    padding: Scale.sm,
    gap: 4,
  },
  paceHeroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Scale.xs,
  },
  paceHeroEyebrow: {
    color: ConquerraColors.textMuted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  ownerNamePill: {
    color: ConquerraColors.text,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  paceHeroValue: {
    fontSize: 26,
    lineHeight: 30,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  defendingHint: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  metaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Scale.xs,
  },
  metaCell: {
    flex: 1,
    minWidth: 100,
    backgroundColor: ConquerraColors.inset,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    borderRadius: Radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  metaCellWide: {
    width: '100%',
    backgroundColor: ConquerraColors.inset,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    borderRadius: Radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  metaLabel: {
    color: ConquerraColors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  metaValue: {
    color: ConquerraColors.text,
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  metaCellId: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  sheetMeta: {
    color: ConquerraColors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
});
