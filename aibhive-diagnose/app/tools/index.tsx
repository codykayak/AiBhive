import { BookOpen, Calculator, Cable, Droplets, Phone, ScanSearch, Shield, Users, Wind } from 'lucide-react-native';
import { router, type Href } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { theme } from '@/constants/theme';
import { usePack } from '@/contexts/PackContext';
import type { TradePackId } from '@/lib/packs/types';

type ToolEntry = {
  href: Href;
  title: string;
  subtitle: string;
  icon: typeof BookOpen;
  color: string;
  packs?: TradePackId[];
};

const ALL_TOOLS: ToolEntry[] = [
  {
    href: '/tools/library',
    title: 'Fault library',
    subtitle: 'Search every common field failure',
    icon: BookOpen,
    color: theme.colors.amber,
  },
  {
    href: '/tools/shop-tips' as Href,
    title: 'Shop tips',
    subtitle: 'Your Pros playbook + network tips',
    icon: Users,
    color: '#C4A574',
  },
  {
    href: '/tools/howtos' as Href,
    title: 'How-to guides',
    subtitle: 'Filters, disposal, fridge, water heaters',
    icon: BookOpen,
    color: '#7C9A6E',
    packs: ['property'],
  },
  {
    href: '/tools/codes',
    title: 'Error code lookup',
    subtitle: 'Brand codes across all trade packs',
    icon: ScanSearch,
    color: theme.colors.pool,
  },
  {
    href: '/tools/chemistry',
    title: 'Pool chemistry lab',
    subtitle: 'Targets + dosing estimators',
    icon: Calculator,
    color: theme.colors.pool,
    packs: ['pool'],
  },
  {
    href: '/tools/wire-chart',
    title: 'Wire & torque charts',
    subtitle: 'Ampacity + lug reminders',
    icon: Cable,
    color: theme.colors.electrical,
    packs: ['electrical'],
  },
  {
    href: '/tools/pipe-chart' as Href,
    title: 'Pipe & venting charts',
    subtitle: 'Sizing, slope, pressure, code refs',
    icon: Droplets,
    color: theme.colors.plumbing,
    packs: ['plumbing'],
  },
  {
    href: '/tools/hvac-chart' as Href,
    title: 'HVAC charge targets',
    subtitle: 'Superheat, subcool, delta-T, filters',
    icon: Wind,
    color: theme.colors.hvac,
    packs: ['hvac'],
  },
  {
    href: '/tools/fiber-chart' as Href,
    title: 'Fiber loss & wavelengths',
    subtitle: 'Budgets, GPON/XGS nm, laser safety',
    icon: Cable,
    color: theme.colors.fiber,
    packs: ['fiber'],
  },
  {
    href: '/tools/safety',
    title: 'Safety checklists',
    subtitle: 'LOTO, gas, chemical, bonding',
    icon: Shield,
    color: theme.colors.danger,
  },
  {
    href: '/tools/skip-trace' as Href,
    title: 'Skip trace',
    subtitle: 'Tracerfy lookup, then call or text',
    icon: Phone,
    color: theme.colors.navy,
  },
];

export default function ToolsHubScreen() {
  const { activePack } = usePack();

  const tools = useMemo(() => {
    return ALL_TOOLS.filter((tool) => !tool.packs || tool.packs.includes(activePack.id));
  }, [activePack.id]);

  return (
    <ScrollView className="flex-1 bg-hive-bg" contentContainerStyle={{ padding: 20, paddingBottom: 40 }}>
      <Text className="text-2xl font-bold text-hive-mist">Field tools</Text>
      <Text className="mt-1 text-base text-hive-steel">
        Pocket references tuned for {activePack.shortName} work — fast, offline-friendly, glove-ready.
      </Text>

      <View className="mt-6 gap-3">
        {tools.map((tool) => {
          const Icon = tool.icon;
          return (
            <Pressable
              key={tool.title}
              onPress={() => router.push(tool.href)}
              className="min-h-[76px] flex-row items-center gap-4 rounded-sm border border-hive-border bg-hive-elevated px-4 py-4 active:opacity-80"
            >
              <View
                className="h-14 w-14 items-center justify-center rounded-sm"
                style={{ backgroundColor: `${tool.color}22` }}
              >
                <Icon color={tool.color} size={26} strokeWidth={2.4} />
              </View>
              <View className="flex-1">
                <Text className="text-lg font-bold text-hive-mist">{tool.title}</Text>
                <Text className="mt-0.5 text-sm text-hive-steel">{tool.subtitle}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}
