import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import { AMBER } from '../../lib/brand';

type IonIcon = ComponentProps<typeof Ionicons>['name'];

function tabIcon(name: IonIcon) {
  return ({ color, size }: { color: string; size: number }) => <Ionicons name={name} size={size} color={color} />;
}

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: AMBER, headerStyle: { backgroundColor: '#fff' } }}>
      <Tabs.Screen name="leads" options={{ title: 'Leads', tabBarIcon: tabIcon('people-outline') }} />
      <Tabs.Screen name="automation" options={{ title: 'Automation', tabBarIcon: tabIcon('flash-outline') }} />
      <Tabs.Screen name="dialer" options={{ title: 'Dial / SMS', tabBarIcon: tabIcon('call-outline') }} />
      <Tabs.Screen name="workmode" options={{ title: 'Work Mode', tabBarIcon: tabIcon('briefcase-outline') }} />
      <Tabs.Screen name="inbox" options={{ title: 'Inbox', tabBarIcon: tabIcon('chatbox-outline') }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarIcon: tabIcon('settings-outline') }} />
    </Tabs>
  );
}