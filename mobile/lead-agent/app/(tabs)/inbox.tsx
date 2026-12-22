import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { approveInboundDraft, fetchInboundDrafts, fetchInboundLog } from '../../lib/api';
import { useApp } from '../../lib/context';
import { ReplyCaptureBanner } from '../../lib/ReplyCaptureBanner';

type LogRow = {
  id: string;
  from?: string;
  body?: string;
  category?: string;
  decision?: string;
  reason?: string;
  reply?: string;
  confidence?: number;
};

type DraftRow = {
  id: string;
  to?: string;
  body?: string;
  inbound?: string;
};

export default function InboxScreen() {
  const { active } = useApp();
  const [entries, setEntries] = useState<LogRow[]>([]);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    const businessId = active?.id || 'macrorei';
    setStatus('Loading…');
    try {
      const [log, pending] = await Promise.all([
        fetchInboundLog(businessId),
        fetchInboundDrafts(businessId),
      ]);
      setEntries(log.entries || []);
      const rows = pending.drafts || [];
      setDrafts(rows);
      setEdits((prev) => {
        const next = { ...prev };
        for (const row of rows) if (next[row.id] == null) next[row.id] = row.body || '';
        return next;
      });
      setStatus(`${(log.entries || []).length} logged`);
    } catch (e) {
      setStatus(String(e));
    }
  }, [active?.id]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const approve = async (draft: DraftRow) => {
    const businessId = active?.id || 'macrorei';
    setStatus('Approving…');
    try {
      await approveInboundDraft(businessId, draft.id, edits[draft.id] || draft.body || '');
      setStatus('Approved. It sends from this phone inside 8 AM–9 PM Pacific.');
      await load();
    } catch (e) {
      setStatus(String(e));
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>Inbound replies</Text>
      <ReplyCaptureBanner />
      <Text style={styles.hint}>{status}</Text>
      <Pressable style={styles.button} onPress={() => void load()}>
        <Text style={styles.buttonText}>Refresh</Text>
      </Pressable>

      <Text style={styles.section}>Waiting for approval</Text>
      {drafts.length === 0 ? <Text style={styles.hint}>No drafts.</Text> : null}
      {drafts.map((draft) => (
        <View key={draft.id} style={styles.card}>
          <Text style={styles.meta}>{draft.to}</Text>
          <Text style={styles.body}>{draft.inbound}</Text>
          <TextInput
            style={styles.input}
            multiline
            value={edits[draft.id] ?? draft.body ?? ''}
            onChangeText={(text) => setEdits((prev) => ({ ...prev, [draft.id]: text }))}
          />
          <Pressable style={styles.button} onPress={() => void approve(draft)}>
            <Text style={styles.buttonText}>Approve</Text>
          </Pressable>
        </View>
      ))}

      <Text style={styles.section}>Log</Text>
      {entries.map((row) => (
        <View key={row.id} style={styles.card}>
          <Text style={styles.meta}>
            {row.category || 'other'} · {row.decision || 'skipped'}
            {row.reason ? ` · ${row.reason}` : ''}
          </Text>
          <Text style={styles.meta}>{row.from}</Text>
          <Text style={styles.body}>{row.body}</Text>
          {row.reply ? <Text style={styles.reply}>{row.reply}</Text> : null}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 48, paddingBottom: 40, backgroundColor: '#fff' },
  title: { fontSize: 22, fontWeight: '800' },
  section: { fontWeight: '800', marginTop: 20, marginBottom: 8 },
  hint: { color: '#64748b', marginTop: 6 },
  card: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, padding: 12, marginTop: 10 },
  meta: { color: '#475569', fontSize: 12, marginBottom: 4 },
  body: { color: '#0f172a', fontSize: 15 },
  reply: { marginTop: 8, color: '#1e4d2b' },
  input: { borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 8, padding: 8, minHeight: 70, marginTop: 8 },
  button: { marginTop: 10, backgroundColor: '#1e4d2b', borderRadius: 8, padding: 10, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700' },
});
