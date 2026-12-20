import { StyleSheet, Text, View } from 'react-native';

import { palette } from '@/components/ui/game-ui';

export default function LeafletMapWeb() {
  return <View style={styles.fallback}><Text style={styles.title}>Open the Android app to view the map</Text><Text style={styles.copy}>The interactive Leaflet map uses the native WebView, available on Android and iOS.</Text></View>;
}

const styles = StyleSheet.create({
  fallback: { flex: 1, backgroundColor: '#111820', alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  title: { color: palette.text, textAlign: 'center', fontSize: 17, fontWeight: '700' },
  copy: { color: palette.muted, textAlign: 'center', fontSize: 13, lineHeight: 19 },
});
