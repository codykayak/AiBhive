import { NativeModules, Platform } from 'react-native';
import { BUILTIN_DEVICE_SECRET, BUILTIN_OWNER_UID } from './builtinAccess';
import { getApiBase, getDeviceSecret, getDeviceUid } from './storage';
import type { Business, Lead } from './types';

export type KeepAliveStatus = {
  enabled: boolean;
  sentToday: number;
  target: number;
  dayKey: string;
  log: string;
  appVersion: string;
  smsGranted: boolean;
  lastSendAt?: number;
  lastHeartbeatOk?: boolean;
  lastHeartbeatHttp?: number;
  lastHeartbeatError?: string;
  lastHeartbeatAt?: number;
  lastTestResult?: string;
  lastTestError?: string;
};

type NativeKeepAlive = {
  configure: (apiBase: string, secret: string, uid: string, businessId: string) => void;
  cacheLeads: (json: string) => void;
  cacheBusiness: (json: string) => void;
  start: () => Promise<boolean>;
  stop: () => Promise<boolean>;
  getStatus: () => Promise<KeepAliveStatus>;
  isIgnoringBatteryOptimizations: () => Promise<boolean>;
  canScheduleExactAlarms: () => Promise<boolean>;
  openBatterySettings: () => void;
  openExactAlarmSettings: () => void;
  openAppSettings?: () => void;
  setPermissionReport?: (json: string) => void;
  sendOneOutbound?: () => Promise<{ ok: boolean; reason?: string; http?: number } | boolean>;
  notificationListenerEnabled?: () => Promise<boolean>;
  openNotificationListenerSettings?: () => void;
  permissionSnapshot?: () => Promise<Record<string, string>>;
  syncSmsHistory?: () => Promise<number>;
};

export const KeepAlive: NativeKeepAlive | null =
  Platform.OS === 'android' ? (NativeModules.LeadAgentKeepAlive as NativeKeepAlive | undefined) ?? null : null;

export async function syncNativeSnapshot(business: Business | null, leads: Lead[] | null) {
  if (!KeepAlive) return;
  const apiBase = await getApiBase();
  const secret = (await getDeviceSecret()) || BUILTIN_DEVICE_SECRET;
  const uid = (await getDeviceUid()) || BUILTIN_OWNER_UID;
  KeepAlive.configure(apiBase, secret, uid, business?.id || 'macrorei');
  if (business) KeepAlive.cacheBusiness(JSON.stringify(business));
  if (leads) KeepAlive.cacheLeads(JSON.stringify(leads));
}
