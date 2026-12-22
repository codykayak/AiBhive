import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from '../lib/brand';
import { useApp } from '../lib/context';
import { KeepAlive, syncNativeSnapshot } from '../lib/keepAlive';
import { isOnboarded, OnboardingScreen } from '../lib/OnboardingScreen';
import { ensureSmsPermissions, readPermissionFlags } from '../lib/permissions';
import { runAllowAndStart, withTimeout } from '../lib/onboardingMachine';
import { sendNextLeadNow, startAutomation } from '../lib/automationRunner';
import { businessZone } from '../lib/localAutomation';
import { describeOutboundReason, fetchAutomationStatus, startServerAutomation } from '../lib/api';
import { requestAutoReplyPermissions } from '../lib/permissions';
import { ReplyCaptureBanner } from '../lib/ReplyCaptureBanner';

type ProcessPhase = 'idle' | 'starting' | 'running' | 'error';

function heartbeatOk(status: Awaited<ReturnType<NonNullable<typeof KeepAlive>['getStatus']>> | null) {
  if (!status) return false;
  return Boolean(status.enabled && status.smsGranted && status.lastHeartbeatOk);
}

export default function MacroreiStart() {
  const { active, businesses, setActive, leads, upsertLead, reloadLeads } = useApp();
  const router = useRouter();
  const [gate, setGate] = useState<'loading' | 'onboarding' | 'home'>('loading');
  const [phase, setPhase] = useState<ProcessPhase>('idle');
  const [statusLine, setStatusLine] = useState('');
  const [detail, setDetail] = useState('');
  const [sentToday, setSentToday] = useState(0);
  const [dailyLimit, setDailyLimit] = useState(25);
  const [error, setError] = useState('');
  const [serverOn, setServerOn] = useState<boolean | null>(null);
  const [permissionNote, setPermissionNote] = useState('');
  const logRef = useRef({ onLog: (line: string) => setDetail(line) });
  const lastServerFetch = useRef(0);

  const refreshStatus = useCallback(async () => {
    if (Date.now() - lastServerFetch.current > 20_000) {
      lastServerFetch.current = Date.now();
      try {
        const remote = await fetchAutomationStatus('macrorei');
        setServerOn(remote?.automationEnabled !== false);
      } catch {
        /* keep the last server reading */
      }
    }
    if (KeepAlive) {
      const status = await KeepAlive.getStatus().catch(() => null);
      if (status) {
        setSentToday(status.sentToday);
        if (status.target > 0) setDailyLimit(status.target);
        const hb = status.lastHeartbeatOk
          ? `Server check-in ok (HTTP ${status.lastHeartbeatHttp || 200})`
          : status.lastHeartbeatError
            ? `Server check-in: ${status.lastHeartbeatError}`
            : 'Waiting for first server check-in…';
        setStatusLine(
          status.enabled
            ? `Outreach service running · ${status.sentToday}/${status.target || dailyLimit} sent today · ${hb}`
            : `Outreach paused · ${hb}`,
        );
        if (status.enabled && status.smsGranted && heartbeatOk(status)) setPhase('running');
        return;
      }
    }
    setStatusLine('Outreach status unavailable on this device.');
  }, [dailyLimit]);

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

  useEffect(() => {
    if (gate !== 'home') return;
    void setActive('macrorei');
    void requestAutoReplyPermissions().then((flags) => {
      const missing = [
        flags.contacts ? '' : 'Read contacts (so friends and family are not auto-replied)',
        flags.receive ? '' : 'Receive SMS',
        flags.notifications ? '' : 'Notifications (Approve / Edit and hot-lead alerts)',
      ].filter(Boolean);
      setPermissionNote(missing.length ? `Still needed: ${missing.join('; ')}.` : '');
    });
    void refreshStatus();
    const id = setInterval(() => void refreshStatus(), 4000);
    return () => clearInterval(id);
  }, [gate, refreshStatus, setActive]);

  useEffect(() => {
    if (active?.dailySmsLimit) setDailyLimit(active.dailySmsLimit);
  }, [active?.dailySmsLimit]);

  const startProcess = async () => {
    setError('');
    setPhase('starting');
    setDetail('Checking Send SMS permission…');
    try {
      const flags = await readPermissionFlags();
      if (!flags.SEND_SMS) {
        const ok = await ensureSmsPermissions();
        if (!ok) throw new Error('Send SMS permission is required. Open Settings and allow SMS for Lead Agent.');
      }

      await withTimeout(setActive('macrorei'), 12_000, 'Load MacroREI');
      await reloadLeads();
      const business = businesses.find((b) => b.id === 'macrorei') ?? active;
      if (!business) throw new Error('MacroREI business profile missing.');
      await syncNativeSnapshot(business, leads);

      setDetail('Turning server automation on…');
      await startServerAutomation(business.id);
      setServerOn(true);

      if (Platform.OS === 'android' && KeepAlive) {
        setDetail('Starting outreach service…');
        await runAllowAndStart({
          timeoutMs: 12_000,
          heartbeatWaitMs: 20_000,
          pollMs: 700,
          check: async () => ({
            SEND_SMS: true,
            RECEIVE_SMS: false,
            READ_SMS: false,
            POST_NOTIFICATIONS: false,
          }),
          request: async () => {
            throw new Error('Permission flow should not re-prompt here.');
          },
          onUpdate: () => {},
          startService: async () => {
            await KeepAlive!.start();
          },
          heartbeat: async () => {
            const st = await KeepAlive!.getStatus();
            if (st.lastHeartbeatOk) return { ok: true, http: st.lastHeartbeatHttp };
            return { ok: false, error: st.lastHeartbeatError || 'Waiting for heartbeat', http: st.lastHeartbeatHttp };
          },
        });
        setDetail('Sending first text now…');
        if (KeepAlive.sendOneOutbound) {
          const sent = await KeepAlive.sendOneOutbound();
          const reason = typeof sent === 'boolean' ? (sent ? 'sent' : '') : sent?.reason;
          const ok = typeof sent === 'boolean' ? sent : Boolean(sent?.ok);
          setDetail(ok ? 'First text sent.' : describeOutboundReason(reason));
        } else {
          await sendNextLeadNow({
            onLog: logRef.current.onLog,
            getBusiness: () => business,
            getLeads: () => leads,
            upsertLead,
          });
          setDetail('First text sent.');
        }
      } else {
        await startAutomation({
          onLog: logRef.current.onLog,
          getBusiness: () => business,
          getLeads: () => leads,
          upsertLead,
        });
        setDetail('Sending first text now…');
        const sent = await sendNextLeadNow({
          onLog: logRef.current.onLog,
          getBusiness: () => business,
          getLeads: () => leads,
          upsertLead,
        });
        setDetail(sent === false ? 'No text sent' : 'First text sent.');
      }

      setPhase('running');
      await refreshStatus();
    } catch (e) {
      setPhase('error');
      setError(String(e));
      setDetail('');
    }
  };

  const openLeads = () => {
    router.replace('/(tabs)/leads');
  };

  if (gate === 'loading') {
    return (
      <View style={styles.wrap}>
        <ActivityIndicator size="large" color={AMBER} />
        <Text style={styles.text}>Loading MacroREI Lead Agent…</Text>
      </View>
    );
  }

  if (gate === 'onboarding') {
    return <OnboardingScreen onDone={() => setGate('home')} />;
  }

  const running = phase === 'running';

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.home}>
      <Text style={styles.heading}>MacroREI Lead Agent</Text>
      <Text style={styles.sub}>
        Start outreach on this phone. After you tap Start Process, the app sends one text immediately, then continues
        pacing through the day up to your daily max.
      </Text>

      <View style={[styles.card, running && styles.cardRunning]}>
        <Text style={styles.cardTitle}>{running ? 'Process running' : 'Process not started'}</Text>
        {serverOn === false ? <Text style={styles.serverOff}>Server: OFF</Text> : null}
        <Text style={styles.cardBody}>{statusLine || 'Tap Start Process to arm SMS outreach.'}</Text>
        <Text style={styles.stat}>
          Sent today: <Text style={styles.statEm}>{sentToday}</Text> / {dailyLimit}
          {active ? ` · window ${businessZone(active)}` : ''}
        </Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
        {permissionNote ? <Text style={styles.detail}>{permissionNote}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>

      <ReplyCaptureBanner />

      <Pressable
        style={({ pressed }) => [styles.primaryBtn, pressed && styles.primaryBtnPressed, phase === 'starting' && styles.disabled]}
        disabled={phase === 'starting'}
        onPress={() => void startProcess()}
      >
        {phase === 'starting' ? (
          <ActivityIndicator color={INK} />
        ) : (
          <Text style={styles.primaryBtnText}>{running ? 'Restart process' : 'Start Process'}</Text>
        )}
      </Pressable>

      <Pressable style={styles.secondaryBtn} onPress={() => void openLeads()}>
        <Text style={styles.secondaryBtnText}>Open leads</Text>
      </Pressable>

      <Text style={styles.footnote}>
        Keep the MacroREI outreach notification visible. Do not force-stop the app. APK path:{' '}
        <Text style={styles.mono}>mobile/lead-agent/</Text>
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: INK, padding: 24 },
  scroll: { flex: 1, backgroundColor: INK },
  home: { padding: 24, paddingBottom: 40 },
  text: { marginTop: 16, color: '#e2e8f0' },
  heading: { fontSize: 28, fontWeight: '800', color: '#fff', letterSpacing: -0.5 },
  sub: { marginTop: 10, color: '#cbd5e1', lineHeight: 22, fontSize: 15 },
  card: {
    marginTop: 24,
    backgroundColor: '#0f172a',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#334155',
  },
  cardRunning: { borderColor: AMBER },
  cardTitle: { fontSize: 13, fontWeight: '800', color: AMBER, textTransform: 'uppercase', letterSpacing: 0.6 },
  serverOff: { marginTop: 8, color: '#fecaca', fontWeight: '800', fontSize: 16 },
  cardBody: { marginTop: 10, color: '#e2e8f0', lineHeight: 21, fontSize: 15 },
  stat: { marginTop: 12, color: '#94a3b8', fontSize: 14 },
  statEm: { color: '#fff', fontWeight: '800' },
  detail: { marginTop: 10, color: '#fde68a', fontSize: 13, lineHeight: 19 },
  error: { marginTop: 10, color: '#fecaca', fontSize: 14, lineHeight: 20 },
  primaryBtn: {
    marginTop: 20,
    backgroundColor: AMBER,
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
  },
  primaryBtnPressed: { opacity: 0.92 },
  disabled: { opacity: 0.7 },
  primaryBtnText: { color: INK, fontWeight: '800', fontSize: 17 },
  secondaryBtn: {
    marginTop: 12,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#475569',
  },
  secondaryBtnText: { color: '#e2e8f0', fontWeight: '700', fontSize: 16 },
  footnote: { marginTop: 20, color: '#64748b', fontSize: 12, lineHeight: 18 },
  mono: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', color: '#94a3b8' },
});