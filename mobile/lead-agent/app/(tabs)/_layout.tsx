import { Tabs } from 'expo-router';
import { AMBER } from '../../lib/brand';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ tabBarActiveTintColor: AMBER, headerStyle: { backgroundColor: '#fff' } }}>
      <Tabs.Screen name="leads" options={{ title: 'Leads' }} />
      <Tabs.Screen name="automation" options={{ title: 'Automation' }} />
      <Tabs.Screen name="dialer" options={{ title: 'Dial / SMS' }} />
      <Tabs.Screen name="workmode" options={{ title: 'Work Mode' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
