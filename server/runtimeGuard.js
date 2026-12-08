/**
 * Keep Cloud Run up when Firestore or ADC is slow or down.
 * A rejected Firestore read inside an async Express 4 route is an
 * unhandledRejection, and Node exits. Health checks must not wait on Firestore.
 */

const DEFAULT_DEADLINE_MS = 8000;
let guardsInstalled = false;

export function firestoreDeadlineMs() {
  const raw = Number(process.env.FIRESTORE_DEADLINE_MS);
  if (Number.isFinite(raw) && raw >= 500 && raw <= 30000) return raw;
  return DEFAULT_DEADLINE_MS;
}

export function installProcessGuards() {
  if (guardsInstalled) return;
  guardsInstalled = true;
  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? reason.stack || reason.message : String(reason);
    console.error('[process] unhandledRejection', message);
  });
  process.on('uncaughtException', (err) => {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    console.error('[process] uncaughtException', message);
  });
}

export function withDeadline(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.status = 503;
      err.code = 'DEADLINE_EXCEEDED';
      reject(err);
    }, ms);
  });
  // Attach a handler so a rejection that loses the race cannot crash the process.
  promise.then(
    () => {},
    () => {},
  );
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isChainable(value) {
  if (!value || typeof value !== 'object') return false;
  if (typeof value.then === 'function') return false;
  const readable = typeof value.get === 'function' || typeof value.commit === 'function';
  const chained =
    typeof value.doc === 'function' ||
    typeof value.where === 'function' ||
    typeof value.collection === 'function' ||
    typeof value.commit === 'function';
  return readable && chained;
}

function wrapFirestoreValue(value, ms) {
  return new Proxy(value, {
    get(target, prop, receiver) {
      if (prop === 'then') return undefined;
      const current = Reflect.get(target, prop, receiver);
      if (typeof current !== 'function') return current;
      return (...args) => {
        const result = current.apply(target, args);
        if (result && typeof result.then === 'function') {
          return withDeadline(result, ms, `Firestore.${String(prop)}`);
        }
        if (isChainable(result)) return wrapFirestoreValue(result, ms);
        return result;
      };
    },
  });
}

export function withFirestoreDeadlines(db, ms = firestoreDeadlineMs()) {
  if (!db || db.__firestoreDeadline) return db;
  const wrapped = wrapFirestoreValue(db, ms);
  try {
    Object.defineProperty(wrapped, '__firestoreDeadline', { value: true });
  } catch {
    /* proxy may reject defineProperty; the wrapper still applies */
  }
  return wrapped;
}

function wrapHandler(handler) {
  if (typeof handler !== 'function' || handler.length >= 4) return handler;
  return function guarded(req, res, next) {
    let result;
    try {
      result = handler.call(this, req, res, next);
    } catch (err) {
      return next(err);
    }
    if (result && typeof result.then === 'function') {
      return result.catch((err) => {
        if (res.headersSent) {
          console.error('[http] rejection after headers', err instanceof Error ? err.message : err);
          return;
        }
        return next(err);
      });
    }
    return result;
  };
}

export function installAsyncHandlers(app) {
  if (app.__asyncHandlers) return;
  for (const method of ['get', 'post', 'put', 'delete', 'patch', 'all', 'use']) {
    const original = app[method].bind(app);
    app[method] = function patched(path, ...handlers) {
      return original(path, ...handlers.map(wrapHandler));
    };
  }
  Object.defineProperty(app, '__asyncHandlers', { value: true });
}

export function httpErrorStatus(err) {
  const explicit = Number(err?.status);
  if (explicit >= 400 && explicit < 600) return explicit;
  if (err?.code === 'DEADLINE_EXCEEDED' || err?.code === 8 || err?.code === 14 || err?.code === 16) return 503;
  const message = String(err?.message || '');
  if (/Could not load the default credentials|DEADLINE_EXCEEDED|UNAVAILABLE|UNAUTHENTICATED|RESOURCE_EXHAUSTED/i.test(message)) {
    return 503;
  }
  return 500;
}

export function httpErrorMiddleware(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = httpErrorStatus(err);
  console.error('[http]', req.method, req.originalUrl || req.url, err?.message || err);
  res.status(status).json({ error: err?.message || 'request failed' });
}

export const SERVER_RELEASE = 'firestore-quota-2';

/** Liveness body. Must stay synchronous and must not touch Firestore. */
export function livenessPayload(env = process.env) {
  return {
    ok: true,
    release: SERVER_RELEASE,
    build: env.K_REVISION || env.GIT_COMMIT || SERVER_RELEASE,
    uptimeSec: Math.round(process.uptime()),
    port: Number(env.PORT) || 8080,
    firestore: { ok: null, checked: false, error: null },
  };
}
