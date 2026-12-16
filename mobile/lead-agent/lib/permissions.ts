import { PermissionsAndroid, Platform } from 'react-native';
import { permissionFlags, withTimeout, type PermissionFlags, type SendSmsStatus } from './onboardingMachine';

const SEND = PermissionsAndroid.PERMISSIONS.SEND_SMS;
const RECEIVE = PermissionsAndroid.PERMISSIONS.RECEIVE_SMS;
const READ = PermissionsAndroid.PERMISSIONS.READ_SMS;
const NOTIFICATIONS = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
const CONTACTS = PermissionsAndroid.PERMISSIONS.READ_CONTACTS;

/** Checked and requested together. Anything else is optional and is not part of the gate. */
export const GATE_PERMISSIONS = [SEND];

const ALL_GRANTED: PermissionFlags = {
  SEND_SMS: true,
  RECEIVE_SMS: true,
  READ_SMS: true,
  POST_NOTIFICATIONS: true,
};

let sendRequestUsed = false;
let sendRequestOpen = false;

export function normalizeSendStatus(value: string | boolean | undefined): SendSmsStatus {
  if (value === true || value === PermissionsAndroid.RESULTS.GRANTED || value === 'granted') return 'granted';
  if (value === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN || value === 'never_ask_again') return 'never_ask_again';
  return 'denied';
}

export async function readSendSmsStatus(): Promise<SendSmsStatus> {
  if (Platform.OS !== 'android') return 'granted';
  const granted = await PermissionsAndroid.check(SEND);
  return granted ? 'granted' : 'denied';
}

export async function readPermissionFlags(): Promise<PermissionFlags> {
  if (Platform.OS !== 'android') return ALL_GRANTED;
  const result: Record<string, boolean> = {};
  for (const permission of [SEND, RECEIVE, READ, NOTIFICATIONS]) {
    result[permission] = await PermissionsAndroid.check(permission);
  }
  return permissionFlags(result);
}

/** One dialog, Send SMS only. Does not include receive, read, or notifications. */
export async function requestSendSmsOnly(): Promise<SendSmsStatus> {
  if (Platform.OS !== 'android') return 'granted';
  if (sendRequestOpen) {
    const err = new Error('A permission dialog is already open');
    (err as Error & { code?: string }).code = 'IN_FLIGHT';
    throw err;
  }
  sendRequestOpen = true;
  try {
    const result = await PermissionsAndroid.request(SEND);
    return normalizeSendStatus(result);
  } finally {
    sendRequestOpen = false;
  }
}

/** @deprecated Gate requests Send SMS only. Kept so older call sites cannot ask for a wider set. */
export async function requestPermissionFlags(): Promise<PermissionFlags> {
  const status = await requestSendSmsOnly();
  const flags = await readPermissionFlags();
  return { ...flags, SEND_SMS: status === 'granted' };
}

async function sendSmsGranted(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    if (await PermissionsAndroid.check(SEND)) return true;
    if (sendRequestUsed || sendRequestOpen) return false;
    sendRequestUsed = true;
    const status = await withTimeout(requestSendSmsOnly(), 12_000, 'Permission request');
    return status === 'granted';
  } catch {
    try {
      return await PermissionsAndroid.check(SEND);
    } catch {
      return false;
    }
  }
}

export async function ensureSmsPermissions(): Promise<boolean> {
  return sendSmsGranted();
}

/** Startup requires Send SMS only. Receive, read, and notifications stay optional. */
export async function ensureUnattendedPermissions(): Promise<boolean> {
  return sendSmsGranted();
}

export async function requestOptionalPermission(
  which: 'RECEIVE_SMS' | 'READ_SMS' | 'POST_NOTIFICATIONS' | 'READ_CONTACTS',
): Promise<SendSmsStatus> {
  if (Platform.OS !== 'android') return 'granted';
  const permission =
    which === 'RECEIVE_SMS'
      ? RECEIVE
      : which === 'READ_SMS'
        ? READ
        : which === 'READ_CONTACTS'
          ? CONTACTS
          : NOTIFICATIONS;
  const result = await PermissionsAndroid.request(permission);
  return normalizeSendStatus(result);
}

/** Contacts, inbound SMS, and notifications. Send SMS stays a separate gate. */
export async function requestAutoReplyPermissions(): Promise<{ contacts: boolean; receive: boolean; notifications: boolean }> {
  if (Platform.OS !== 'android') return { contacts: true, receive: true, notifications: true };
  const contacts = (await requestOptionalPermission('READ_CONTACTS')) === 'granted';
  const receive = (await requestOptionalPermission('RECEIVE_SMS')) === 'granted';
  const notifications = (await requestOptionalPermission('POST_NOTIFICATIONS')) === 'granted';
  return { contacts, receive, notifications };
}
