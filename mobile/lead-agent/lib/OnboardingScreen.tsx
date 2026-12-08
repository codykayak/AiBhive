import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from './brand';
import { KeepAlive, syncNativeSnapshot } from './keepAlive';
import {
  decideSendSmsGate,
  emptyItems,
  refreshOptionalGrants,
  RESTRICTED_SETTINGS_MESSAGE,
  runAllowAndStart,
  withTimeout,
  type OnboardingState,
  type SendSmsStatus,
} from './onboardingMachine';
import { readPermissionFlags, readSendSmsStatus, requestOptionalPermission, requestSendSmsOnly } from './permissions';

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
  if (status === 'never_ask_again') return 'blocked';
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

async function publishPermissionReport(status: SendSmsStatus, denialCount: number) {
  const payload = JSON.stringify({
    SEND_SMS: status,
    denialCount,
    at: new Date().toISOString(),
  });
  try {
    KeepAlive?.setPermissionReport?.(payload);
  } catch {
    /* the next heartbeat still reports Send SMS from the native permission check */
  }
}

export function OnboardingScreen({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<OnboardingState>(idleState);
  const [needsSettings, setNeedsSettings] = useState(false);
  const [permLog, setPermLog] = useState<string[]>([]);
  const busy = useRef(false);
  const started = useRef(false);
  const denials = useRef(0);
  const lastResult = useRef<SendSmsStatus>('denied');
  const connected = useRef(false);
  connected.current = state.connected;

  const logPerm = (line: string) => {
    setPermLog((prev) => [...prev, line].slice(-8));
  };

  const publish = (next: OnboardingState) => {
    connected.current = next.connected;
    setState(next);
  };

  const startOutreach = async () => {
    if (started.current) return;
    started.current = true;
    setState((prev) => ({ ...prev, smsGranted: true, items: { ...prev.items, sendSms: 'granted' } }));
    try {
      await runAllowAndStart({
        timeoutMs: 12_000,
        heartbeatWaitMs: 15_000,
        pollMs: 700,
        check: async () => ({
          SEND_SMS: true,
          RECEIVE_SMS: false,
          READ_SMS: false,
          POST_NOTIFICATIONS: false,
        }),
        request: async () => {
          throw new Error('Send SMS was already granted. This screen does not ask again.');
        },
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
      started.current = false;
      const message = error instanceof Error ? error.message : 'Could not start outreach';
      publish({ ...idleState(), phase: 'error', spinner: false, smsGranted: true, error: message });
    }
  };

  const applyCheckedStatus = async (status: SendSmsStatus, fromUserTap: boolean) => {
    const decision = decideSendSmsGate({ status, denialCount: denials.current, fromUserTap });
    const flags = await readPermissionFlags().catch(() => null);
    setNeedsSettings(decision.needsSettings);
    setState((prev) => ({
      ...prev,
      smsGranted: decision.canStart,
      error: decision.message || prev.error,
      items: {
        ...prev.items,
        sendSms: status === 'granted' ? 'granted' : status === 'never_ask_again' ? 'denied' : 'denied',
        receiveSms: flags?.RECEIVE_SMS ? 'granted' : 'skipped',
        readSms: flags?.READ_SMS ? 'granted' : 'skipped',
        notifications: flags?.POST_NOTIFICATIONS ? 'granted' : 'skipped',
      },
    }));
    if (decision.canStart) await startOutreach();
    return decision;
  };

  const allowAndStart = async () => {
    if (busy.current || needsSettings) return;
    busy.current = true;
    setState((prev) => ({ ...prev, spinner: true, error: '' }));
    try {
      const before = await withTimeout(readSendSmsStatus(), 8_000, 'Permission check');
      logPerm(`check SEND_SMS=${before}`);
      await publishPermissionReport(before, denials.current);
      const decision = decideSendSmsGate({ status: before, denialCount: denials.current, fromUserTap: true });
      if (!decision.request) {
        setState((prev) => ({ ...prev, spinner: false, error: decision.message }));
        setNeedsSettings(decision.needsSettings);
        if (decision.canStart) await startOutreach();
        return;
      }
      const result = await withTimeout(requestSendSmsOnly(), 12_000, 'Permission request');
      lastResult.current = result;
      logPerm(`request SEND_SMS=${result}`);
      if (result !== 'granted') denials.current += 1;
      await publishPermissionReport(result, denials.current);
      const after = decideSendSmsGate({ status: result, denialCount: denials.current, fromUserTap: false });
      setNeedsSettings(after.needsSettings);
      setState((prev) => ({
        ...prev,
        spinner: false,
        smsGranted: after.canStart,
        error: after.needsSettings ? RESTRICTED_SETTINGS_MESSAGE : result === 'granted' ? '' : 'Send SMS was not allowed. Tap Allow and start once more.',
        items: { ...prev.items, sendSms: result === 'granted' ? 'granted' : 'denied' },
      }));
      if (after.canStart) await startOutreach();
    } catch (error) {
      const coded = error as Error & { code?: string };
      const message =
        coded?.code === 'IN_FLIGHT'
          ? 'The Allow dialog is already open. Tap Allow on it. This screen will not open another one.'
          : coded?.code === 'TIMEOUT'
            ? 'The Allow dialog timed out. If it is still up, tap Allow there. This screen will not open another one.'
            : coded?.message || 'Could not request Send SMS';
      logPerm(`error ${message}`);
      setState((prev) => ({ ...prev, spinner: false, phase: 'error', error: message }));
    } finally {
      busy.current = false;
    }
  };

  const skipOptional = async () => {
    const status = await readSendSmsStatus().catch(() => 'denied' as const);
    if (status !== 'granted') {
      setState((prev) => ({
        ...prev,
        error: needsSettings ? RESTRICTED_SETTINGS_MESSAGE : 'Send SMS is still required. Optional permissions can be skipped after that.',
      }));
      return;
    }
    void startOutreach();
    try {
      await AsyncStorage.setItem(ONBOARDED_KEY, '1');
      onDone();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save setup';
      setState((prev) => ({ ...prev, error: message }));
    }
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await withTimeout(readSendSmsStatus(), 8_000, 'Permission check');
        if (cancelled) return;
        logPerm(`open SEND_SMS=${status}`);
        await publishPermissionReport(status, denials.current);
        if (status === 'granted') await startOutreach();
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Could not read Send SMS';
        setState((prev) => ({ ...prev, spinner: false, error: message }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Check once on open. Do not request here.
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
              error: prev.error || 'This step timed out after 15 seconds.',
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
        const keepAlive = KeepAlive;
        if (keepAlive) {
          const optional = await refreshOptionalGrants({
            timeoutMs: 4_000,
            battery: () => keepAlive.isIgnoringBatteryOptimizations(),
            alarms: () => keepAlive.canScheduleExactAlarms(),
          }).catch(() => null);
          if (optional) {
            setState((prev) => ({
              ...prev,
              items: { ...prev.items, battery: optional.battery, alarms: optional.alarms },
            }));
          }
        }
        const checked = await readSendSmsStatus().catch(() => null);
        if (!checked) return;
        const status: SendSmsStatus =
          checked === 'granted' ? 'granted' : lastResult.current === 'never_ask_again' ? 'never_ask_again' : 'denied';
        logPerm(`resume SEND_SMS=${status}`);
        await applyCheckedStatus(status, false);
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

  const askOptional = async (which: 'RECEIVE_SMS' | 'READ_SMS' | 'POST_NOTIFICATIONS', key: 'receiveSms' | 'readSms' | 'notifications') => {
    try {
      const result = await withTimeout(requestOptionalPermission(which), 12_000, which);
      logPerm(`request ${which}=${result}`);
      setState((prev) => ({
        ...prev,
        items: { ...prev.items, [key]: result === 'granted' ? 'granted' : 'denied' },
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : `Could not request ${which}`;
      setState((prev) => ({ ...prev, error: message }));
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
        Weekday texts start at 9:00 AM Pacific. Weekend texts start at 11:00 AM. Sending stops by 8:00 PM. Only Send
        SMS is required. You do not need to sign in.
      </Text>
      {state.connected ? <Text style={styles.ok}>Connected to server ✓</Text> : null}
      {needsSettings ? <Text style={styles.error}>{RESTRICTED_SETTINGS_MESSAGE}</Text> : null}
      {!needsSettings && state.error ? <Text style={styles.error}>{state.error}</Text> : null}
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
        {permLog.map((line, index) => (
          <Text key={`${line}-${index}`} style={styles.row}>
            {line}
          </Text>
        ))}
      </View>
      {needsSettings ? (
        <Pressable style={styles.btn} onPress={openSettings}>
          <Text style={styles.btnText}>Open app settings</Text>
        </Pressable>
      ) : (
        <Pressable style={styles.btn} onPress={() => void allowAndStart()}>
          <Text style={styles.btnText}>Allow and start</Text>
        </Pressable>
      )}
      <Pressable style={styles.secondaryWide} onPress={() => void (state.connected ? finish() : skipOptional())}>
        <Text style={styles.secondaryText}>Skip optional / Continue</Text>
      </Pressable>
      <View style={styles.secondaryRow}>
        <Pressable style={styles.secondary} onPress={() => void askOptional('RECEIVE_SMS', 'receiveSms')}>
          <Text style={styles.secondaryText}>Receive</Text>
        </Pressable>
        <Pressable style={styles.secondary} onPress={openBattery}>
          <Text style={styles.secondaryText}>Battery</Text>
        </Pressable>
        <Pressable style={styles.secondary} onPress={openAlarms}>
          <Text style={styles.secondaryText}>Alarms</Text>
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
  secondaryWide: {
    marginTop: 10,
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  secondary: { flex: 1, borderColor: '#334155', borderWidth: 1, borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  secondaryText: { color: '#e2e8f0', fontWeight: '700', fontSize: 12 },
});
