import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { leafletMapHtml } from './leafletMapHtml';
import type { LeafletMapMessage, LeafletMapStatus, PlayerLocation } from './mapTypes';
import type { ActivityPoint } from '@/features/activity/activityStore';
import type { TerritoryCellView } from '@/features/territory/territoryEngine';

export type LeafletMapHandle = { reload: () => void };

type Props = {
  location: PlayerLocation | null;
  headingDegrees: number | null;
  recenterToken: number;
  routeSegments: ActivityPoint[][];
  routeColor?: string;
  territories: TerritoryCellView[];
  controlsTopOffset?: number;
  onTerritoryPress: (cellId: string) => void;
  onUserInteraction?: () => void;
  onStatus: (status: LeafletMapStatus, message?: string) => void;
};

const LeafletMap = forwardRef<LeafletMapHandle, Props>(function LeafletMap({ location, headingDegrees, recenterToken, routeSegments, routeColor = '#B9F36B', territories, controlsTopOffset = 12, onTerritoryPress, onUserInteraction, onStatus }, ref) {
  const webView = useRef<WebView<{}>>(null);
  const ready = useRef(false);
  const reportedStatus = useRef<LeafletMapStatus>('loading');
  const reportedMessage = useRef<string | undefined>(undefined);
  const centeredInitialLocation = useRef(false);
  const latestLocation = useRef(location);
  const latestHeading = useRef(headingDegrees);
  const source = useMemo(() => ({ html: leafletMapHtml }), []);

  const reportStatus = (status: LeafletMapStatus, message?: string) => {
    if (reportedStatus.current === status && reportedMessage.current === message) return;
    reportedStatus.current = status;
    reportedMessage.current = message;
    onStatus(status, message);
  };

  latestLocation.current = location;
  latestHeading.current = headingDegrees;

  useImperativeHandle(ref, () => ({
    reload: () => {
      ready.current = false;
      webView.current?.reload();
    },
  }), []);

  const sendLocation = () => {
    const current = latestLocation.current;
    if (!ready.current || !current) return;
    const payload = JSON.stringify(current);
    webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.updatePlayerLocation(${payload}); true;`);
    if (!centeredInitialLocation.current) {
      webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.centerOn(${payload}); true;`);
      centeredInitialLocation.current = true;
    }
  };

  useEffect(() => { sendLocation(); }, [location, recenterToken]);

  useEffect(() => {
    if (!ready.current) return;
    const payload = JSON.stringify(latestLocation.current);
    if (latestLocation.current && recenterToken > 0) {
      webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.centerOn(${payload}); true;`);
    }
  }, [recenterToken]);

  useEffect(() => {
    if (!ready.current) return;
    webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setHeading(${JSON.stringify(headingDegrees)}); true;`);
  }, [headingDegrees]);

  useEffect(() => {
    if (!ready.current) return;
    const coordinates = routeSegments.map((segment) => segment.map(({ latitude, longitude }) => [latitude, longitude]));
    webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setRoute(${JSON.stringify(coordinates)},${JSON.stringify(routeSegments.map(() => routeColor))}); true;`);
  }, [routeSegments, routeColor]);

  useEffect(() => {
    if (!ready.current) return;
    webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setTerritories(${JSON.stringify(territories)}); true;`);
  }, [territories]);

  useEffect(() => {
    if (!ready.current) return;
    webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setControlsTopOffset(${JSON.stringify(controlsTopOffset)}); true;`);
  }, [controlsTopOffset]);

  const handleMessage = (event: WebViewMessageEvent) => {
    let message: LeafletMapMessage;
    try {
      message = JSON.parse(event.nativeEvent.data) as LeafletMapMessage;
    } catch {
      reportStatus('error', 'The map sent an unreadable response. Reload the map to try again.');
      return;
    }

    if (message.type === 'ready') {
      if (!ready.current) {
        ready.current = true;
        reportStatus('ready');
        sendLocation();
        webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setHeading(${JSON.stringify(latestHeading.current)}); true;`);
        const coordinates = routeSegments.map((segment) => segment.map(({ latitude, longitude }) => [latitude, longitude]));
        webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setRoute(${JSON.stringify(coordinates)},${JSON.stringify(routeSegments.map(() => routeColor))}); true;`);
        webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setTerritories(${JSON.stringify(territories)}); true;`);
        webView.current?.injectJavaScript(`window.ConquerraMap && window.ConquerraMap.setControlsTopOffset(${JSON.stringify(controlsTopOffset)}); true;`);
      }
    } else if (message.type === 'tilesLoaded') {
      if (reportedStatus.current === 'tile-error') reportStatus('ready');
    } else if (message.type === 'tileError') {
      reportStatus('tile-error', 'Some map tiles could not load. Check your connection.');
    } else if (message.type === 'territoryTap') {
      onTerritoryPress(message.cellId);
    } else if (message.type === 'userInteraction') {
      onUserInteraction?.();
    } else if (message.type === 'error') {
      reportStatus('error', message.message);
    }
  };

  return <View style={styles.fill}>
    <WebView<{}>
      ref={webView}
      style={styles.fill}
      containerStyle={styles.fill}
      originWhitelist={['*']}
      source={source}
      userAgent="Conquerra/1.0.0 (Android)"
      javaScriptEnabled
      domStorageEnabled
      onMessage={handleMessage}
      onError={() => reportStatus('error', 'The map could not be opened. Check your connection and retry.')}
      onHttpError={() => reportStatus('error', 'The map service returned an error. Please retry shortly.')}
      setSupportMultipleWindows={false}
      allowFileAccess={false}
      nestedScrollEnabled={false}
    />
  </View>;
});

const styles = StyleSheet.create({ fill: { flex: 1, backgroundColor: '#111820' } });

export default LeafletMap;
