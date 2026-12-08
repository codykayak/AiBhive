/**
 * Onboarding state machine for Allow and start.
 * Permission dialogs, battery screens, and exact-alarm settings must not be able
 * to hang the UI: every wait has a timeout, and SEND_SMS alone is enough to
 * start the outreach service.
 */

export const DEFAULT_TIMEOUT_MS = 12_000;

/** The startup gate. Receive, read, and notifications are optional and are not part of this check. */
export const REQUIRED_SEND_PERMISSION = 'SEND_SMS' as const;

export type SendSmsStatus = 'granted' | 'denied' | 'never_ask_again';

export const RESTRICTED_SETTINGS_MESSAGE =
  'Android blocked SMS for this installed app. Open App info, tap the three-dot menu, and choose Allow restricted settings. Then return and tap Allow and start once.';

/**
 * Decide whether this pass may show the system Allow dialog.
 * Resume and first paint pass fromUserTap false, so they can never re-request.
 * never_ask_again, or two denials, stops asking and sends the user to App info.
 */
export function decideSendSmsGate(input: {
  status: SendSmsStatus;
  denialCount: number;
  fromUserTap: boolean;
}): { request: boolean; needsSettings: boolean; canStart: boolean; message: string } {
  if (input.status === 'granted') {
    return { request: false, needsSettings: false, canStart: true, message: '' };
  }
  if (input.status === 'never_ask_again' || input.denialCount >= 2) {
    return {
      request: false,
      needsSettings: true,
      canStart: false,
      message: RESTRICTED_SETTINGS_MESSAGE,
    };
  }
  if (!input.fromUserTap) {
    return {
      request: false,
      needsSettings: false,
      canStart: false,
      message: 'Tap Allow and start to allow Send SMS.',
    };
  }
  return { request: true, needsSettings: false, canStart: false, message: '' };
}

export type ItemStatus =
  | 'unknown'
  | 'checking'
  | 'pending'
  | 'granted'
  | 'denied'
  | 'timeout'
  | 'error'
  | 'skipped';

export type OnboardingItems = {
  sendSms: ItemStatus;
  receiveSms: ItemStatus;
  readSms: ItemStatus;
  notifications: ItemStatus;
  battery: ItemStatus;
  alarms: ItemStatus;
  service: ItemStatus;
  heartbeat: ItemStatus;
};

export type OnboardingPhase =
  | 'idle'
  | 'requesting'
  | 'starting'
  | 'waiting-heartbeat'
  | 'connected'
  | 'error';

export type OnboardingState = {
  phase: OnboardingPhase;
  spinner: boolean;
  connected: boolean;
  smsGranted: boolean;
  error: string;
  items: OnboardingItems;
};

export type PermissionFlags = {
  SEND_SMS: boolean;
  RECEIVE_SMS: boolean;
  READ_SMS: boolean;
  POST_NOTIFICATIONS: boolean;
};

export type HeartbeatProbe = { ok: boolean; error?: string; http?: number };

export type RequestGate = { open: boolean };

type CodedError = Error & { code?: string };

export type OnboardingIO = {
  check: () => Promise<PermissionFlags>;
  request: () => Promise<PermissionFlags>;
  startService: () => Promise<void>;
  heartbeat: () => Promise<HeartbeatProbe>;
  timeoutMs?: number;
  heartbeatWaitMs?: number;
  pollMs?: number;
  /** Shared across retries so a hung permission dialog is not opened twice. */
  gate?: RequestGate;
  onUpdate?: (state: OnboardingState) => void;
};

export function emptyItems(): OnboardingItems {
  return {
    sendSms: 'unknown',
    receiveSms: 'unknown',
    readSms: 'unknown',
    notifications: 'unknown',
    battery: 'unknown',
    alarms: 'unknown',
    service: 'pending',
    heartbeat: 'pending',
  };
}

export function permissionFlags(result: Record<string, string | boolean | undefined> | null | undefined): PermissionFlags {
  const read = (key: string) => {
    const value = result?.[key] ?? result?.[`android.permission.${key}`];
    return value === true || value === 'granted';
  };
  return {
    SEND_SMS: read('SEND_SMS'),
    RECEIVE_SMS: read('RECEIVE_SMS'),
    READ_SMS: read('READ_SMS'),
    POST_NOTIFICATIONS: read('POST_NOTIFICATIONS'),
  };
}

function coded(message: string, code: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label = 'step'): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(coded(`${label} timed out after ${ms} ms`, 'TIMEOUT')), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function itemFor(granted: boolean, timedOut: boolean): ItemStatus {
  if (granted) return 'granted';
  if (timedOut) return 'timeout';
  return 'denied';
}

function itemsFromFlags(flags: PermissionFlags, timedOut: boolean): Pick<OnboardingItems, 'sendSms' | 'receiveSms' | 'readSms' | 'notifications'> {
  return {
    sendSms: itemFor(flags.SEND_SMS, timedOut),
    receiveSms: itemFor(flags.RECEIVE_SMS, timedOut),
    readSms: itemFor(flags.READ_SMS, timedOut),
    notifications: itemFor(flags.POST_NOTIFICATIONS, timedOut),
  };
}

function snapshot(state: OnboardingState): OnboardingState {
  return { ...state, items: { ...state.items } };
}

export async function runAllowAndStart(io: OnboardingIO): Promise<OnboardingState> {
  const timeoutMs = io.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const heartbeatWaitMs = io.heartbeatWaitMs ?? timeoutMs;
  const pollMs = io.pollMs ?? 400;
  const gate = io.gate ?? { open: false };
  let state: OnboardingState = {
    phase: 'requesting',
    spinner: true,
    connected: false,
    smsGranted: false,
    error: '',
    items: emptyItems(),
  };

  const emit = (
    patch: Omit<Partial<OnboardingState>, 'items'> & { items?: Partial<OnboardingItems> },
    itemsOnly = false,
  ): OnboardingState => {
    if (itemsOnly) {
      state = { ...state, items: { ...state.items, ...(patch.items || {}) } };
    } else {
      const { items, ...rest } = patch;
      state = { ...state, ...rest, items: { ...state.items, ...(items || {}) } };
    }
    const snap = snapshot(state);
    io.onUpdate?.(snap);
    return snap;
  };

  try {
    emit({ phase: 'requesting', spinner: true, error: '', items: { ...emptyItems(), sendSms: 'checking', receiveSms: 'checking', readSms: 'checking', notifications: 'checking' } });

    let flags: PermissionFlags = {
      SEND_SMS: false,
      RECEIVE_SMS: false,
      READ_SMS: false,
      POST_NOTIFICATIONS: false,
    };
    let timedOut = false;
    try {
      flags = { ...flags, ...(await withTimeout(io.check(), timeoutMs, 'Permission check')) };
    } catch (error) {
      const err = error as CodedError;
      emit({
        phase: 'error',
        spinner: false,
        error: err?.message || 'Could not read permissions',
      });
      return snapshot(state);
    }

    if (!flags.SEND_SMS) {
      try {
        if (gate.open) throw coded('A permission dialog is already open. Tap Allow on it, or tap Retry.', 'IN_FLIGHT');
        gate.open = true;
        try {
          const requested = await withTimeout(io.request(), timeoutMs, 'Permission request');
          gate.open = false;
          flags = { ...flags, ...requested };
        } catch (error) {
          const err = error as CodedError;
          if (err?.code !== 'TIMEOUT') gate.open = false;
          throw error;
        }
      } catch (error) {
        const err = error as CodedError;
        timedOut = err?.code === 'TIMEOUT';
        try {
          flags = { ...flags, ...(await withTimeout(io.check(), Math.min(timeoutMs, 4000), 'Permission recheck')) };
        } catch {
          /* keep the grants we already have */
        }
        if (!flags.SEND_SMS) {
          const message = timedOut
            ? 'Permission request timed out. Tap Retry. If you already tapped Allow, Retry continues with that grant.'
            : err?.code === 'IN_FLIGHT'
              ? 'A permission dialog is already open. Tap Allow on it, then tap Retry.'
              : err?.message || 'Permission request failed';
          emit({
            phase: 'error',
            spinner: false,
            smsGranted: false,
            error: message,
            items: itemsFromFlags(flags, timedOut),
          });
          return snapshot(state);
        }
      }
    }

    emit({
      smsGranted: true,
      phase: 'starting',
      spinner: true,
      error: '',
      items: itemsFromFlags(flags, false),
    });

    try {
      await withTimeout(io.startService(), timeoutMs, 'Start outreach');
      emit({ phase: 'waiting-heartbeat', spinner: true, items: { service: 'granted' } });
    } catch (error) {
      const err = error as CodedError;
      emit({
        phase: 'error',
        spinner: false,
        items: { service: 'error' },
        error:
          err?.code === 'TIMEOUT'
            ? 'Starting the outreach service timed out. Tap Retry.'
            : err?.message || 'Could not start the outreach service',
      });
      return snapshot(state);
    }

    const deadline = Date.now() + heartbeatWaitMs;
    let lastError = 'Waiting for the first server check-in';
    while (Date.now() <= deadline) {
      try {
        const beat = await withTimeout(io.heartbeat(), Math.min(4000, heartbeatWaitMs), 'Heartbeat');
        if (beat?.ok) {
          emit({
            phase: 'connected',
            spinner: false,
            connected: true,
            error: '',
            items: { heartbeat: 'granted' },
          });
          return snapshot(state);
        }
        lastError = beat?.error || (beat?.http ? `Heartbeat failed (HTTP ${beat.http})` : 'Heartbeat failed');
        emit({
          spinner: true,
          error: lastError,
          items: { heartbeat: 'error' },
        });
      } catch (error) {
        const err = error as CodedError;
        lastError = err?.message || 'Heartbeat check failed';
        emit({
          spinner: true,
          error: lastError,
          items: { heartbeat: 'error' },
        });
      }
      if (Date.now() + pollMs > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }

    emit({
      phase: 'error',
      spinner: false,
      connected: false,
      error: `${lastError}. Timed out waiting for the server. Outreach is running on the phone. Tap Retry.`,
      items: { heartbeat: 'timeout' },
    });
    return snapshot(state);
  } catch (error) {
    const err = error as CodedError;
    emit({
      phase: 'error',
      spinner: false,
      error: err?.message || 'Something went wrong. Tap Retry.',
    });
    return snapshot(state);
  }
}

export async function refreshOptionalGrants(io: {
  battery?: () => Promise<boolean>;
  alarms?: () => Promise<boolean>;
  timeoutMs?: number;
}): Promise<{ battery: ItemStatus; alarms: ItemStatus; error: string }> {
  const timeoutMs = io.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const out: { battery: ItemStatus; alarms: ItemStatus; error: string } = {
    battery: 'unknown',
    alarms: 'unknown',
    error: '',
  };
  if (io.battery) {
    try {
      out.battery = (await withTimeout(io.battery(), timeoutMs, 'Battery check')) ? 'granted' : 'denied';
    } catch (error) {
      const err = error as CodedError;
      out.battery = err?.code === 'TIMEOUT' ? 'timeout' : 'error';
      out.error = err?.message || 'Battery check failed';
    }
  }
  if (io.alarms) {
    try {
      out.alarms = (await withTimeout(io.alarms(), timeoutMs, 'Alarm check')) ? 'granted' : 'denied';
    } catch (error) {
      const err = error as CodedError;
      out.alarms = err?.code === 'TIMEOUT' ? 'timeout' : 'error';
      if (!out.error) out.error = (error as CodedError)?.message || 'Alarm check failed';
    }
  }
  return out;
}
