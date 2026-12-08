import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from '../lib/brand';
import { useApp } from '../lib/context';
import { isOnboarded, OnboardingScreen } from '../lib/OnboardingScreen';

export default function MacroreiStart() {
  const { setActive } = useApp();
  const router = useRouter();
  const [gate, setGate] = useState<'loading' | 'onboarding' | 'app'>('loading');

  useEffect(() => {
    void isOnboarded()
      .then((yes) => setGate(yes ? 'app' : 'onboarding'))
      .catch(() => setGate('onboarding'));
  }, []);

  useEffect(() => {
    if (gate !== 'app') return;
    void (async () => {
      try {
        await setActive('macrorei');
      } catch {
        /* storage reset already happened; continue into the list */
      }
      router.replace('/(tabs)/leads');
    })();
  }, [gate, router, setActive]);

  if (gate === 'onboarding') {
    return <OnboardingScreen onDone={() => setGate('app')} />;
  }

  return (
    <View style={styles.wrap}>
      <ActivityIndicator size="large" color={AMBER} />
      <Text style={styles.text}>Loading MacroREI Lead Agent…</Text>
      <Pressable
        style={styles.btn}
        onPress={async () => {
          try {
            await setActive('macrorei');
          } catch {
            /* open the list anyway */
          }
          router.replace('/(tabs)/leads');
        }}
      >
        <Text style={styles.btnText}>Open leads</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: INK, padding: 24 },
  text: { marginTop: 16, color: '#e2e8f0' },
  btn: { marginTop: 24, backgroundColor: AMBER, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 10 },
  btnText: { color: INK, fontWeight: '800' },
});
