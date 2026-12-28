import { useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  apiFetchBusinesses,
  checkLeadAgentHealth,
  fetchSkipTraceStatus,
  fetchAbStatus,
  fetchTokenUsage,
  refreshBusinessRag,
  saveFullBusiness,
} from '../../lib/api';
import { AMBER, CARD, INK, LINE, MUTED, TEXT } from '../../lib/brand';
import { useApp } from '../../lib/context';
import { KeepAlive, syncNativeSnapshot } from '../../lib/keepAlive';
import { ReplyCaptureBanner } from '../../lib/ReplyCaptureBanner';
import {
  getApiBase,
  getAuthToken,
  getDeviceSecret,
  getDeviceUid,
  setApiBase,
  setAuthToken,
  setDeviceSecret,
  setDeviceUid,
} from '../../lib/storage';
import type { Business } from '../../lib/types';

const WORK_MODE_KEY = 'leadagent.workModeOn';

export default function SettingsScreen() {
  const { active, updateBusiness, workspace, signInWithGoogle, signOutGoogle, refresh, leads } = useApp();
  const [greeting, setGreeting] = useState('');
  const [knowledge, setKnowledge] = useState('');
  const [escalation, setEscalation] = useState('');
  const [limit, setLimit] = useState('40');
  const [suggested, setSuggested] = useState('25');
  const [minDelay, setMinDelay] = useState('0.5');
  const [maxDelay, setMaxDelay] = useState('1.5');
  const [windowStart, setWindowStart] = useState('8');
  const [windowEnd, setWindowEnd] = useState('21');
  const [provider, setProvider] = useState<'phone' | 'twilio'>('phone');
  const [twilioSid, setTwilioSid] = useState('');
  const [twilioFrom, setTwilioFrom] = useState('');
  const [twilioToken, setTwilioToken] = useState('');
  const [apiBase, setApiBaseState] = useState('https://aibhive.com');
  const [token, setToken] = useState('');
  const [deviceSecret, setDeviceSecretState] = useState('');
  const [deviceUid, setDeviceUidState] = useState('');
  const [serverStatus, setServerStatus] = useState('');
  const [agentOn, setAgentOn] = useState(true);
  const [automationOn, setAutomationOn] = useState(true);
  const [autoRepliesOn, setAutoRepliesOn] = useState(true);
  const [autoCap, setAutoCap] = useState('40');
  const [contactTags, setContactTags] = useState('Buyer, Seller, Lead, Agent, Caller');
  const [workOn, setWorkOn] = useState(false);
  const [heartbeat, setHeartbeat] = useState('');
  const [traceSpend, setTraceSpend] = useState('');
  const [openerMode, setOpenerMode] = useState<'standard' | 'ab_test'>('standard');
  const [abStatus, setAbStatus] = useState('');
  const [tokenLine, setTokenLine] = useState('');

  useEffect(() => {
    if (!active) return;
    setGreeting(active.greeting || '');
    setKnowledge(active.knowledge || '');
    setEscalation(active.escalationMessage || '');
    setLimit(String(active.dailySmsLimit || 40));
    setSuggested(String(active.dailySmsSuggested || 25));
    setMinDelay(String(active.minDelayMinutes ?? 0.5));
    setMaxDelay(String(active.maxDelayMinutes ?? 1.5));
    setWindowStart(String(active.sendWindowStart ?? 8));
    setWindowEnd(String(active.sendWindowEnd ?? 21));
    setOpenerMode(active.smsOpenerMode === 'ab_test' ? 'ab_test' : 'standard');
    setProvider(active.smsProvider || 'phone');
    setTwilioSid(active.twilioSid || '');
    setTwilioFrom(active.twilioFrom || '');
    setAgentOn(active.agentEnabled !== false);
    setAutomationOn(active.automationEnabled !== false);
    setAutoRepliesOn(active.autoRepliesEnabled !== false);
    setAutoCap(String(active.autoReplyDailyCap || 40));
    setContactTags((active.autoReplyContactTags || ['Buyer', 'Seller', 'Lead', 'Agent', 'Caller']).join(', '));
  }, [active?.id]);

  useEffect(() => {
    void (async () => {
      setApiBaseState(await getApiBase());
      setToken((await getAuthToken()) || '');
      setDeviceSecretState((await getDeviceSecret()) || '');
      setDeviceUidState((await getDeviceUid()) || '');
      setWorkOn((await AsyncStorage.getItem(WORK_MODE_KEY)) === '1');
      if (KeepAlive) {
        const st = await KeepAlive.getStatus().catch(() => null);
        if (st) {
          setHeartbeat(
            st.lastHeartbeatOk
              ? `Heartbeat ok${st.lastHeartbeatHttp ? ` (HTTP ${st.lastHeartbeatHttp})` : ''}`
              : st.lastHeartbeatError || 'No heartbeat yet',
          );
        }
      }
      try {
        const spend = await fetchSkipTraceStatus(active?.id || 'macrorei');
        setTraceSpend(`Tracerfy today $${Number(spend.spentTodayUsd || 0).toFixed(2)} of $${Number(spend.dailySpendCapUsd || 10).toFixed(2)}`);
      } catch (e) {
        setTraceSpend(String(e));
      }
      try {
        const ab = await fetchAbStatus();
        setAbStatus(
          `A/B winner: ${ab.winner || 'testing'} · fact ${Math.round((ab.variants?.property_fact?.replyRate || 0) * 100)}% · gap ${Math.round((ab.variants?.curiosity_gap?.replyRate || 0) * 100)}%`,
        );
      } catch {
        setAbStatus('A/B status unavailable offline.');
      }
      try {
        const tokens = await fetchTokenUsage();
        setTokenLine(
          `Grok today: ${tokens.requestCount || 0} calls · ${tokens.totalTokens || 0} tokens · ${tokens.quotaPct || 0}% of quota`,
        );
      } catch {
        setTokenLine('Token counter unavailable offline.');
      }
    })();
  }, [active?.id]);

  const save = async () => {
    if (!active) return;
    const patch: Partial<Business> = {
      greeting,
      knowledge,
      escalationMessage: escalation,
      dailySmsLimit: Number(limit) || 40,
      dailySmsSuggested: Number(suggested) || 25,
      minDelayMinutes: Number(minDelay) || 0.5,
      maxDelayMinutes: Number(maxDelay) || 1.5,
      sendWindowStart: Number(windowStart) || 8,
      sendWindowEnd: Number(windowEnd) || 21,
      smsOpenerMode: openerMode,
      smsProvider: provider,
      twilioSid,
      twilioFrom,
      agentEnabled: agentOn,
      automationEnabled: automationOn,
      autoRepliesEnabled: autoRepliesOn,
      autoReplyDailyCap: Number(autoCap) || 40,
      autoReplyContactTags: contactTags.split(',').map((tag) => tag.trim()).filter(Boolean),
    };
    await updateBusiness(patch);
    try {
      const remote = await apiFetchBusinesses();
      const found = (remote.businesses || []).find((b: Business) => b.id === active.id);
      const base = found ? { ...active, ...found } : active;
      await saveFullBusiness(base, { ...patch, ...(twilioToken ? { twilioToken } : {}) } as Partial<Business>);
      setServerStatus('Saved.');
    } catch (e) {
      setServerStatus(`Not saved on the server: ${String(e)}`);
      return;
    }
    await setApiBase(apiBase);
    await setAuthToken(token || null);
    await setDeviceSecret(deviceSecret || null);
    await setDeviceUid(deviceUid || null);
    await syncNativeSnapshot({ ...active, ...patch }, leads);
    setServerStatus('Saved.');
  };

  const testServer = async () => {
    setServerStatus('Checking…');
    try {
      await setApiBase(apiBase);
      await setDeviceSecret(deviceSecret || null);
      const h = await checkLeadAgentHealth();
      if (!h.ok) throw new Error('health failed');
      setServerStatus(h.grok ? 'Server OK · Grok configured' : 'Server OK · add XAI_API_KEY on server for Grok');
    } catch (e) {
      setServerStatus(String(e));
    }
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <Text style={styles.title}>Settings</Text>
      <Text style={styles.hint}>Permissions, pacing, auto-reply rules, and diagnostics. Everyday calling and texting stay on the other tabs.</Text>

      <Text style={styles.section}>Access this phone needs</Text>
      <Text style={styles.hint}>
        The app reads SMS, RCS notifications, and contacts in the background so auto-replies and hot-lead alerts keep working. Those messages are not listed here.
      </Text>
      <ReplyCaptureBanner />

      <Text style={styles.section}>Auto-reply rules</Text>
      <View style={styles.row}>
        <Text style={styles.labelInline}>Agent auto-reply</Text>
        <Switch value={agentOn} onValueChange={setAgentOn} />
      </View>
      <View style={styles.row}>
        <Text style={styles.labelInline}>Cold outbound automation</Text>
        <Switch value={automationOn} onValueChange={setAutomationOn} />
      </View>
      <View style={styles.row}>
        <Text style={styles.labelInline}>Auto-replies</Text>
        <Switch value={autoRepliesOn} onValueChange={setAutoRepliesOn} />
      </View>
      <Text style={styles.hint}>
        Replies only to real-estate and job seekers. Personal contacts are skipped unless the name includes Buyer, Seller, Lead, Agent, or Caller. Window 8 AM–9 PM PT, 40/day, 2 per contact / 24h.
      </Text>
      <Text style={styles.label}>Auto-reply cap per day</Text>
      <TextInput style={styles.input} keyboardType="number-pad" value={autoCap} onChangeText={setAutoCap} />
      <Text style={styles.label}>Contact tags that may be auto-replied</Text>
      <TextInput style={styles.input} value={contactTags} onChangeText={setContactTags} />

      <Text style={styles.section}>Pacing</Text>
      <Text style={styles.label}>Daily SMS max</Text>
      <TextInput style={styles.input} keyboardType="number-pad" value={limit} onChangeText={setLimit} />
      <Text style={styles.label}>Suggested daily sends</Text>
      <TextInput style={styles.input} keyboardType="number-pad" value={suggested} onChangeText={setSuggested} />
      <Text style={styles.label}>Min delay (minutes)</Text>
      <TextInput style={styles.input} keyboardType="decimal-pad" value={minDelay} onChangeText={setMinDelay} />
      <Text style={styles.label}>Max delay (minutes)</Text>
      <TextInput style={styles.input} keyboardType="decimal-pad" value={maxDelay} onChangeText={setMaxDelay} />
      <Text style={styles.label}>Send window start hour</Text>
      <TextInput style={styles.input} keyboardType="number-pad" value={windowStart} onChangeText={setWindowStart} />
      <Text style={styles.label}>Send window end hour</Text>
      <TextInput style={styles.input} keyboardType="number-pad" value={windowEnd} onChangeText={setWindowEnd} />
      <Text style={styles.section}>SMS opener A/B test</Text>
      <Text style={styles.hint}>
        Standard keeps the usual weekday/weekend send window. A/B test sends property-specific openers under 120 characters, Tuesday–Thursday 10:00–11:30 AM Pacific.
      </Text>
      <View style={styles.row}>
        <Pressable style={[styles.chip, openerMode === 'standard' && styles.chipOn]} onPress={() => setOpenerMode('standard')}>
          <Text style={styles.chipText}>Standard</Text>
        </Pressable>
        <Pressable style={[styles.chip, openerMode === 'ab_test' && styles.chipOn]} onPress={() => setOpenerMode('ab_test')}>
          <Text style={styles.chipText}>A/B test window</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>{abStatus || 'A/B status loads from the server.'}</Text>
      <Text style={styles.hint}>{tokenLine}</Text>

      <Text style={styles.section}>Messages</Text>
      <Text style={styles.label}>Greeting (first SMS)</Text>
      <TextInput style={styles.area} multiline value={greeting} onChangeText={setGreeting} />
      <Text style={styles.label}>AI training / company knowledge</Text>
      <TextInput style={styles.area} multiline value={knowledge} onChangeText={setKnowledge} />
      <Text style={styles.label}>Escalation message</Text>
      <TextInput style={styles.area} multiline value={escalation} onChangeText={setEscalation} />

      <Text style={styles.section}>Work Mode</Text>
      <Text style={styles.hint}>This switch is a reminder only. Turn on carrier call forwarding yourself if you want Grok to answer missed calls.</Text>
      <View style={styles.row}>
        <Text style={styles.labelInline}>Work Mode reminder</Text>
        <Switch
          value={workOn}
          onValueChange={(value) => {
            setWorkOn(value);
            void AsyncStorage.setItem(WORK_MODE_KEY, value ? '1' : '0');
          }}
        />
      </View>
      <Pressable style={styles.chip} onPress={() => void Linking.openURL('tel:*72+15413212630%23')}>
        <Text style={styles.chipText}>Dial *72 to forward calls</Text>
      </Pressable>
      <Pressable style={styles.chip} onPress={() => void Linking.openURL('tel:*73%23')}>
        <Text style={styles.chipText}>Dial *73 to cancel forwarding</Text>
      </Pressable>

      <Text style={styles.section}>SMS provider</Text>
      <View style={styles.row}>
        <Pressable style={[styles.chip, provider === 'phone' && styles.chipOn]} onPress={() => setProvider('phone')}>
          <Text style={styles.chipText}>My cell phone</Text>
        </Pressable>
        <Pressable style={[styles.chip, provider === 'twilio' && styles.chipOn]} onPress={() => setProvider('twilio')}>
          <Text style={styles.chipText}>Twilio</Text>
        </Pressable>
      </View>
      {provider === 'twilio' ? (
        <>
          <TextInput style={styles.input} placeholder="Twilio Account SID" placeholderTextColor={MUTED} value={twilioSid} onChangeText={setTwilioSid} />
          <TextInput style={styles.input} placeholder="Twilio From Number" placeholderTextColor={MUTED} value={twilioFrom} onChangeText={setTwilioFrom} />
          <TextInput style={styles.input} placeholder="Twilio Auth Token" placeholderTextColor={MUTED} secureTextEntry value={twilioToken} onChangeText={setTwilioToken} />
        </>
      ) : null}

      <Text style={styles.section}>Team</Text>
      {workspace?.email ? (
        <Text style={styles.hint}>
          Signed in: {workspace.email} · {workspace.role}
        </Text>
      ) : (
        <Text style={styles.hint}>Not signed in with Google (device mode).</Text>
      )}
      <View style={styles.row}>
        <Pressable style={styles.chip} onPress={() => void signInWithGoogle().then(() => refresh())}>
          <Text style={styles.chipText}>Sign in with Google</Text>
        </Pressable>
        <Pressable style={styles.chip} onPress={() => void signOutGoogle().then(() => refresh())}>
          <Text style={styles.chipText}>Sign out</Text>
        </Pressable>
      </View>

      <Text style={styles.section}>Diagnostics</Text>
      <Text style={styles.hint}>{heartbeat || 'Heartbeat unavailable on this device.'}</Text>
      <Text style={styles.hint}>{traceSpend}</Text>
      <TextInput style={styles.input} placeholder="API base URL" placeholderTextColor={MUTED} value={apiBase} onChangeText={setApiBaseState} />
      <TextInput style={styles.input} placeholder="Device secret" placeholderTextColor={MUTED} secureTextEntry value={deviceSecret} onChangeText={setDeviceSecretState} />
      <TextInput style={styles.input} placeholder="Owner Firebase UID" placeholderTextColor={MUTED} autoCapitalize="none" value={deviceUid} onChangeText={setDeviceUidState} />
      <TextInput style={styles.input} placeholder="Firebase auth token" placeholderTextColor={MUTED} value={token} onChangeText={setToken} />
      <View style={styles.row}>
        <Pressable style={styles.chip} onPress={() => void testServer()}>
          <Text style={styles.chipText}>Test server</Text>
        </Pressable>
        <Pressable
          style={styles.chip}
          onPress={() => {
            if (!active) return;
            void refreshBusinessRag(active.id).then((r) => setServerStatus(`RAG refreshed (${r.chars} chars)`)).catch((e) => setServerStatus(String(e)));
          }}
        >
          <Text style={styles.chipText}>Refresh RAG</Text>
        </Pressable>
      </View>
      {serverStatus ? <Text style={styles.hint}>{serverStatus}</Text> : null}
      <Pressable style={styles.save} onPress={() => void save()}>
        <Text style={styles.saveText}>Save settings</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: INK },
  container: { padding: 16, paddingBottom: 48 },
  title: { fontSize: 28, fontWeight: '800', color: '#fff', marginBottom: 8 },
  label: { fontWeight: '700', marginTop: 12, marginBottom: 6, color: TEXT },
  labelInline: { color: TEXT, fontWeight: '700', flex: 1, paddingRight: 8 },
  input: { borderWidth: 1, borderColor: LINE, borderRadius: 10, padding: 10, color: '#fff', backgroundColor: CARD },
  area: { borderWidth: 1, borderColor: LINE, borderRadius: 10, padding: 10, minHeight: 80, textAlignVertical: 'top', color: '#fff', backgroundColor: CARD },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, gap: 8, flexWrap: 'wrap' },
  chip: { padding: 10, backgroundColor: CARD, borderRadius: 10, borderWidth: 1, borderColor: LINE, marginTop: 8 },
  chipOn: { backgroundColor: AMBER },
  chipText: { color: TEXT, fontWeight: '700' },
  section: { fontWeight: '800', marginTop: 24, marginBottom: 8, color: AMBER, fontSize: 16 },
  hint: { color: MUTED, fontSize: 13, marginBottom: 8, lineHeight: 19 },
  save: { backgroundColor: AMBER, padding: 16, borderRadius: 12, alignItems: 'center', marginTop: 16 },
  saveText: { color: INK, fontWeight: '800' },
});
