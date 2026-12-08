import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideSendSmsGate,
  permissionFlags,
  refreshOptionalGrants,
  runAllowAndStart,
  type PermissionFlags,
} from './onboardingMachine.ts';

const granted: PermissionFlags = {
  SEND_SMS: true,
  RECEIVE_SMS: true,
  READ_SMS: true,
  POST_NOTIFICATIONS: true,
};

const denied: PermissionFlags = {
  SEND_SMS: false,
  RECEIVE_SMS: false,
  READ_SMS: false,
  POST_NOTIFICATIONS: false,
};

test('the send-SMS gate never requests on resume, and stops after never_ask_again or two denials', () => {
  assert.deepEqual(decideSendSmsGate({ status: 'denied', denialCount: 0, fromUserTap: false }), {
    request: false,
    needsSettings: false,
    canStart: false,
    message: 'Tap Allow and start to allow Send SMS.',
  });
  assert.equal(decideSendSmsGate({ status: 'denied', denialCount: 0, fromUserTap: true }).request, true);
  assert.equal(decideSendSmsGate({ status: 'denied', denialCount: 1, fromUserTap: true }).request, true);
  const blocked = decideSendSmsGate({ status: 'denied', denialCount: 2, fromUserTap: true });
  assert.equal(blocked.request, false);
  assert.equal(blocked.needsSettings, true);
  const stuck = decideSendSmsGate({ status: 'never_ask_again', denialCount: 0, fromUserTap: true });
  assert.equal(stuck.request, false);
  assert.equal(stuck.needsSettings, true);
  assert.match(stuck.message, /Allow restricted settings/);
  const granted = decideSendSmsGate({ status: 'granted', denialCount: 2, fromUserTap: false });
  assert.equal(granted.canStart, true);
  assert.equal(granted.request, false);
});

test('permissionFlags accepts Android permission names and granted booleans', () => {
  assert.deepEqual(
    permissionFlags({
      'android.permission.SEND_SMS': 'granted',
      'android.permission.RECEIVE_SMS': 'denied',
      READ_SMS: true,
      POST_NOTIFICATIONS: 'never_ask_again',
    }),
    { SEND_SMS: true, RECEIVE_SMS: false, READ_SMS: true, POST_NOTIFICATIONS: false },
  );
});

test('already granted SMS skips the dialog, starts the service, and connects only after heartbeat', async () => {
  let requested = false;
  const state = await runAllowAndStart({
    timeoutMs: 200,
    pollMs: 5,
    check: async () => granted,
    request: async () => {
      requested = true;
      return granted;
    },
    startService: async () => {},
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(requested, false);
  assert.equal(state.smsGranted, true);
  assert.equal(state.connected, true);
  assert.equal(state.phase, 'connected');
  assert.equal(state.spinner, false);
  assert.equal(state.items.service, 'granted');
  assert.equal(state.items.heartbeat, 'granted');
});

test('SEND_SMS alone starts the service when notifications and receive are denied', async () => {
  let started = false;
  const state = await runAllowAndStart({
    timeoutMs: 200,
    pollMs: 5,
    check: async () => denied,
    request: async () => ({
      SEND_SMS: true,
      RECEIVE_SMS: false,
      READ_SMS: false,
      POST_NOTIFICATIONS: false,
    }),
    startService: async () => {
      started = true;
    },
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(started, true);
  assert.equal(state.connected, true);
  assert.equal(state.items.sendSms, 'granted');
  assert.equal(state.items.notifications, 'denied');
  assert.equal(state.items.receiveSms, 'denied');
});

test('a permission request that never resolves times out and does not start the service', async () => {
  let started = false;
  const state = await runAllowAndStart({
    timeoutMs: 40,
    pollMs: 5,
    check: async () => denied,
    request: () => new Promise(() => {}),
    startService: async () => {
      started = true;
    },
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(started, false);
  assert.equal(state.connected, false);
  assert.equal(state.spinner, false);
  assert.equal(state.phase, 'error');
  assert.match(state.error, /timed out/i);
});

test('a hung permission dialog still starts the service when a recheck sees SEND_SMS', async () => {
  let checks = 0;
  let started = false;
  const state = await runAllowAndStart({
    timeoutMs: 40,
    pollMs: 5,
    check: async () => {
      checks += 1;
      return checks === 1 ? denied : { ...denied, SEND_SMS: true };
    },
    request: () => new Promise(() => {}),
    startService: async () => {
      started = true;
    },
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(started, true);
  assert.equal(state.connected, true);
  assert.ok(checks >= 2);
});

test('a second attempt does not open another permission dialog while the first is still open', async () => {
  const gate = { open: false };
  const first = runAllowAndStart({
    timeoutMs: 80,
    gate,
    check: async () => denied,
    request: () => new Promise(() => {}),
    startService: async () => {},
    heartbeat: async () => ({ ok: true }),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  let secondRequests = 0;
  const second = await runAllowAndStart({
    timeoutMs: 40,
    gate,
    check: async () => denied,
    request: async () => {
      secondRequests += 1;
      return granted;
    },
    startService: async () => {},
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(secondRequests, 0);
  assert.match(second.error, /already open/i);
  assert.equal(second.spinner, false);
  await first;
});

test('errors from the permission bridge are shown and the spinner stops', async () => {
  const state = await runAllowAndStart({
    timeoutMs: 100,
    check: async () => {
      throw new Error('permission bridge crashed');
    },
    request: async () => granted,
    startService: async () => {},
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(state.phase, 'error');
  assert.equal(state.spinner, false);
  assert.match(state.error, /permission bridge crashed/);
  assert.equal(state.connected, false);
});

test('a service start failure is surfaced and does not claim a connection', async () => {
  const state = await runAllowAndStart({
    timeoutMs: 100,
    check: async () => granted,
    request: async () => granted,
    startService: async () => {
      throw new Error('ForegroundServiceStartNotAllowedException');
    },
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(state.connected, false);
  assert.equal(state.spinner, false);
  assert.match(state.error, /ForegroundServiceStartNotAllowedException/);
  assert.equal(state.items.service, 'error');
});

test('heartbeat failure then success connects, and a failed heartbeat does not show the checkmark', async () => {
  let n = 0;
  const seen: string[] = [];
  const state = await runAllowAndStart({
    timeoutMs: 300,
    heartbeatWaitMs: 300,
    pollMs: 5,
    check: async () => granted,
    request: async () => granted,
    startService: async () => {},
    heartbeat: async () => {
      n += 1;
      if (n < 2) return { ok: false, error: 'HTTP 500', http: 500 };
      return { ok: true };
    },
    onUpdate: (next) => {
      if (next.connected) seen.push('connected');
      if (next.error) seen.push(next.error);
    },
  });
  assert.equal(state.connected, true);
  assert.equal(state.error, '');
  assert.equal(seen.includes('connected'), true);
  assert.equal(seen.some((line) => line.includes('HTTP 500')), true);
  assert.equal(seen.indexOf('connected') > seen.findIndex((line) => line.includes('HTTP 500')), true);
});

test('heartbeat HTTP errors time out onto the screen without leaving the spinner up', async () => {
  const state = await runAllowAndStart({
    timeoutMs: 60,
    heartbeatWaitMs: 60,
    pollMs: 10,
    check: async () => granted,
    request: async () => granted,
    startService: async () => {},
    heartbeat: async () => ({ ok: false, error: 'Sign in required', http: 401 }),
  });
  assert.equal(state.connected, false);
  assert.equal(state.spinner, false);
  assert.equal(state.phase, 'error');
  assert.match(state.error, /401|Sign in required/);
  assert.equal(state.items.heartbeat, 'timeout');
});

test('optional battery and alarm checks time out on their own and do not block startup', async () => {
  const optional = await refreshOptionalGrants({
    timeoutMs: 30,
    battery: () => new Promise(() => {}),
    alarms: async () => false,
  });
  assert.equal(optional.battery, 'timeout');
  assert.equal(optional.alarms, 'denied');
  assert.match(optional.error, /timed out/i);

  const state = await runAllowAndStart({
    timeoutMs: 80,
    pollMs: 5,
    check: async () => granted,
    request: async () => granted,
    startService: async () => {},
    heartbeat: async () => ({ ok: true }),
  });
  assert.equal(state.connected, true);
});
