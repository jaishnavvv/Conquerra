import { NativeTabs } from 'expo-router/native-tabs';

import { ConquerraColors } from '@/constants/theme';

const items = [
  { name: 'index', label: 'Map', icon: 'map' },
  { name: 'activity', label: 'Activity', icon: 'directions_run' },
  { name: 'leaderboard', label: 'Ranks', icon: 'leaderboard' },
  { name: 'network', label: 'Network', icon: 'groups' },
  { name: 'profile', label: 'Profile', icon: 'person' },
] as const;

export default function AppTabs() {
  return (
    <NativeTabs
      backgroundColor={ConquerraColors.inset}
      indicatorColor="#1F2B1A"
      iconColor={{
        default: ConquerraColors.textMuted,
        selected: ConquerraColors.lime,
      }}
      labelStyle={{
        default: { color: ConquerraColors.textMuted, fontSize: 11, fontWeight: '600' },
        selected: { color: ConquerraColors.lime, fontSize: 11, fontWeight: '700' },
      }}
      labelVisibilityMode="labeled">
      {items.map((item) => (
        <NativeTabs.Trigger key={item.name} name={item.name}>
          <NativeTabs.Trigger.Label>{item.label}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon md={item.icon} />
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
