/** Same rules as native RcsNotificationParser.kt — kept here so Node tests can cover RCS capture. */

export const MESSAGING_PACKAGES = new Set([
  'com.google.android.apps.messaging',
  'com.samsung.android.messaging',
  'com.android.mms',
  'com.android.messaging',
  'com.samsung.android.messaging.ui',
]);

export function phoneKey(phone?: string | null) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length === 10 ? digits : '';
}

export function looksLikePhone(raw?: string | null) {
  const key = phoneKey(raw);
  if (key) return key;
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

export function fingerprint(from?: string | null, body?: string | null) {
  const key = phoneKey(from) || String(from || '').trim().toLowerCase();
  return `${key}|${String(body || '').trim().toLowerCase().slice(0, 160)}`;
}

export function isDuplicate(seenAt: number, now: number, windowMs = 120_000) {
  return seenAt > 0 && now - seenAt >= 0 && now - seenAt <= windowMs;
}

export function parseRcsNotification(input: {
  packageName?: string;
  ownPackage?: string;
  title?: string;
  text?: string;
  bigText?: string;
  conversationTitle?: string;
  lastMessageSender?: string;
  lastMessageText?: string;
  isGroupConversation?: boolean;
  isGroupSummary?: boolean;
  isOngoing?: boolean;
}) {
  const pkg = String(input.packageName || '');
  if (!MESSAGING_PACKAGES.has(pkg) || pkg === input.ownPackage) {
    return { ignore: true, reason: 'not_messaging', fromHint: '', body: '', isGroup: false };
  }
  if (input.isGroupSummary) return { ignore: true, reason: 'summary', fromHint: '', body: '', isGroup: false };
  if (input.isOngoing) return { ignore: true, reason: 'ongoing', fromHint: '', body: '', isGroup: false };
  if (input.isGroupConversation) return { ignore: true, reason: 'group', fromHint: '', body: '', isGroup: true };
  const sender = String(input.lastMessageSender || '').trim().toLowerCase();
  if (sender === 'you' || sender === 'me' || sender === 'myself') {
    return { ignore: true, reason: 'outgoing', fromHint: '', body: '', isGroup: false };
  }
  const body = [input.lastMessageText, input.text, input.bigText].map((v) => String(v || '').trim()).find(Boolean) || '';
  if (!body) return { ignore: true, reason: 'empty', fromHint: '', body: '', isGroup: false };
  const fromHint =
    [input.title, input.conversationTitle, input.lastMessageSender].map((v) => String(v || '').trim()).find(Boolean) || '';
  if (!fromHint) return { ignore: true, reason: 'no_sender', fromHint: '', body, isGroup: false };
  return { ignore: false, reason: 'ok', fromHint, body, isGroup: false };
}
