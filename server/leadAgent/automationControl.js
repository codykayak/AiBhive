/** Remote start/stop/restart + device heartbeat for phone-mode outreach. */
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getSentTodayLocal, sendWindowBounds, todayKey, businessTimezone } from './automation.js';

const COL = 'lead_agent_workspaces';
const SILENT_AFTER_MS = 3 * 60 * 1000;
const ACTIONS = new Set(['start', 'restart', 'stop']);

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
  };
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
  const bounds = sendWindowBounds(business);
  return {
    ok: true,
    businessId,
    timezone: businessTimezone(business),
    dayKey: todayKey(business),
    sentToday: getSentTodayLocal(business),
    dailySmsLimit: Number(business?.dailySmsLimit || 25),
    sendWindowStart: bounds.start,
    sendWindowEnd: bounds.end,
    minDelayMinutes: Number(business?.minDelayMinutes ?? 6),
    maxDelayMinutes: Number(business?.maxDelayMinutes ?? 15),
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
        }
      : null,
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

export async function createAutomationCommand(db, { uid, businessId, action, commandId, requestedBy }) {
  const normalized = String(action || '').trim().toLowerCase();
  if (!ACTIONS.has(normalized)) {
    const err = new Error('action must be start, restart, or stop');
    err.status = 400;
    throw err;
  }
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
  await ref.set(
    {
      automationCommand: command,
      automationEnabled: normalized !== 'stop',
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  const token = snap.exists ? snap.data()?.automationFcmToken : '';
  const push = await pushCommand(token, command);
  return { command: publicCommand(command), idempotent: false, push };
}

export async function recordAutomationHeartbeat(db, { uid, businessId, body = {}, business }) {
  const ref = businessRef(db, uid, businessId);
  const snap = await ref.get();
  const stored = snap.exists ? snap.data() || {} : {};
  const nowIso = new Date().toISOString();
  const heartbeat = {
    running: Boolean(body.running),
    alive: body.alive !== false,
    lastSendAt: body.lastSendAt ? String(body.lastSendAt).slice(0, 40) : null,
    sentToday: Number.isFinite(Number(body.sentToday)) ? Number(body.sentToday) : 0,
    appVersion: String(body.appVersion || '').slice(0, 40) || null,
    at: nowIso,
  };
  const patch = {
    automationHeartbeat: heartbeat,
    updatedAt: FieldValue.serverTimestamp(),
  };
  const fcmToken = String(body.fcmToken || '').trim();
  if (fcmToken) patch.automationFcmToken = fcmToken.slice(0, 4096);

  let command = stored.automationCommand || null;
  const commandId = String(body.commandId || '').trim();
  if (commandId && command?.id === commandId && command.status === 'pending') {
    const result = String(body.commandResult || 'acked').slice(0, 40);
    command = {
      ...command,
      status: result === 'failed' ? 'failed' : 'acked',
      ackedAt: nowIso,
      ackResult: result,
      ackDetail: String(body.commandError || '').slice(0, 300) || null,
    };
    patch.automationCommand = command;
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

  const merged = { ...(business || {}), ...stored, ...patch, automationCommand: command || stored.automationCommand };
  const status = automationStatusPayload(merged, businessId);
  return {
    ok: true,
    serverTime: nowIso,
    dayKey: status.dayKey,
    timezone: status.timezone,
    sentToday: status.sentToday,
    dailySmsLimit: status.dailySmsLimit,
    sendWindowStart: status.sendWindowStart,
    sendWindowEnd: status.sendWindowEnd,
    minDelayMinutes: status.minDelayMinutes,
    maxDelayMinutes: status.maxDelayMinutes,
    pendingCommand: status.pendingCommand,
    ack: commandId ? publicCommand(command) : null,
  };
}

export async function readAutomationStatus(db, { uid, businessId, business }) {
  const snap = await businessRef(db, uid, businessId).get();
  const stored = snap.exists ? snap.data() || {} : {};
  return automationStatusPayload({ ...(business || {}), ...stored, id: businessId }, businessId);
}
