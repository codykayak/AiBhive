import { Redirect, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from '../lib/brand';
import { isOnboarded, OnboardingScreen } from '../lib/OnboardingScreen';
import { withTimeout } from '../lib/onboardingMachine';

export default function MacroreiStart() {
  const [gate, setGate] = useState<'loading' | 'onboarding' | 'home'>('loading');
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const yes = await withTimeout(isOnboarded(), 4_000, 'Onboarding');
        if (!cancelled) setGate(yes ? 'home' : 'onboarding');
      } catch {
        if (!cancelled) setGate('onboarding');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (gate === 'loading') {
    return (
      <View style={styles.wrap}>
        <ActivityIndicator size="large" color={AMBER} />
        <Text style={styles.text}>Loading AiBhive…</Text>
      </View>
    );
  }

  if (gate === 'onboarding') {
    return <OnboardingScreen onDone={() => router.replace('/(tabs)/home')} />;
  }

  return <Redirect href="/(tabs)/home" />;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: INK, padding: 24 },
  text: { marginTop: 16, color: '#e2e8f0' },
});
