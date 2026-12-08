import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from '../lib/brand';
import { useApp } from '../lib/context';
import { KeepAlive } from '../lib/keepAlive';
import { isOnboarded, OnboardingScreen } from '../lib/OnboardingScreen';
import { withTimeout } from '../lib/onboardingMachine';
import { readPermissionFlags } from '../lib/permissions';

export default function MacroreiStart() {
  const { setActive } = useApp();
  const router = useRouter();
  const [gate, setGate] = useState<'loading' | 'onboarding' | 'app'>('loading');
  const [slow, setSlow] = useState('');

  const openLeads = async () => {
    try {
      await withTimeout(setActive('macrorei'), 12_000, 'Load leads');
    } catch {
      /* open the list anyway */
    }
    router.replace('/(tabs)/leads');
  };

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setSlow('Still opening. Tap Open leads if this stays up.');
    }, 12_000);
    void (async () => {
      try {
        const flags = await withTimeout(readPermissionFlags(), 8_000, 'Permission check');
        if (flags.SEND_SMS && KeepAlive) {
          await withTimeout(KeepAlive.start(), 8_000, 'Start outreach').catch(() => {});
        }
      } catch {
        /* onboarding retries the same checks with a visible error */
      }
      if (cancelled) return;
      try {
        const yes = await withTimeout(isOnboarded(), 4_000, 'Onboarding');
        if (!cancelled) setGate(yes ? 'app' : 'onboarding');
      } catch {
        if (!cancelled) setGate('onboarding');
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (gate !== 'app') return;
    let cancelled = false;
    void (async () => {
      try {
        await withTimeout(setActive('macrorei'), 12_000, 'Load leads');
      } catch {
        /* storage reset already happened; continue into the list */
      }
      if (!cancelled) router.replace('/(tabs)/leads');
    })();
    return () => {
      cancelled = true;
    };
  }, [gate, router, setActive]);

  if (gate === 'onboarding') {
    return <OnboardingScreen onDone={() => setGate('app')} />;
  }

  return (
    <View style={styles.wrap}>
      <ActivityIndicator size="large" color={AMBER} />
      <Text style={styles.text}>Loading MacroREI Lead Agent…</Text>
      {slow ? <Text style={styles.slow}>{slow}</Text> : null}
      <Pressable style={styles.btn} onPress={() => void openLeads()}>
        <Text style={styles.btnText}>Open leads</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: INK, padding: 24 },
  text: { marginTop: 16, color: '#e2e8f0' },
  slow: { marginTop: 12, color: '#fecaca', textAlign: 'center', lineHeight: 20 },
  btn: { marginTop: 24, backgroundColor: AMBER, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 10 },
  btnText: { color: INK, fontWeight: '800' },
});
