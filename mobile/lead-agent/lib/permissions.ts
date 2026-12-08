import { PermissionsAndroid, Platform } from 'react-native';

export async function ensureSmsPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const needed = [
    PermissionsAndroid.PERMISSIONS.SEND_SMS,
    PermissionsAndroid.PERMISSIONS.READ_SMS,
    PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
  ];
  const checks = await PermissionsAndroid.requestMultiple(needed);
  return needed.every((p) => checks[p] === PermissionsAndroid.RESULTS.GRANTED);
}

/** SMS is required. Notifications are requested; a denial does not block the queue. */
export async function ensureUnattendedPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const send = PermissionsAndroid.PERMISSIONS.SEND_SMS;
  const receive = PermissionsAndroid.PERMISSIONS.RECEIVE_SMS;
  const read = PermissionsAndroid.PERMISSIONS.READ_SMS;
  const notifications = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  const needed = [send, receive, read, notifications];
  const checks = await PermissionsAndroid.requestMultiple(needed);
  return checks[send] === PermissionsAndroid.RESULTS.GRANTED && checks[receive] === PermissionsAndroid.RESULTS.GRANTED;
}
