import { useCallback, useEffect, useState } from 'react';
import { FlatList, Linking, Pressable, Text, TextInput, View } from 'react-native';

import { theme } from '@/constants/theme';
import { pickCsvText } from '@/lib/pickCsvFile';
import { batchCount, parseSkipTraceCsv, TRACERFY_BATCH_SIZE, type SkipTraceRecord } from '@/lib/skipTraceCsv';
import {
  dialPhone,
  formatPhone,
  subscribeTracerfyProgress,
  textPhone,
  tracerfyBridgeAvailable,
  tracerfyGetResults,
  tracerfyHasApiKey,
  tracerfyRunBatch,
  tracerfySetApiKey,
  tracerfyTestKey,
  type TracerfyResultRow,
} from '@/lib/tracerfy';

type Row = SkipTraceRecord & {
  phones: string[];
  miss: boolean | null;
  billed: boolean | null;
};

function toRow(record: SkipTraceRecord): Row {
  return { ...record, phones: [], miss: null, billed: null };
}

function displayName(row: Row): string {
  const name = `${row.first_name} ${row.last_name}`.trim();
  return name || 'Owner';
}

export default function SkipTraceScreen() {
  const [apiKey, setApiKey] = useState('');
  const [keySaved, setKeySaved] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('Paste your Tracerfy API key, then Test Key before you trace.');
  const [statusKind, setStatusKind] = useState<'info' | 'ok' | 'bad'>('info');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [fileName, setFileName] = useState('');
  const bridge = tracerfyBridgeAvailable();

  useEffect(() => {
    if (!bridge) return;
    void tracerfyHasApiKey()
      .then((saved) => {
        if (saved) {
          setKeySaved(true);
          setStatus('A Tracerfy key is saved on this device. Test Key checks it without spending credits.');
        }
      })
      .catch(() => undefined);
  }, [bridge]);

  const note = useCallback((text: string, kind: 'info' | 'ok' | 'bad' = 'info') => {
    setStatus(text);
    setStatusKind(kind);
  }, []);

  const saveKey = useCallback(async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      note('Paste the Tracerfy API key from your account settings.', 'bad');
      return;
    }
    setBusy(true);
    try {
      await tracerfySetApiKey(trimmed);
      setKeySaved(true);
      setApiKey('');
      note('Key saved on this device. It is not stored in the app source.', 'ok');
    } catch (e) {
      note(e instanceof Error ? e.message : 'Could not save the key.', 'bad');
    } finally {
      setBusy(false);
    }
  }, [apiKey, note]);

  const testKey = useCallback(async () => {
    setBusy(true);
    try {
      if (apiKey.trim() && tracerfyBridgeAvailable()) {
        await tracerfySetApiKey(apiKey.trim());
        setKeySaved(true);
        setApiKey('');
      }
      const result = await tracerfyTestKey();
      const balance = typeof result.balance === 'number' ? ` Balance: ${result.balance} credits.` : '';
      note(`${result.message}${balance}`, result.ok ? 'ok' : 'bad');
    } catch (e) {
      note(e instanceof Error ? e.message : 'Key check failed.', 'bad');
    } finally {
      setBusy(false);
    }
  }, [apiKey, note]);

  const loadCsv = useCallback(async () => {
    setBusy(true);
    try {
      const file = await pickCsvText();
      if (!file) {
        note('No CSV selected.', 'info');
        return;
      }
      const parsed = parseSkipTraceCsv(file.text);
      if (!parsed.records.length) {
        note(parsed.errors[0] || 'No usable rows in that CSV.', 'bad');
        setRows([]);
        return;
      }
      setRows(parsed.records.map(toRow));
      setFileName(file.name);
      const batches = batchCount(parsed.records.length);
      const skipped = parsed.skipped ? ` ${parsed.skipped} row(s) skipped (missing street, city, or state).` : '';
      note(
        `Loaded ${parsed.records.length} rows from ${file.name}.${skipped} Trace sends them in ${batches} batch(es) of up to ${TRACERFY_BATCH_SIZE}. Misses are flagged and are not billed.`,
        'ok',
      );
    } catch (e) {
      note(e instanceof Error ? e.message : 'Could not load that CSV.', 'bad');
    } finally {
      setBusy(false);
    }
  }, [note]);

  const applyResults = useCallback(
    (resultRows: TracerfyResultRow[]) => {
      setRows(
        resultRows.map((row) => ({
          first_name: row.first_name,
          last_name: row.last_name,
          address: row.address,
          city: row.city,
          state: row.state,
          zip: row.zip,
          mail_address: row.mail_address,
          mail_city: row.mail_city,
          mail_state: row.mail_state,
          mailing_zip: row.mailing_zip,
          phones: row.phones ?? [],
          miss: Boolean(row.miss),
          billed: Boolean(row.billed),
        })),
      );
    },
    [],
  );

  const refreshResults = useCallback(async () => {
    setBusy(true);
    try {
      const result = await tracerfyGetResults();
      if (!result.ok) {
        note(result.message, 'bad');
        return;
      }
      if (result.pending) {
        note(result.message || 'Tracerfy is still processing this batch.', 'info');
        return;
      }
      if (result.rows) applyResults(result.rows);
      note(result.message, 'ok');
    } catch (e) {
      note(e instanceof Error ? e.message : 'Could not read results.', 'bad');
    } finally {
      setBusy(false);
    }
  }, [applyResults, note]);

  const traceList = useCallback(async () => {
    if (!rows.length) {
      note('Load a CSV first.', 'bad');
      return;
    }
    setBusy(true);
    const stop = subscribeTracerfyProgress((event) => {
      const label = event.status === 'submitted' ? 'submitted' : event.status === 'failed' ? 'failed' : 'sending';
      note(`Batch ${event.chunk} of ${event.chunks} (${event.rows} records) ${label}.`, label === 'failed' ? 'bad' : 'info');
    });
    try {
      const payload = rows.map(({ phones: _phones, miss: _miss, billed: _billed, ...record }) => record);
      const batch = await tracerfyRunBatch(payload);
      note(batch.message, batch.ok ? 'info' : 'bad');
      if (!batch.ok && !batch.queues?.length) return;
      const result = await tracerfyGetResults(batch.queues?.map((q) => q.id));
      if (result.pending) {
        note(`${batch.message} ${result.message}`, 'info');
        return;
      }
      if (result.rows) applyResults(result.rows);
      if (result.ok) note(result.message, 'ok');
      else note(result.message, 'bad');
    } catch (e) {
      note(e instanceof Error ? e.message : 'Skip trace failed.', 'bad');
    } finally {
      stop();
      setBusy(false);
    }
  }, [applyResults, note, rows]);

  const onCall = useCallback(
    async (row: Row) => {
      const phone = row.phones[0];
      if (!phone) return;
      try {
        await dialPhone(phone);
      } catch (e) {
        note(e instanceof Error ? e.message : 'Could not open the dialer.', 'bad');
      }
    },
    [note],
  );

  const onText = useCallback(
    async (row: Row) => {
      const phone = row.phones[0];
      if (!phone) return;
      try {
        const path = await textPhone(phone, message);
        note(path === 'sms' ? `Text sent to ${formatPhone(phone)}.` : `Opened the text composer for ${formatPhone(phone)}.`, 'ok');
      } catch (e) {
        note(e instanceof Error ? e.message : 'Could not send that text.', 'bad');
      }
    },
    [message, note],
  );

  const statusColor =
    statusKind === 'ok' ? theme.colors.success : statusKind === 'bad' ? theme.colors.danger : theme.colors.steel;

  return (
    <View className="flex-1 bg-hive-bg">
      <FlatList
        data={rows}
        keyExtractor={(item, index) => `${item.address}|${item.zip}|${index}`}
        contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 12 }}
        ListHeaderComponent={
          <View className="gap-3 pb-2">
            <Text className="text-2xl font-bold text-hive-mist">Skip trace</Text>
            <Text className="text-base text-hive-steel">
              Paste a Tracerfy API key to save it on this phone. The key is not built into the app. Test Key hits Tracerfy&apos;s account status before a batch can spend credits.
            </Text>
            {!bridge ? (
              <Text className="text-sm text-hive-amberDim">
                This preview can load a CSV and show Call / Text. Saving the key, Test Key, and the batch itself run in the Android lead-agent build.
              </Text>
            ) : null}
            <TextInput
              value={apiKey}
              onChangeText={setApiKey}
              placeholder={keySaved ? 'Key saved — paste a new one to replace it' : 'Tracerfy API key'}
              placeholderTextColor={theme.colors.steel}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              className="min-h-[52px] rounded-sm border border-hive-border bg-hive-card px-4 text-base text-hive-mist"
            />
            <View className="flex-row gap-2">
              <Pressable
                disabled={busy}
                onPress={() => void saveKey()}
                className="min-h-[52px] flex-1 items-center justify-center rounded-sm bg-hive-navy px-3 active:opacity-80"
              >
                <Text className="text-base font-bold text-white">Save key</Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => void testKey()}
                className="min-h-[52px] flex-1 items-center justify-center rounded-sm border border-hive-navy bg-hive-card px-3 active:opacity-80"
              >
                <Text className="text-base font-bold text-hive-navy">Test Key</Text>
              </Pressable>
            </View>
            <Pressable
              disabled={busy}
              onPress={() => void loadCsv()}
              className="min-h-[52px] items-center justify-center rounded-sm bg-hive-amber px-3 active:opacity-80"
            >
              <Text className="text-base font-bold text-white">Load CSV</Text>
            </Pressable>
            <TextInput
              value={message}
              onChangeText={setMessage}
              placeholder="Text message (sent with the phone SMS app)"
              placeholderTextColor={theme.colors.steel}
              multiline
              className="min-h-[72px] rounded-sm border border-hive-border bg-hive-card px-4 py-3 text-base text-hive-mist"
            />
            <View className="flex-row gap-2">
              <Pressable
                disabled={busy || rows.length === 0}
                onPress={() => void traceList()}
                className="min-h-[52px] flex-1 items-center justify-center rounded-sm bg-hive-navy px-3 active:opacity-80"
              >
                <Text className="text-base font-bold text-white">
                  {rows.length ? `Trace ${rows.length}` : 'Trace list'}
                </Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => void refreshResults()}
                className="min-h-[52px] flex-1 items-center justify-center rounded-sm border border-hive-border bg-hive-elevated px-3 active:opacity-80"
              >
                <Text className="text-base font-bold text-hive-mist">Refresh results</Text>
              </Pressable>
            </View>
            <Text className="text-sm" style={{ color: statusColor }}>
              {status}
            </Text>
            {fileName ? <Text className="text-xs text-hive-steel">{fileName}</Text> : null}
            <Pressable onPress={() => void Linking.openURL('https://www.tracerfy.com/skip-tracing-api-documentation/')}>
              <Text className="text-sm font-bold text-hive-navy">Tracerfy API docs</Text>
            </Pressable>
          </View>
        }
        renderItem={({ item }) => {
          const phone = item.phones[0];
          const where = [item.address, item.city, item.state, item.zip].filter(Boolean).join(', ');
          return (
            <View className="rounded-sm border border-hive-border bg-hive-elevated px-4 py-4">
              <View className="flex-row items-start justify-between gap-3">
                <Text className="flex-1 text-lg font-bold text-hive-mist">{displayName(item)}</Text>
                {item.miss === true ? (
                  <Text className="text-xs font-bold uppercase text-hive-steel">Miss · not billed</Text>
                ) : item.miss === false ? (
                  <Text className="text-xs font-bold uppercase text-hive-success">Hit</Text>
                ) : null}
              </View>
              <Text className="mt-1 text-sm text-hive-steel">{where}</Text>
              <Text className="mt-2 text-base text-hive-mist">{phone ? formatPhone(phone) : 'No phone yet'}</Text>
              {item.phones.length > 1 ? (
                <Text className="mt-1 text-xs text-hive-steel">
                  Also {item.phones.slice(1).map((p) => formatPhone(p)).join(', ')}
                </Text>
              ) : null}
              <View className="mt-3 flex-row gap-2">
                <Pressable
                  disabled={!phone}
                  onPress={() => void onCall(item)}
                  style={{ opacity: phone ? 1 : 0.4 }}
                  className="min-h-[48px] flex-1 items-center justify-center rounded-sm bg-hive-navy active:opacity-80"
                >
                  <Text className="text-base font-bold text-white">Call</Text>
                </Pressable>
                <Pressable
                  disabled={!phone}
                  onPress={() => void onText(item)}
                  style={{ opacity: phone ? 1 : 0.4 }}
                  className="min-h-[48px] flex-1 items-center justify-center rounded-sm border border-hive-navy bg-hive-card active:opacity-80"
                >
                  <Text className="text-base font-bold text-hive-navy">Text</Text>
                </Pressable>
              </View>
            </View>
          );
        }}
        ListEmptyComponent={
          <Text className="text-base text-hive-steel">Load a CSV of addresses to skip trace. A 300-row file is sent as three batches of 100.</Text>
        }
      />
    </View>
  );
}
