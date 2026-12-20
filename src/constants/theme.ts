/**
 * Centralized CONQUERRA design tokens: Tactical Cartography & Precision Telemetry.
 * Keeps legacy Colors/Spacing/Fonts exports compatible with starter helpers.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const ConquerraColors = {
  // Foundations
  background: '#090C10',
  surface: '#11161E',
  elevated: '#18202B',
  inset: '#0D1117',

  // Borders
  borderSubtle: '#1F2833',
  border: '#2A3544',
  borderFocus: '#B9F36B66',

  // Typography
  text: '#F2F5F7',
  textSecondary: '#9BA7B4',
  textMuted: '#6E7C8C',

  // Brand & Territory
  lime: '#B9F36B',
  limeInk: '#0D1409',
  limeTint: '#172212',
  limeBorder: '#355123',

  blue: '#4DA3FF',
  blueTint: '#111E2E',
  blueBorder: '#244A75',

  unclaimed: '#6E8296',

  // Status
  warning: '#F5A65B',
  warningTint: '#261B10',
  warningBorder: '#57391B',

  error: '#F26D6D',
  errorTint: '#281316',
  errorBorder: '#5E242B',

  purple: '#B69AFF',
} as const;

export const Radii = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

export const Scale = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
} as const;

export const Typography = {
  displayHero: {
    fontSize: 48,
    lineHeight: 54,
    fontWeight: '800' as const,
    letterSpacing: -1.5,
  },
  screenTitle: {
    fontSize: 26,
    lineHeight: 32,
    fontWeight: '800' as const,
    letterSpacing: -0.5,
  },
  metricLarge: {
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '800' as const,
    letterSpacing: -0.4,
  },
  metricMedium: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700' as const,
    letterSpacing: -0.2,
  },
  sectionHeading: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700' as const,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500' as const,
  },
  caption: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500' as const,
  },
  eyebrow: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700' as const,
    letterSpacing: 1.4,
  },
} as const;

export const Colors = {
  light: {
    text: ConquerraColors.text,
    background: ConquerraColors.background,
    backgroundElement: ConquerraColors.surface,
    backgroundSelected: ConquerraColors.elevated,
    textSecondary: ConquerraColors.textSecondary,
  },
  dark: {
    text: ConquerraColors.text,
    background: ConquerraColors.background,
    backgroundElement: ConquerraColors.surface,
    backgroundSelected: ConquerraColors.elevated,
    textSecondary: ConquerraColors.textSecondary,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
