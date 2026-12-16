import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { approveInboundDraft, fetchInboundDrafts } from '../../lib/api';

export default function DraftScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [body, setBody] = useState('');
  const [status, setStatus] = useState('Loading draft…');

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchInboundDrafts('macrorei');
        const draft = (data.drafts || []).find((row: { id: string }) => row.id === id);
        if (!draft) {
          setStatus('That draft is no longer waiting.');
          return;
        }
        setBody(draft.body || '');
        setStatus(draft.to || '');
      } catch (e) {
        setStatus(String(e));
      }
    })();
  }, [id]);

  const approve = async () => {
    if (!id) return;
    setStatus('Approving…');
    try {
      await approveInboundDraft('macrorei', id, body);
      setStatus('Approved. It sends from this phone inside 8 AM–9 PM Pacific.');
      setTimeout(() => router.replace('/'), 600);
    } catch (e) {
      setStatus(String(e));
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Edit reply</Text>
      <Text style={styles.status}>{status}</Text>
      <TextInput style={styles.input} multiline value={body} onChangeText={setBody} />
      <Pressable style={styles.button} onPress={() => void approve()}>
        <Text style={styles.buttonText}>Approve</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#0f172a', padding: 20, paddingTop: 48 },
  title: { color: '#fff', fontSize: 24, fontWeight: '800' },
  status: { color: '#fde68a', marginTop: 8 },
  input: {
    marginTop: 16,
    minHeight: 140,
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    padding: 12,
    color: '#fff',
    textAlignVertical: 'top',
  },
  button: { marginTop: 16, backgroundColor: '#f5b942', borderRadius: 12, padding: 14, alignItems: 'center' },
  buttonText: { fontWeight: '800' },
});