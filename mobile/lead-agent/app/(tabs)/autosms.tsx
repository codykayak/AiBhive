import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  describeOutboundReason,
  fetchAutomationStatus,
  fetchInboundDrafts,
  fetchInboundLog,
  fetchAbStatus,
  startServerAutomation,
} from '../../lib/api';
import { sendNextLeadNow, startAutomation, stopAutomation } from '../../lib/automationRunner';
import { AMBER, CARD, DANGER, GOLD, INK, LINE, MUTED, OK, TEXT } from '../../lib/brand';
import { useApp } from '../../lib/context';
import { KeepAlive, syncNativeSnapshot } from '../../lib/keepAlive';
import { businessZone } from '../../lib/localAutomation';
import { runAllowAndStart, withTimeout } from '../../lib/onboardingMachine';
import { ensureSmsPermissions, readPermissionFlags } from '../../lib/permissions';

type DraftRow = { id: string; to?: string; body?: string; inbound?: string };
type LogRow = { id: string; from?: string; body?: string; category?: string; decision?: string; reason?: string };

export default function AutoSmsScreen() {
  const { active, businesses, setActive, leads, upsertLead, reloadLeads } = useApp();
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sentToday, setSentToday] = useState(0);
  const [dailyLimit, setDailyLimit] = useState(40);
  const [serverOn, setServerOn] = useState<boolean | null>(null);
  const [windowLabel, setWindowLabel] = useState('8 AM–9 PM PT');
  const [abLabel, setAbLabel] = useState('A/B: standard openers');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [hot, setHot] = useState<LogRow[]>([]);
  const [optOuts, setOptOuts] = useState<LogRow[]>([]);
  const logRef = useRef({ onLog: (line: string) => setDetail(line) });

  const refresh = useCallback(async () => {
    try {
      const remote = await fetchAutomationStatus('macrorei');
      setServerOn(remote?.automationEnabled !== false);
    } catch {
      /* keep last */
    }
    try {
      const ab = await fetchAbStatus();
      setAbLabel(
        ab.winner
          ? `A/B winner: ${ab.winner}`
          : `A/B testing · fact ${ab.variants?.property_fact?.sends || 0} / gap ${ab.variants?.curiosity_gap?.sends || 0}`,
      );
    } catch {
      /* offline */
    }
    if (KeepAlive) {
      const status = await KeepAlive.getStatus().catch(() => null);
      if (status) {
        setSentToday(status.sentToday);
        if (status.target > 0) setDailyLimit(status.target);
        setRunning(Boolean(status.enabled));
      }
    }
    try {
      const [pending, log] = await Promise.all([fetchInboundDrafts('macrorei'), fetchInboundLog('macrorei')]);
      setDrafts(pending.drafts || []);
      const entries: LogRow[] = log.entries || [];
      setHot(entries.filter((row) => /hot|interest|offer|price|human/i.test(`${row.category} ${row.decision} ${row.reason}`)).slice(0, 6));
      setOptOuts(entries.filter((row) => /opt|stop|suppress|dnc/i.test(`${row.category} ${row.decision} ${row.reason}`)).slice(0, 4));
    } catch {
      /* inbox stays quiet if offline */
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void setActive('macrorei');
      void reloadLeads();
      void refresh();
    }, [refresh, reloadLeads, setActive]),
  );

  useEffect(() => {
    if (active?.dailySmsLimit) setDailyLimit(active.dailySmsLimit);
    if (active) {
      if (active.smsOpenerMode === 'ab_test') {
        setWindowLabel('Tue–Thu 10:00–11:30 AM PT (A/B test)');
      } else {
        const start = active.sendWindowStart ?? 8;
        const end = active.sendWindowEnd ?? 21;
        setWindowLabel(`${start}:00–${end}:00 ${businessZone(active)}`);
      }
    }
  }, [active]);

  useEffect(() => {
    const id = setInterval(() => void refresh(), 5000);
    return () => clearInterval(id);
  }, [refresh]);

  const start = async () => {
    setError('');
    setBusy(true);
    setDetail('Checking SMS permission…');
    try {
      const flags = await readPermissionFlags();
      if (!flags.SEND_SMS) {
        const ok = await ensureSmsPermissions();
        if (!ok) throw new Error('Allow SMS in Settings, then tap Start.');
      }
      await withTimeout(setActive('macrorei'), 12_000, 'Load MacroREI');
      await reloadLeads();
      const business = businesses.find((b) => b.id === 'macrorei') ?? active;
      if (!business) throw new Error('Business profile missing.');
      await syncNativeSnapshot(business, leads);
      await startServerAutomation(business.id);
      setServerOn(true);
      if (KeepAlive) {
        await runAllowAndStart({
          timeoutMs: 12_000,
          heartbeatWaitMs: 20_000,
          pollMs: 700,
          check: async () => ({ SEND_SMS: true, RECEIVE_SMS: false, READ_SMS: false, POST_NOTIFICATIONS: false }),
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
        if (KeepAlive.sendOneOutbound) {
          const sent = await KeepAlive.sendOneOutbound();
          const reason = typeof sent === 'boolean' ? (sent ? 'sent' : '') : sent?.reason;
          const ok = typeof sent === 'boolean' ? sent : Boolean(sent?.ok);
          setDetail(ok ? 'First text sent.' : describeOutboundReason(reason));
        }
      } else {
        await startAutomation({
          onLog: logRef.current.onLog,
          getBusiness: () => business,
          getLeads: () => leads,
          upsertLead,
        });
        await sendNextLeadNow({
          onLog: logRef.current.onLog,
          getBusiness: () => business,
          getLeads: () => leads,
          upsertLead,
        });
      }
      setRunning(true);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pause = async () => {
    setBusy(true);
    try {
      if (KeepAlive) await KeepAlive.stop();
      await stopAutomation();
      setRunning(false);
      setDetail('Auto SMS paused.');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.wrap}>
      <Text style={styles.heading}>Auto SMS</Text>
      <Text style={styles.sub}>Paced homeowner texts and smart replies. Contacts and personal messages stay off this screen.</Text>

      <View style={[styles.card, running && styles.cardOn]}>
        <Text style={styles.cardKicker}>{running ? 'Running' : 'Paused'}</Text>
        <Text style={styles.stat}>
          Sent today <Text style={styles.statEm}>{sentToday}</Text> / {dailyLimit}
        </Text>
        <Text style={styles.meta}>Send window: {windowLabel}</Text>
        <Text style={styles.meta}>{abLabel}</Text>
        <Text style={styles.meta}>Server: {serverOn === false ? 'OFF' : serverOn ? 'ON' : 'checking…'}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable
          style={[styles.primary, busy && styles.disabled]}
          disabled={busy}
          onPress={() => void (running ? pause() : start())}
        >
          {busy ? <ActivityIndicator color={INK} /> : <Text style={styles.primaryText}>{running ? 'Pause' : 'Start'}</Text>}
        </Pressable>
      </View>

      <Text style={styles.section}>Action needed</Text>
      {drafts.length === 0 && hot.length === 0 && optOuts.length === 0 ? (
        <Text style={styles.empty}>Nothing waiting. Hot replies and offer drafts will show up here.</Text>
      ) : null}

      {drafts.map((draft) => (
        <Pressable key={draft.id} style={styles.action} onPress={() => router.push(`/draft/${draft.id}`)}>
          <Text style={styles.actionKicker}>Offer draft</Text>
          <Text style={styles.actionTitle}>{draft.to || 'Homeowner reply'}</Text>
          <Text style={styles.actionBody} numberOfLines={2}>
            {draft.body || draft.inbound || 'Review and approve'}
          </Text>
        </Pressable>
      ))}

      {hot.map((row) => (
        <View key={row.id} style={styles.action}>
          <Text style={styles.actionKicker}>Hot lead</Text>
          <Text style={styles.actionTitle}>{row.from || 'Homeowner'}</Text>
          <Text style={styles.actionBody} numberOfLines={2}>
            {row.body || row.reason || 'Needs a call'}
          </Text>
        </View>
      ))}

      {optOuts.map((row) => (
        <View key={row.id} style={styles.actionMuted}>
          <Text style={styles.actionKicker}>Suppressed</Text>
          <Text style={styles.actionBody}>{row.from || 'Opt-out recorded'} — this property will not be texted again.</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: INK },
  wrap: { padding: 20, paddingBottom: 40 },
  heading: { color: '#fff', fontSize: 28, fontWeight: '800' },
  sub: { marginTop: 8, color: MUTED, lineHeight: 21 },
  card: { marginTop: 18, backgroundColor: CARD, borderRadius: 18, padding: 18, borderWidth: 1, borderColor: LINE },
  cardOn: { borderColor: AMBER },
  cardKicker: { color: GOLD, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  stat: { marginTop: 10, color: TEXT, fontSize: 18 },
  statEm: { color: '#fff', fontWeight: '800', fontSize: 22 },
  meta: { marginTop: 6, color: MUTED },
  detail: { marginTop: 10, color: '#fde68a' },
  error: { marginTop: 10, color: DANGER },
  primary: { marginTop: 16, backgroundColor: AMBER, borderRadius: 14, paddingVertical: 16, alignItems: 'center' },
  primaryText: { color: INK, fontWeight: '800', fontSize: 18 },
  disabled: { opacity: 0.7 },
  section: { marginTop: 24, marginBottom: 10, color: '#fff', fontSize: 18, fontWeight: '800' },
  empty: { color: MUTED, lineHeight: 20 },
  action: { backgroundColor: CARD, borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: LINE },
  actionMuted: { backgroundColor: '#0b1220', borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#1e293b' },
  actionKicker: { color: AMBER, fontWeight: '800', fontSize: 12, textTransform: 'uppercase' },
  actionTitle: { marginTop: 4, color: '#fff', fontWeight: '800', fontSize: 16 },
  actionBody: { marginTop: 4, color: TEXT, lineHeight: 20 },
});
