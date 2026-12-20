import { DarkTheme, ThemeProvider } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import '@/features/activity/locationTask';

import AppTabs from '@/components/app-tabs';
import { syncPendingOperations } from '@/features/backend/syncService';

export default function RootLayout() {
  useEffect(() => {
    const sync = () => { if (AppState.currentState === 'active') void syncPendingOperations(); };
    sync();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void syncPendingOperations(); });
    const retry = setInterval(sync, 60_000);
    return () => { subscription.remove(); clearInterval(retry); };
  }, []);
  return (
    <ThemeProvider value={DarkTheme}>
      <AppTabs />
    </ThemeProvider>
  );
}
