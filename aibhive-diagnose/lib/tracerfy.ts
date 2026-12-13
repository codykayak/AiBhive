import { Linking, NativeEventEmitter, NativeModules, Platform } from 'react-native';

import type { SkipTraceRecord } from '@/lib/skipTraceCsv';

export type TracerfyProgress = {
  chunk: number;
  chunks: number;
  rows: number;
  status: string;
};

export type TracerfyPing = {
  ok: boolean;
  kind: string;
  http?: number;
  endpoint?: string;
  message: string;
  balance?: number;
  totalQueues?: number;
  queuesPending?: number;
};

export type TracerfyBatch = {
  ok: boolean;
  kind?: string;
  message: string;
  traceType?: string;
  records?: number;
  skipped?: number;
  chunks?: number;
  chunkSize?: number;
  submittedChunks?: number;
  queues?: { id: number; rows: number; start: number; http: number }[];
  errors?: string[];
};

export type TracerfyResultRow = SkipTraceRecord & {
  phones: string[];
  email?: string;
  miss: boolean;
  billed: boolean;
  queueId?: number;
};

export type TracerfyResults = {
  ok: boolean;
  pending?: boolean;
  kind?: string;
  message: string;
  traceType?: string;
  hits?: number;
  misses?: number;
  rows?: TracerfyResultRow[];
};

type TracerfyNative = {
  setApiKey: (key: string) => Promise<string>;
  hasApiKey: () => Promise<boolean>;
  testKey: () => Promise<string>;
  runBatch: (recordsJson: string) => Promise<string>;
  getResults: (queueIdsJson: string) => Promise<string>;
};

type SmsNative = {
  sendSms: (phone: string, body: string) => Promise<{ ok?: boolean }>;
};

function tracerfyNative(): TracerfyNative | null {
  if (Platform.OS !== 'android') return null;
  return (NativeModules.Tracerfy as TracerfyNative | undefined) ?? null;
}

function smsNative(): SmsNative | null {
  if (Platform.OS !== 'android') return null;
  return (NativeModules.LeadAgentSms as SmsNative | undefined) ?? null;
}

export function tracerfyBridgeAvailable(): boolean {
  return tracerfyNative() != null;
}

function parseJson<T>(raw: string): T {
  return JSON.parse(raw) as T;
}

export async function tracerfyHasApiKey(): Promise<boolean> {
  const native = tracerfyNative();
  if (!native?.hasApiKey) return false;
  return native.hasApiKey();
}

export async function tracerfySetApiKey(key: string): Promise<void> {
  const native = tracerfyNative();
  if (!native?.setApiKey) {
    throw new Error('Tracerfy runs in the Android lead-agent build. This screen cannot store the key here.');
  }
  await native.setApiKey(key);
}

export async function tracerfyTestKey(): Promise<TracerfyPing> {
  const native = tracerfyNative();
  if (!native?.testKey) {
    return {
      ok: false,
      kind: 'bridge',
      message: 'Test Key pings Tracerfy from the Android lead-agent app. Open Skip Trace there to check the key before spending credits.',
    };
  }
  return parseJson<TracerfyPing>(await native.testKey());
}

export function subscribeTracerfyProgress(handler: (event: TracerfyProgress) => void): () => void {
  const native = NativeModules.Tracerfy as TracerfyNative | undefined;
  if (!native) return () => {};
  const emitter = new NativeEventEmitter(NativeModules.Tracerfy);
  const sub = emitter.addListener('TracerfyBatchProgress', handler);
  return () => sub.remove();
}

export async function tracerfyRunBatch(records: SkipTraceRecord[]): Promise<TracerfyBatch> {
  const native = tracerfyNative();
  if (!native?.runBatch) {
    throw new Error('Skip trace batches run on the Android lead-agent build, which holds the Tracerfy key.');
  }
  return parseJson<TracerfyBatch>(await native.runBatch(JSON.stringify(records)));
}

export async function tracerfyGetResults(queueIds?: number[]): Promise<TracerfyResults> {
  const native = tracerfyNative();
  if (!native?.getResults) {
    throw new Error('Results are read through the Android Tracerfy bridge.');
  }
  const payload = queueIds && queueIds.length ? JSON.stringify(queueIds) : '';
  return parseJson<TracerfyResults>(await native.getResults(payload));
}

export function digitsOnly(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
}

export function formatPhone(phone: string): string {
  const n = digitsOnly(phone);
  if (n.length === 10) return `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
  return phone;
}

/** Same dialer path as the lead-agent queue: the system phone app. */
export function dialPhone(phone: string): Promise<void> {
  const digits = digitsOnly(phone);
  if (digits.length < 10) return Promise.reject(new Error('That row has no phone to call.'));
  return Linking.openURL(`tel:${digits}`);
}

/**
 * Texts through SmsManager when the lead-agent native module is present.
 * Otherwise opens the system composer, which is the same fallback the dialer uses.
 */
export async function textPhone(phone: string, body: string): Promise<'sms' | 'composer'> {
  const digits = digitsOnly(phone);
  if (digits.length < 10) throw new Error('That row has no phone to text.');
  const message = body.trim();
  const sms = smsNative();
  if (sms?.sendSms && message) {
    await sms.sendSms(digits, message);
    return 'sms';
  }
  const query = message ? `?body=${encodeURIComponent(message)}` : '';
  await Linking.openURL(`sms:${digits}${query}`);
  return 'composer';
}
