import { PermissionsAndroid, Platform } from 'react-native';
import { permissionFlags, withTimeout, type PermissionFlags } from './onboardingMachine';

const SEND = PermissionsAndroid.PERMISSIONS.SEND_SMS;
const RECEIVE = PermissionsAndroid.PERMISSIONS.RECEIVE_SMS;
const READ = PermissionsAndroid.PERMISSIONS.READ_SMS;
const NOTIFICATIONS = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;

export const RUNTIME_PERMISSIONS = [SEND, RECEIVE, READ, NOTIFICATIONS];

const ALL_GRANTED: PermissionFlags = {
  SEND_SMS: true,
  RECEIVE_SMS: true,
  READ_SMS: true,
  POST_NOTIFICATIONS: true,
};

export async function readPermissionFlags(): Promise<PermissionFlags> {
  if (Platform.OS !== 'android') return ALL_GRANTED;
  const result: Record<string, boolean> = {};
  for (const permission of RUNTIME_PERMISSIONS) {
    result[permission] = await PermissionsAndroid.check(permission);
  }
  return permissionFlags(result);
}

/** One system dialog for SMS plus notifications. SEND_SMS is the only required grant. */
export async function requestPermissionFlags(): Promise<PermissionFlags> {
  if (Platform.OS !== 'android') return ALL_GRANTED;
  const result = await PermissionsAndroid.requestMultiple(RUNTIME_PERMISSIONS);
  return permissionFlags(result);
}

async function sendSmsGranted(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const flags = await withTimeout(readPermissionFlags(), 12_000, 'Permission check');
    if (flags.SEND_SMS) return true;
    const requested = await withTimeout(requestPermissionFlags(), 12_000, 'Permission request');
    if (requested.SEND_SMS) return true;
  } catch {
    /* the dialog can fail to call back; recheck whatever Android already stored */
  }
  try {
    return await PermissionsAndroid.check(SEND);
  } catch {
    return false;
  }
}

export async function ensureSmsPermissions(): Promise<boolean> {
  return sendSmsGranted();
}

/** SMS send is required. Receive, read, and notifications are requested but optional. */
export async function ensureUnattendedPermissions(): Promise<boolean> {
  return sendSmsGranted();
}
