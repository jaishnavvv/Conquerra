import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ConquerraColors, Radii, Scale, Typography } from '@/constants/theme';

export const palette = {
  background: ConquerraColors.background,
  surface: ConquerraColors.surface,
  raised: ConquerraColors.elevated,
  inset: ConquerraColors.inset,
  border: ConquerraColors.border,
  borderSubtle: ConquerraColors.borderSubtle,
  text: ConquerraColors.text,
  muted: ConquerraColors.textSecondary,
  subtle: ConquerraColors.textMuted,
  accent: ConquerraColors.lime,
  orange: ConquerraColors.warning,
  blue: ConquerraColors.blue,
  purple: ConquerraColors.purple,
  error: ConquerraColors.error,
};

export type IconSpec = Exclude<SymbolViewProps['name'], string>;

export function AppIcon({
  name,
  size = 18,
  color = ConquerraColors.text,
  style,
}: {
  name: IconSpec;
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SymbolView
      name={name}
      size={size}
      tintColor={color}
      style={[
        {
          width: size + 8,
          height: size + 8,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    />
  );
}

export function Screen({
  children,
  scroll = true,
  contentStyle,
}: {
  children: ReactNode;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const body = scroll ? (
    <ScrollView
      contentContainerStyle={[styles.content, contentStyle]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.content, styles.nonScrollContent, contentStyle]}>{children}</View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <StatusBar barStyle="light-content" />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {body}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Header({
  eyebrow,
  title,
  subtitle,
  right,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  return (
    <View style={styles.header}>
      <View style={styles.headerText}>
        {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
      </View>
      {right ? <View style={styles.headerRight}>{right}</View> : null}
    </View>
  );
}

export function Card({
  children,
  variant = 'default',
  style,
}: {
  children: ReactNode;
  variant?: 'default' | 'elevated' | 'hero' | 'inset';
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        styles.card,
        variant === 'elevated' && styles.cardElevated,
        variant === 'hero' && styles.cardHero,
        variant === 'inset' && styles.cardInset,
        style,
      ]}>
      {children}
    </View>
  );
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <View style={styles.sectionTitle}>
      <Text style={styles.sectionText}>{children}</Text>
      {right}
    </View>
  );
}

export function Label({
  children,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  return (
    <Text numberOfLines={numberOfLines} style={[styles.label, style]}>
      {children}
    </Text>
  );
}

export function Badge({
  children,
  color = ConquerraColors.lime,
  dot = false,
}: {
  children: ReactNode;
  color?: string;
  dot?: boolean;
}) {
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: `${color}1A`, borderColor: `${color}48` },
      ]}>
      {dot ? <View style={[styles.badgeDot, { backgroundColor: color }]} /> : null}
      <Text style={[styles.badgeText, { color }]}>{children}</Text>
    </View>
  );
}

export function ActionButton({
  title,
  onPress,
  variant,
  secondary = false,
  disabled = false,
  loading = false,
  icon,
  compact = false,
  style,
}: {
  title: string;
  onPress?: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  secondary?: boolean;
  disabled?: boolean;
  loading?: boolean;
  icon?: IconSpec;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const resolvedVariant = variant ?? (secondary ? 'secondary' : 'primary');
  const textColor =
    resolvedVariant === 'primary'
      ? ConquerraColors.limeInk
      : resolvedVariant === 'danger'
        ? ConquerraColors.error
        : ConquerraColors.text;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityState={{ disabled: disabled || loading }}
      style={({ pressed }) => [
        styles.button,
        compact && styles.buttonCompact,
        resolvedVariant === 'primary' && styles.buttonPrimary,
        resolvedVariant === 'secondary' && styles.buttonSecondary,
        resolvedVariant === 'danger' && styles.buttonDanger,
        resolvedVariant === 'ghost' && styles.buttonGhost,
        (disabled || loading) && styles.buttonDisabled,
        pressed && !(disabled || loading) && styles.pressed,
        style,
      ]}>
      {loading ? (
        <ActivityIndicator size="small" color={textColor} />
      ) : icon ? (
        <AppIcon name={icon} size={compact ? 16 : 18} color={textColor} />
      ) : null}
      <Text
        numberOfLines={1}
        style={[
          styles.buttonText,
          compact && styles.buttonTextCompact,
          { color: textColor },
        ]}>
        {title}
      </Text>
    </Pressable>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
}: {
  options: { key: T; label: string; icon?: IconSpec }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <View style={[styles.segmentedTrack, disabled && styles.segmentedDisabled]}>
      {options.map((option) => {
        const selected = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.key)}
            style={({ pressed }) => [
              styles.segmentedItem,
              selected && styles.segmentedItemSelected,
              pressed && !disabled && styles.pressed,
            ]}>
            {option.icon ? (
              <AppIcon
                name={option.icon}
                size={16}
                color={selected ? ConquerraColors.lime : ConquerraColors.textSecondary}
              />
            ) : null}
            <Text
              numberOfLines={1}
              style={[
                styles.segmentedLabel,
                selected && styles.segmentedLabelSelected,
              ]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Stat({
  value,
  label,
  accent = ConquerraColors.text,
  align = 'left',
}: {
  value: string;
  label: string;
  accent?: string;
  align?: 'left' | 'center';
}) {
  return (
    <View style={[styles.stat, align === 'center' && styles.statCenter]}>
      <Text
        numberOfLines={1}
        style={[styles.statValue, { color: accent }, align === 'center' && styles.textCenter]}>
        {value}
      </Text>
      <Text
        numberOfLines={1}
        style={[styles.statLabel, align === 'center' && styles.textCenter]}>
        {label}
      </Text>
    </View>
  );
}

export function Avatar({
  initials,
  size = 44,
  color = ConquerraColors.lime,
}: {
  initials: string;
  size?: number;
  color?: string;
}) {
  return (
    <View
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: `${color}1F`,
          borderColor: `${color}55`,
        },
      ]}>
      <Text style={[styles.avatarText, { color, fontSize: Math.max(12, Math.round(size * 0.34)) }]}>
        {initials}
      </Text>
    </View>
  );
}

export function StatusBanner({
  message,
  variant = 'info',
  actionLabel,
  onAction,
}: {
  message: string;
  variant?: 'info' | 'success' | 'warning' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}) {
  const config = {
    info: {
      bg: ConquerraColors.blueTint,
      border: ConquerraColors.blueBorder,
      color: ConquerraColors.blue,
      icon: { ios: 'info.circle.fill', android: 'info', web: 'info' } as IconSpec,
    },
    success: {
      bg: ConquerraColors.limeTint,
      border: ConquerraColors.limeBorder,
      color: ConquerraColors.lime,
      icon: { ios: 'checkmark.circle.fill', android: 'check_circle', web: 'check_circle' } as IconSpec,
    },
    warning: {
      bg: ConquerraColors.warningTint,
      border: ConquerraColors.warningBorder,
      color: ConquerraColors.warning,
      icon: { ios: 'exclamationmark.triangle.fill', android: 'warning', web: 'warning' } as IconSpec,
    },
    error: {
      bg: ConquerraColors.errorTint,
      border: ConquerraColors.errorBorder,
      color: ConquerraColors.error,
      icon: { ios: 'xmark.octagon.fill', android: 'error', web: 'error' } as IconSpec,
    },
  }[variant];

  return (
    <View
      accessibilityRole={variant === 'error' ? 'alert' : undefined}
      style={[styles.banner, { backgroundColor: config.bg, borderColor: config.border }]}>
      <AppIcon name={config.icon} size={18} color={config.color} style={styles.bannerIcon} />
      <Text style={styles.bannerText}>{message}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} hitSlop={8} style={styles.bannerAction}>
          <Text style={[styles.bannerActionText, { color: config.color }]}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  accent = ConquerraColors.textSecondary,
}: {
  icon: IconSpec;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  accent?: string;
}) {
  return (
    <View style={styles.emptyState}>
      <View
        style={[
          styles.emptyIconWrap,
          { backgroundColor: `${accent}1A`, borderColor: `${accent}3D` },
        ]}>
        <AppIcon name={icon} size={24} color={accent} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDescription}>{description}</Text>
      {actionLabel && onAction ? (
        <ActionButton
          title={actionLabel}
          onPress={onAction}
          variant="secondary"
          compact
          style={styles.emptyButton}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: ConquerraColors.background },
  content: {
    paddingHorizontal: Scale.md,
    paddingTop: Scale.xl,
    paddingBottom: Scale.xxl,
    gap: Scale.md,
  },
  nonScrollContent: { flex: 1 },
  header: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Scale.sm,
    paddingVertical: Scale.xxs,
  },
  headerText: { flex: 1, gap: 3 },
  headerRight: { flexShrink: 0 },
  eyebrow: {
    ...Typography.eyebrow,
    color: ConquerraColors.lime,
  },
  title: {
    ...Typography.screenTitle,
    color: ConquerraColors.text,
  },
  headerSubtitle: {
    ...Typography.caption,
    color: ConquerraColors.textSecondary,
  },
  card: {
    backgroundColor: ConquerraColors.surface,
    borderRadius: Radii.lg,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    padding: Scale.md,
    gap: Scale.sm,
  },
  cardElevated: {
    backgroundColor: ConquerraColors.elevated,
    borderColor: ConquerraColors.border,
  },
  cardHero: {
    backgroundColor: ConquerraColors.surface,
    borderRadius: Radii.xl,
    borderColor: ConquerraColors.border,
    padding: Scale.lg,
    gap: Scale.md,
  },
  cardInset: {
    backgroundColor: ConquerraColors.inset,
    borderRadius: Radii.md,
    borderColor: ConquerraColors.borderSubtle,
    padding: Scale.sm,
    gap: Scale.xs,
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Scale.xs,
  },
  sectionText: {
    ...Typography.sectionHeading,
    color: ConquerraColors.text,
  },
  label: {
    ...Typography.caption,
    fontSize: 13,
    lineHeight: 19,
    color: ConquerraColors.textSecondary,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: Radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  badgeDot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  button: {
    minHeight: 52,
    borderRadius: Radii.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Scale.xs,
    paddingHorizontal: Scale.md,
  },
  buttonCompact: {
    minHeight: 42,
    paddingHorizontal: Scale.sm,
  },
  buttonPrimary: {
    backgroundColor: ConquerraColors.lime,
  },
  buttonSecondary: {
    backgroundColor: ConquerraColors.elevated,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
  },
  buttonDanger: {
    backgroundColor: ConquerraColors.errorTint,
    borderWidth: 1,
    borderColor: ConquerraColors.errorBorder,
  },
  buttonGhost: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.1,
  },
  buttonTextCompact: {
    fontSize: 13,
  },
  buttonDisabled: { opacity: 0.5 },
  pressed: { opacity: 0.82, transform: [{ scale: 0.985 }] },
  segmentedTrack: {
    flexDirection: 'row',
    backgroundColor: ConquerraColors.inset,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: ConquerraColors.borderSubtle,
    padding: 4,
    gap: 4,
  },
  segmentedDisabled: { opacity: 0.6 },
  segmentedItem: {
    flex: 1,
    minHeight: 42,
    borderRadius: Radii.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: Scale.xs,
  },
  segmentedItemSelected: {
    backgroundColor: ConquerraColors.elevated,
    borderWidth: 1,
    borderColor: ConquerraColors.border,
  },
  segmentedLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: ConquerraColors.textSecondary,
  },
  segmentedLabelSelected: {
    color: ConquerraColors.text,
  },
  stat: { flex: 1, gap: 4 },
  statCenter: { alignItems: 'center' },
  textCenter: { textAlign: 'center' },
  statValue: {
    ...Typography.metricLarge,
    fontVariant: ['tabular-nums'],
  },
  statLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.8,
    color: ConquerraColors.textMuted,
  },
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  avatarText: { fontWeight: '800' },
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Scale.xs,
    borderWidth: 1,
    borderRadius: Radii.md,
    paddingHorizontal: Scale.sm,
    paddingVertical: Scale.sm,
  },
  bannerIcon: { marginTop: 1 },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    color: ConquerraColors.text,
  },
  bannerAction: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignSelf: 'center',
  },
  bannerActionText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: Scale.lg,
    paddingHorizontal: Scale.sm,
    gap: Scale.xs,
  },
  emptyIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: ConquerraColors.text,
    textAlign: 'center',
  },
  emptyDescription: {
    fontSize: 13,
    lineHeight: 19,
    color: ConquerraColors.textSecondary,
    textAlign: 'center',
  },
  emptyButton: {
    marginTop: Scale.xs,
  },
});
