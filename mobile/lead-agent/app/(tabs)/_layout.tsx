import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import { AMBER, INK, MUTED } from '../../lib/brand';

type IonIcon = ComponentProps<typeof Ionicons>['name'];

function tabIcon(name: IonIcon) {
  return ({ color, size }: { color: string; size: number }) => <Ionicons name={name} size={size} color={color} />;
}

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: AMBER,
        tabBarInactiveTintColor: MUTED,
        tabBarStyle: { backgroundColor: INK, borderTopColor: '#1e293b', height: 64, paddingBottom: 8, paddingTop: 6 },
        tabBarLabelStyle: { fontWeight: '700', fontSize: 11 },
        headerStyle: { backgroundColor: INK },
        headerTintColor: '#fff',
        headerTitleStyle: { fontWeight: '800' },
        sceneStyle: { backgroundColor: INK },
      }}
    >
      <Tabs.Screen name="home" options={{ title: 'Home', tabBarIcon: tabIcon('home-outline') }} />
      <Tabs.Screen name="autosms" options={{ title: 'Auto SMS', tabBarIcon: tabIcon('chatbubble-ellipses-outline') }} />
      <Tabs.Screen name="skiptrace" options={{ title: 'Skip Trace & Call', tabBarIcon: tabIcon('call-outline') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: tabIcon('settings-outline') }} />
    </Tabs>
  );
}
