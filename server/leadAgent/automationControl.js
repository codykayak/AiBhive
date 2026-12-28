/** Remote start/stop/restart + device heartbeat for phone-mode outreach. */
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import {
  businessTimezone,
  getSentTodayLocal,
  resolveTestSend,
  sendWindowSettings,
  todayKey,
} from './automation.js';
import { heartbeatWriteNeeded, invalidateBusiness, loadFreshBusiness, rememberBusiness } from './readCache.js';

const COL = 'lead_agent_workspaces';
const SILENT_AFTER_MS = 3 * 60 * 1000;
const ACTIONS = new Set(['start', 'restart', 'stop', 'test']);

function businessRef(db, uid, businessId) {
  return db.collection(COL).doc(uid).collection('businesses').doc(businessId);
}

function publicCommand(command) {
  if (!command?.id) return null;
  return {
    id: String(command.id),
    action: command.action,
    status: command.status || 'pending',
    requestedAt: command.requestedAt || null,
    requestedBy: command.requestedBy || null,
    ackedAt: command.ackedAt || null,
    ackResult: command.ackResult || null,
    ackDetail: command.ackDetail || null,
    to: command.testTo || null,
    body: command.testBody || null,
  };
}

function lastTestPayload(business, command) {
  const saved = business?.automationLastTest;
  if (saved && typeof saved === 'object') return saved;
  if (command?.action !== 'test') return null;
  return {
    id: command.id,
    status: command.status || 'pending',
    result: command.ackResult || null,
    error: command.ackDetail || null,
    at: command.ackedAt || command.requestedAt || null,
    to: command.testTo || null,
    body: command.testBody || null,
  };
}

function sanitizePermissionReport(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of [
    'SEND_SMS',
    'RECEIVE_SMS',
    'READ_SMS',
    'READ_CONTACTS',
    'POST_NOTIFICATIONS',
    'NOTIFICATION_LISTENER',
    'denialCount',
    'at',
  ]) {
    if (value[key] == null) continue;
    out[key] = String(value[key]).slice(0, 40);
  }
  return Object.keys(out).length ? out : null;
}

function newerIso(a, b) {
  const ta = Date.parse(a || '') || 0;
  const tb = Date.parse(b || '') || 0;
  if (!ta && !tb) return null;
  return ta >= tb ? a : b;
}

export function automationStatusPayload(business, businessId) {
  const heartbeat = business?.automationHeartbeat || null;
  const command = publicCommand(business?.automationCommand);
  const at = heartbeat?.at || null;
  const age = at ? Date.now() - Date.parse(at) : Number.POSITIVE_INFINITY;
  const alive = Boolean(at) && Number.isFinite(age) && age >= 0 && age <= SILENT_AFTER_MS;
  const settings = sendWindowSettings(business);
  const commandForTest = business?.automationCommand;
  return {
    ok: true,
    businessId,
    timezone: businessTimezone(business),
    dayKey: todayKey(business),
    sentToday: getSentTodayLocal(business),
    dailySmsLimit: Number(business?.dailySmsLimit || 25),
    sendWindowStart: settings.weekdayStart,
    sendWindowStartWeekend: settings.weekendStart,
    sendWindowEnd: settings.end,
    smsOpenerMode: String(business?.smsOpenerMode || 'standard'),
    abTestWindow: String(business?.smsOpenerMode || '') === 'ab_test',
    effectiveSendWindowStart: settings.start,
    weekend: settings.weekend,
    minDelayMinutes: Number(business?.minDelayMinutes ?? 6),
    maxDelayMinutes: Number(business?.maxDelayMinutes ?? 15),
    automationEnabled: business?.automationEnabled !== false,
    autoRepliesEnabled: business?.autoRepliesEnabled !== false,
    autoReplyDailyCap: Number(business?.autoReplyDailyCap) > 0 ? Number(business.autoReplyDailyCap) : 40,
    running: Boolean(heartbeat?.running),
    alive,
    silent: !alive,
    silentAfterMs: SILENT_AFTER_MS,
    lastHeartbeatAt: at,
    lastSendAt: newerIso(heartbeat?.lastSendAt, business?.automationLastSendAt),
    pendingCommand: command?.status === 'pending' ? command : null,
    command,
    heartbeat: heartbeat
      ? {
          running: Boolean(heartbeat.running),
          alive: heartbeat.alive !== false,
          lastSendAt: heartbeat.lastSendAt || null,
          sentToday: Number(heartbeat.sentToday || 0),
          appVersion: heartbeat.appVersion || null,
          at,
          permissions: heartbeat.permissions || null,
        }
      : null,
    permissions: heartbeat?.permissions || null,
    lastTest: lastTestPayload(business, commandForTest),
  };
}

async function pushCommand(token, command) {
  if (!token) return { attempted: false, reason: 'no_fcm_token' };
  try {
    const { getMessaging } = await import('firebase-admin/messaging');
    const messageId = await getMessaging().send({
      token,
      data: {
        type: 'lead_automation_command',
        commandId: String(command.id),
        action: String(command.action),
      },
      android: { priority: 'high' },
    });
    return { attempted: true, messageId };
  } catch (e) {
    return { attempted: true, error: e?.message || 'fcm_failed' };
  }
}

export async function createAutomationCommand(db, { uid, businessId, action, commandId, requestedBy, to, text, business }) {
  const normalized = String(action || '').trim().toLowerCase();
  if (!ACTIONS.has(normalized)) {
    const err = new Error('action must be start, restart, stop, or test');
    err.status = 400;
    throw err;
  }
  const testPayload =
    normalized === 'test' ? resolveTestSend(businessId, business || { id: businessId }, { to, body: text }) : null;
  const ref = businessRef(db, uid, businessId);
  const snap = await ref.get();
  const existing = snap.exists ? snap.data()?.automationCommand : null;
  const clientId = String(commandId || '').trim();
  if (clientId && existing?.id === clientId) {
    return { command: publicCommand(existing), idempotent: true, push: { attempted: false, reason: 'duplicate_id' } };
  }
  if (!clientId && existing?.status === 'pending' && existing.action === normalized) {
    const age = Date.now() - Date.parse(existing.requestedAt || '');
    if (Number.isFinite(age) && age >= 0 && age < 60_000) {
      return {
        command: publicCommand(existing),
        idempotent: true,
        push: { attempted: false, reason: 'duplicate_pending' },
      };
    }
  }

  const id = clientId || randomUUID();
  const requestedAt = new Date().toISOString();
  const command = {
    id,
    action: normalized,
    status: 'pending',
    requestedAt,
    requestedBy: String(requestedBy || uid || '').slice(0, 200),
  };
  if (testPayload) {
    command.testTo = testPayload.to;
    command.testBody = testPayload.body;
  }
  if (existing?.id && existing.status === 'pending' && existing.id !== id) {
    await ref.collection('automation_commands').doc(existing.id).set(
      { status: 'superseded', supersededBy: id, supersededAt: requestedAt },
      { merge: true },
    );
  }
  await ref.collection('automation_commands').doc(id).set({
    ...command,
    requestedAtServer: FieldValue.serverTimestamp(),
  });
  const commandPatch = {
    automationCommand: command,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (normalized === 'stop') commandPatch.automationEnabled = false;
  if (normalized === 'start' || normalized === 'restart') commandPatch.automationEnabled = true;
  await ref.set(commandPatch, { merge: true });
  const token = snap.exists ? snap.data()?.automationFcmToken : '';
  const push = await pushCommand(token, command);
  invalidateBusiness(uid, businessId);
  return { command: publicCommand(command), idempotent: false, push };
}

export async function recordAutomationHeartbeat(db, { uid, businessId, body = {}, business }) {
  const ref = businessRef(db, uid, businessId);
  const stored = business?.id ? business : await loadFreshBusiness(db, uid, businessId);
  const nowIso = new Date().toISOString();
  const heartbeat = {
    running: Boolean(body.running),
    alive: body.alive !== false,
    lastSendAt: body.lastSendAt ? String(body.lastSendAt).slice(0, 40) : null,
    sentToday: Number.isFinite(Number(body.sentToday)) ? Number(body.sentToday) : 0,
    appVersion: String(body.appVersion || '').slice(0, 40) || null,
    at: nowIso,
    permissions: sanitizePermissionReport(body.permissions),
  };
  const fcmToken = String(body.fcmToken || '').trim();
  const patch = {
    automationHeartbeat: heartbeat,
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (fcmToken) patch.automationFcmToken = fcmToken.slice(0, 4096);

  const windowBase = { ...(business || {}), id: businessId };
  const windowSettings = sendWindowSettings(windowBase);
  if (stored.sendWindowStart == null) patch.sendWindowStart = windowSettings.weekdayStart;
  if (stored.sendWindowStartWeekend == null) patch.sendWindowStartWeekend = windowSettings.weekendStart;
  if (stored.sendWindowEnd == null) patch.sendWindowEnd = windowSettings.end;
  if (!stored.sendTimezone && !stored.sendWindowTimezone) patch.sendWindowTimezone = 'America/Los_Angeles';

  let command = stored.automationCommand || null;
  const commandId = String(body.commandId || '').trim();
  const commandAck = Boolean(commandId && command?.id === commandId && command.status === 'pending');
  const fcmChanged = Boolean(fcmToken) && fcmToken !== String(stored.automationFcmToken || '');
  if (!heartbeatWriteNeeded(stored, heartbeat, { commandAck, fcmChanged })) {
    const status = automationStatusPayload({ ...(business || {}), ...stored, id: businessId }, businessId);
    return {
      ok: true,
      skippedWrite: true,
      serverTime: nowIso,
      dayKey: status.dayKey,
      timezone: status.timezone,
      sentToday: status.sentToday,
      dailySmsLimit: status.dailySmsLimit,
      sendWindowStart: status.sendWindowStart,
      sendWindowStartWeekend: status.sendWindowStartWeekend,
      sendWindowEnd: status.sendWindowEnd,
      effectiveSendWindowStart: status.effectiveSendWindowStart,
      weekend: status.weekend,
      minDelayMinutes: status.minDelayMinutes,
      maxDelayMinutes: status.maxDelayMinutes,
      smsOpenerMode: status.smsOpenerMode,
      abTestWindow: status.abTestWindow,
      pendingCommand: status.pendingCommand,
      ack: null,
    };
  }
  if (commandAck) {
    const result = String(body.commandResult || 'acked').slice(0, 64);
    command = {
      ...command,
      status: result === 'failed' ? 'failed' : 'acked',
      ackedAt: nowIso,
      ackResult: result,
      ackDetail: String(body.commandError || '').slice(0, 300) || null,
    };
    patch.automationCommand = command;
    if (command.action === 'test') {
      patch.automationLastTest = {
        id: command.id,
        status: command.status,
        result: command.ackResult,
        error: command.ackDetail,
        at: nowIso,
        to: command.testTo || null,
        body: command.testBody || null,
      };
    }
    await ref.collection('automation_commands').doc(commandId).set(
      {
        status: command.status,
        ackedAt: nowIso,
        ackResult: command.ackResult,
        ackDetail: command.ackDetail,
      },
      { merge: true },
    );
  }
  await ref.set(patch, { merge: true });
  invalidateBusiness(uid, businessId);

  const merged = {
    ...(business || {}),
    ...stored,
    ...patch,
    updatedAt: nowIso,
    automationCommand: command || stored.automationCommand,
  };
  rememberBusiness(uid, businessId, merged);
  const status = automationStatusPayload(merged, businessId);
  return {
    ok: true,
    serverTime: nowIso,
    dayKey: status.dayKey,
    timezone: status.timezone,
    sentToday: status.sentToday,
    dailySmsLimit: status.dailySmsLimit,
    sendWindowStart: status.sendWindowStart,
    sendWindowStartWeekend: status.sendWindowStartWeekend,
    sendWindowEnd: status.sendWindowEnd,
    effectiveSendWindowStart: status.effectiveSendWindowStart,
    weekend: status.weekend,
    minDelayMinutes: status.minDelayMinutes,
    maxDelayMinutes: status.maxDelayMinutes,
    smsOpenerMode: status.smsOpenerMode,
    abTestWindow: status.abTestWindow,
    pendingCommand: status.pendingCommand,
    ack: commandId ? publicCommand(command) : null,
  };
}

export async function readAutomationStatus(db, { uid, businessId, business }) {
  const stored = business?.id ? business : await loadFreshBusiness(db, uid, businessId);
  return automationStatusPayload({ ...stored, id: businessId }, businessId);
}
