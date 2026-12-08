import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from './brand';
import { KeepAlive, syncNativeSnapshot } from './keepAlive';
import {
  emptyItems,
  refreshOptionalGrants,
  runAllowAndStart,
  withTimeout,
  type OnboardingState,
  type RequestGate,
} from './onboardingMachine';
import { readPermissionFlags, requestPermissionFlags } from './permissions';

const ONBOARDED_KEY = 'leadagent.onboarded';
const SPINNER_GUARD_MS = 15_000;

const idleState = (): OnboardingState => ({
  phase: 'idle',
  spinner: false,
  connected: false,
  smsGranted: false,
  error: '',
  items: emptyItems(),
});

function statusWord(status: string) {
  if (status === 'granted') return 'allowed';
  if (status === 'denied') return 'not allowed';
  if (status === 'timeout') return 'timed out';
  if (status === 'error') return 'error';
  if (status === 'checking' || status === 'pending') return 'checking';
  if (status === 'skipped') return 'optional';
  return 'not checked';
}

const ROWS: { key: keyof OnboardingState['items']; label: string }[] = [
  { key: 'sendSms', label: 'Send SMS' },
  { key: 'receiveSms', label: 'Receive SMS' },
  { key: 'readSms', label: 'Read SMS' },
  { key: 'notifications', label: 'Notifications' },
  { key: 'battery', label: 'Battery' },
  { key: 'alarms', label: 'Alarms' },
  { key: 'service', label: 'Outreach service' },
  { key: 'heartbeat', label: 'Server heartbeat' },
];

export function OnboardingScreen({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<OnboardingState>(idleState);
  const gate = useRef<RequestGate>({ open: false });
  const busy = useRef(false);
  const connected = useRef(false);
  connected.current = state.connected;

  const publish = (next: OnboardingState) => {
    connected.current = next.connected;
    setState(next);
  };

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      await runAllowAndStart({
        timeoutMs: 12_000,
        heartbeatWaitMs: 15_000,
        pollMs: 700,
        gate: gate.current,
        check: readPermissionFlags,
        request: requestPermissionFlags,
        onUpdate: publish,
        startService: async () => {
          try {
            await withTimeout(syncNativeSnapshot(null, null), 8_000, 'Save phone setup');
          } catch {
            /* native defaults are already https://aibhive.com and the builtin device secret */
          }
          if (!KeepAlive) throw new Error('Outreach service is not on this device');
          await KeepAlive.start();
        },
        heartbeat: async () => {
          if (!KeepAlive) return { ok: false, error: 'Service status unavailable' };
          const status = await KeepAlive.getStatus();
          if (status.lastHeartbeatOk) return { ok: true, http: status.lastHeartbeatHttp };
          const http = status.lastHeartbeatHttp || 0;
          if (!status.lastHeartbeatAt) return { ok: false, error: 'Waiting for the first server check-in', http };
          const detail = status.lastHeartbeatError || 'Heartbeat failed';
          return { ok: false, http, error: http ? `${detail} (HTTP ${http})` : detail };
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Something went wrong. Tap Retry.';
      publish({
        ...idleState(),
        phase: 'error',
        spinner: false,
        error: message,
      });
    } finally {
      busy.current = false;
    }
  };

  const refreshOptional = async () => {
    const keepAlive = KeepAlive;
    if (!keepAlive) return;
    try {
      const optional = await refreshOptionalGrants({
        timeoutMs: 8_000,
        battery: () => keepAlive.isIgnoringBatteryOptimizations(),
        alarms: () => keepAlive.canScheduleExactAlarms(),
      });
      setState((prev) => ({
        ...prev,
        items: { ...prev.items, battery: optional.battery, alarms: optional.alarms },
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not read battery or alarm settings';
      setState((prev) => ({ ...prev, error: prev.error || message }));
    }
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const flags = await withTimeout(readPermissionFlags(), 12_000, 'Permission check');
        if (cancelled) return;
        if (flags.SEND_SMS) {
          await run();
          return;
        }
        setState((prev) => ({
          ...prev,
          phase: 'idle',
          spinner: false,
          items: {
            ...prev.items,
            sendSms: 'denied',
            receiveSms: flags.RECEIVE_SMS ? 'granted' : 'denied',
            readSms: flags.READ_SMS ? 'granted' : 'denied',
            notifications: flags.POST_NOTIFICATIONS ? 'granted' : 'denied',
          },
        }));
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Could not read permissions';
        setState((prev) => ({ ...prev, phase: 'error', spinner: false, error: message }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // run is stable enough for the first mount; retries go through the button
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!state.spinner) return;
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.spinner
          ? {
              ...prev,
              spinner: false,
              phase: prev.connected ? prev.phase : 'error',
              error: prev.error || 'This step timed out after 15 seconds. Tap Retry.',
            }
          : prev,
      );
    }, SPINNER_GUARD_MS);
    return () => clearTimeout(timer);
  }, [state.spinner, state.phase]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      void (async () => {
        await refreshOptional();
        if (connected.current || busy.current) return;
        try {
          const flags = await withTimeout(readPermissionFlags(), 8_000, 'Permission check');
          if (flags.SEND_SMS) await run();
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Could not recheck permissions';
          setState((prev) => ({ ...prev, spinner: false, error: prev.error || message }));
        }
      })();
    });
    return () => sub.remove();
  }, []);

  const finish = async () => {
    try {
      await AsyncStorage.setItem(ONBOARDED_KEY, '1');
      onDone();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save setup';
      setState((prev) => ({ ...prev, spinner: false, error: message }));
    }
  };

  const openBattery = () => {
    try {
      KeepAlive?.openBatterySettings();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not open battery settings';
      setState((prev) => ({ ...prev, error: message }));
    }
  };

  const openAlarms = () => {
    try {
      KeepAlive?.openExactAlarmSettings();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not open alarm settings';
      setState((prev) => ({ ...prev, error: message }));
    }
  };

  const openSettings = () => {
    try {
      KeepAlive?.openAppSettings?.();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not open app settings';
      setState((prev) => ({ ...prev, error: message }));
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.kicker}>AiBhive Lead Agent</Text>
      <Text style={styles.title}>Enable unattended outreach</Text>
      <Text style={styles.body}>
        Weekday texts start at 9:00 AM Pacific. Weekend texts start at 11:00 AM. Sending stops by 8:00 PM. You do not
        need to sign in.
      </Text>
      {state.connected ? <Text style={styles.ok}>Connected to server ✓</Text> : null}
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      {state.spinner ? (
        <View style={styles.spinRow}>
          <ActivityIndicator color={AMBER} />
          <Text style={styles.spinText}>Working… this stops itself if a step stalls.</Text>
        </View>
      ) : null}
      <View style={styles.list}>
        {ROWS.map((row) => (
          <Text key={row.key} style={styles.row}>
            {row.label}: {statusWord(state.items[row.key])}
          </Text>
        ))}
      </View>
      {state.connected ? (
        <Pressable style={styles.btn} onPress={() => void finish()}>
          <Text style={styles.btnText}>Continue</Text>
        </Pressable>
      ) : (
        <Pressable style={styles.btn} onPress={() => void run()}>
          <Text style={styles.btnText}>{state.phase === 'idle' ? 'Allow and start' : 'Retry'}</Text>
        </Pressable>
      )}
      <View style={styles.secondaryRow}>
        <Pressable style={styles.secondary} onPress={openBattery}>
          <Text style={styles.secondaryText}>Battery</Text>
        </Pressable>
        <Pressable style={styles.secondary} onPress={openAlarms}>
          <Text style={styles.secondaryText}>Alarms</Text>
        </Pressable>
        <Pressable style={styles.secondary} onPress={openSettings}>
          <Text style={styles.secondaryText}>App settings</Text>
        </Pressable>
      </View>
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
  ok: { color: '#86efac', marginTop: 16, fontSize: 18, fontWeight: '800' },
  error: { color: '#fecaca', marginTop: 16, fontSize: 15, lineHeight: 22 },
  spinRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 },
  spinText: { color: '#e2e8f0', flex: 1 },
  list: { marginTop: 18 },
  row: { color: '#cbd5e1', fontSize: 14, lineHeight: 22 },
  btn: { marginTop: 22, backgroundColor: AMBER, borderRadius: 14, paddingVertical: 16, alignItems: 'center' },
  btnText: { color: INK, fontWeight: '800', fontSize: 18 },
  secondaryRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  secondary: { flex: 1, borderColor: '#334155', borderWidth: 1, borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  secondaryText: { color: '#e2e8f0', fontWeight: '700', fontSize: 12 },
});
