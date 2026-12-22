import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { KeepAlive } from './keepAlive';
import { requestOptionalPermission } from './permissions';

type Snapshot = Record<string, string>;

function flag(snapshot: Snapshot | null, key: string) {
  return snapshot?.[key] === 'granted' ? 'on' : 'needed';
}

export function ReplyCaptureBanner() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [note, setNote] = useState('');

  const refresh = useCallback(async () => {
    if (!KeepAlive?.permissionSnapshot) return;
    try {
      setSnapshot(await KeepAlive.permissionSnapshot());
    } catch {
      setSnapshot(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const grantListener = () => {
    KeepAlive?.openNotificationListenerSettings?.();
    setNote('Turn on Lead Agent in Notification access, then come back here.');
  };

  const grant = async (which: 'RECEIVE_SMS' | 'READ_SMS' | 'POST_NOTIFICATIONS' | 'READ_CONTACTS') => {
    await requestOptionalPermission(which);
    await refresh();
  };

  const syncHistory = async () => {
    if (!KeepAlive?.syncSmsHistory) return;
    setNote('Scanning SMS history…');
    try {
      if (snapshot?.READ_SMS !== 'granted') await requestOptionalPermission('READ_SMS');
      const n = await KeepAlive.syncSmsHistory();
      setNote(n ? `Synced ${n} missed homeowner SMS replies. Old messages are not auto-replied.` : 'No new missed SMS replies found.');
      await refresh();
    } catch (e) {
      setNote(String(e));
    }
  };

  const listenerOn = snapshot?.NOTIFICATION_LISTENER === 'granted';

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Homeowner reply capture</Text>
      <Text style={styles.body}>
        SMS replies use Receive SMS. RCS chats in Google Messages or Samsung Messages need Notification access.
        Missed SMS replies can be pulled from this phone’s inbox.
      </Text>
      <Text style={styles.meta}>
        Send {flag(snapshot, 'SEND_SMS')} · Receive {flag(snapshot, 'RECEIVE_SMS')} · Read {flag(snapshot, 'READ_SMS')} ·
        Contacts {flag(snapshot, 'READ_CONTACTS')} · Alerts {flag(snapshot, 'POST_NOTIFICATIONS')} · RCS{' '}
        {listenerOn ? 'on' : 'needed'}
      </Text>
      {!listenerOn ? (
        <Pressable style={styles.button} onPress={grantListener}>
          <Text style={styles.buttonText}>Grant notification access for RCS</Text>
        </Pressable>
      ) : null}
      {snapshot?.RECEIVE_SMS !== 'granted' ? (
        <Pressable style={styles.secondary} onPress={() => void grant('RECEIVE_SMS')}>
          <Text style={styles.secondaryText}>Allow Receive SMS</Text>
        </Pressable>
      ) : null}
      {snapshot?.READ_SMS !== 'granted' ? (
        <Pressable style={styles.secondary} onPress={() => void grant('READ_SMS')}>
          <Text style={styles.secondaryText}>Allow Read SMS</Text>
        </Pressable>
      ) : null}
      {snapshot?.READ_CONTACTS !== 'granted' ? (
        <Pressable style={styles.secondary} onPress={() => void grant('READ_CONTACTS')}>
          <Text style={styles.secondaryText}>Allow contacts</Text>
        </Pressable>
      ) : null}
      <Pressable style={styles.button} onPress={() => void syncHistory()}>
        <Text style={styles.buttonText}>Scan / sync SMS history</Text>
      </Pressable>
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, padding: 12, marginTop: 12, backgroundColor: '#f8fafc' },
  title: { fontWeight: '800', fontSize: 16, color: '#0f172a' },
  body: { marginTop: 6, color: '#475569', lineHeight: 20 },
  meta: { marginTop: 8, color: '#334155', fontSize: 12 },
  button: { marginTop: 10, backgroundColor: '#1e4d2b', borderRadius: 8, padding: 10, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700' },
  secondary: { marginTop: 8, borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 8, padding: 10, alignItems: 'center' },
  secondaryText: { color: '#0f172a', fontWeight: '700' },
  note: { marginTop: 8, color: '#1e4d2b' },
});
