import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from './brand';
import { KeepAlive, syncNativeSnapshot } from './keepAlive';
import { ensureUnattendedPermissions } from './permissions';

const ONBOARDED_KEY = 'leadagent.onboarded';

type Phase = 'idle' | 'battery' | 'alarm';

/**
 * One screen. After Allow and start, Android shows the system prompts.
 * SmsManager does not require the default-SMS role; that prompt is not shown.
 */
export function OnboardingScreen({ onDone }: { onDone: () => void }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [hint, setHint] = useState(
    'One time only. After this, texts run by themselves from 9 AM to 8 PM Pacific. You do not need to sign in.',
  );
  const phaseRef = useRef<Phase>('idle');
  phaseRef.current = phase;

  const finish = async () => {
    await syncNativeSnapshot(null, null);
    if (KeepAlive) await KeepAlive.start();
    await AsyncStorage.setItem(ONBOARDED_KEY, '1');
    onDone();
  };

  const continueAfterSettings = async () => {
    if (!KeepAlive) {
      await finish();
      return;
    }
    if (phaseRef.current === 'battery') {
      const battery = await KeepAlive.isIgnoringBatteryOptimizations();
      if (!battery) {
        setHint('Tap Allow on the battery screen, come back, then tap Allow and start again.');
        return;
      }
      const exact = await KeepAlive.canScheduleExactAlarms();
      if (!exact) {
        setPhase('alarm');
        setHint('Turn on Alarms & reminders, press Back, and this screen will continue.');
        KeepAlive.openExactAlarmSettings();
        return;
      }
      await finish();
      return;
    }
    if (phaseRef.current === 'alarm') {
      const exact = await KeepAlive.canScheduleExactAlarms();
      if (!exact) {
        setHint('Alarms & reminders is still off. Turn it on, press Back, then tap Allow and start.');
        return;
      }
      await finish();
    }
  };

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void continueAfterSettings();
    });
    return () => sub.remove();
  }, []);

  const allowAndStart = async () => {
    setHint('Tap Allow for SMS and notifications.');
    const ok = await ensureUnattendedPermissions();
    if (!ok) {
      setHint('SMS must be allowed. Tap Allow and start, then Allow on the SMS prompt.');
      return;
    }
    if (!KeepAlive) {
      await finish();
      return;
    }
    const battery = await KeepAlive.isIgnoringBatteryOptimizations();
    if (!battery) {
      setPhase('battery');
      setHint('Tap Allow so the phone does not sleep the queue. Then come back.');
      KeepAlive.openBatterySettings();
      return;
    }
    const exact = await KeepAlive.canScheduleExactAlarms();
    if (!exact) {
      setPhase('alarm');
      setHint('Turn on Alarms & reminders, then press Back.');
      KeepAlive.openExactAlarmSettings();
      return;
    }
    await finish();
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.kicker}>AiBhive Lead Agent</Text>
      <Text style={styles.title}>Enable unattended outreach</Text>
      <Text style={styles.body}>{hint}</Text>
      <Text style={styles.steps}>
        You will tap Allow for SMS, notifications, and battery. There is no Google sign-in and no default-SMS switch.
      </Text>
      <Pressable style={styles.btn} onPress={() => void allowAndStart()}>
        <Text style={styles.btnText}>Allow and start</Text>
      </Pressable>
    </View>
  );
}

export async function isOnboarded(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(ONBOARDED_KEY)) === '1';
  } catch {
    return false;
  }
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: INK, padding: 24, justifyContent: 'center' },
  kicker: { color: AMBER, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase', fontSize: 12 },
  title: { color: '#fff', fontSize: 32, fontWeight: '800', marginTop: 8 },
  body: { color: '#e2e8f0', marginTop: 16, fontSize: 16, lineHeight: 24 },
  steps: { color: '#94a3b8', marginTop: 16, lineHeight: 22 },
  btn: { marginTop: 28, backgroundColor: AMBER, borderRadius: 14, paddingVertical: 16, alignItems: 'center' },
  btnText: { color: INK, fontWeight: '800', fontSize: 18 },
});
