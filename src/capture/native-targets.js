'use strict';

const { abortable } = require('./http');

const additionalTargetMessage = 'native browser capture does not support additional targets';
const unsupportedMessage = 'native browser transport requires browser target interception';
const targetTypes = new Set(['page', 'tab', 'iframe', 'worker', 'service_worker', 'shared_worker', 'other']);
function additionalTargetError(info) {
  const error = new Error(additionalTargetMessage);
  if (targetTypes.has(info?.type)) error.targetType = info.type;
  return error;
}

// Response budgets belong to the captured page. Pause extra targets before
// running them, rather than allowing workers/popups to escape that accounting.
async function guardNativeTargets(page, options = {}, fail) {
  const closing = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, closing.signal]) : closing.signal;
  signal.throwIfAborted();
  const sessions = new Set();
  const listeners = new Map();
  const pending = new Set();
  const rejected = new Set();
  const permitted = new Set();
  let browserSession;
  let pageSession;
  let mainId;
  let failure;
  let closed = false;
  const send = (session, method, params) => abortable(Promise.resolve().then(() => {
    signal.throwIfAborted();
    return session.send(method, params);
  }), signal);
  const report = error => {
    if (failure || closed) return;
    failure = error;
    fail?.(error);
  };
  const track = promise => {
    const task = Promise.resolve(promise).catch(error => report(error));
    pending.add(task);
    task.finally(() => pending.delete(task)).catch(() => {});
    return task;
  };
  const open = async promise => {
    const created = await abortable(Promise.resolve(promise).then(async session => {
      if (!session || ['send', 'on', 'off', 'detach'].some(name => typeof session[name] !== 'function')) {
        try { await session?.detach?.(); } catch {}
        throw new Error(unsupportedMessage);
      }
      if (closed || signal.aborted) { void Promise.resolve().then(() => session?.detach?.()).catch(() => {}); }
      else sessions.add(session);
      return session;
    }), signal);
    return created;
  };
  const reject = info => {
    if (failure || closed || signal.aborted || rejected.has(info.targetId)) return;
    rejected.add(info.targetId);
    // The failure callback aborts the owning isolated browser capture. Sending
    // another close RPC after that abort can only race its connection cleanup.
    report(additionalTargetError(info));
  };
  const attach = session => {
    if (listeners.has(session)) return;
    const attached = event => {
      if (closed) return;
      const info = event.targetInfo;
      if (!info || !permitted.has(info.targetId)) {
        if (info?.targetId) reject(info);
        else report(new Error(unsupportedMessage));
        return;
      }
      track((async () => {
        const child = session.connection?.()?.session?.(event.sessionId);
        if (!child || typeof child.send !== 'function' || typeof child.on !== 'function'
          || typeof child.off !== 'function' || typeof child.detach !== 'function') throw new Error(unsupportedMessage);
        // The current Chromium target tree includes tab -> page -> worker.
        // Register each permitted parent before allowing it to run.
        sessions.add(child);
        attach(child);
        await send(child, 'Target.setAutoAttach', {
          autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
          filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}],
        });
        // A tab target only supports Target auto-attach; execution belongs to
        // its child page target, which gets its own paused attachment event.
        if (event.waitingForDebugger && info.type !== 'tab') await send(child, 'Runtime.runIfWaitingForDebugger');
      })());
    };
    session.on('Target.attachedToTarget', attached);
    listeners.set(session, attached);
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    closing.abort();
    if (browserSession) browserSession.off('Target.targetCreated', created);
    for (const [session, listener] of listeners) session.off('Target.attachedToTarget', listener);
    listeners.clear();
    await Promise.allSettled([...sessions].map(session => Promise.resolve().then(() => session.detach())));
    sessions.clear();
    await Promise.allSettled([...pending]);
  };
  const created = event => {
    if (closed || event.targetInfo?.type === 'browser') return;
    if (!event.targetInfo?.targetId) return report(new Error(unsupportedMessage));
    if (!permitted.has(event.targetInfo.targetId)) reject(event.targetInfo);
  };
  try {
    const browser = page.browser?.();
    const browserTarget = browser?.target?.();
    if (typeof page.createCDPSession !== 'function' || typeof browserTarget?.createCDPSession !== 'function') throw new Error(unsupportedMessage);
    pageSession = await open(page.createCDPSession());
    browserSession = await open(browserTarget.createCDPSession());
    const { targetInfo } = await send(pageSession, 'Target.getTargetInfo');
    mainId = targetInfo?.targetId;
    if (!mainId) throw new Error(unsupportedMessage);
    permitted.add(mainId);
    const { targetInfos } = await send(browserSession, 'Target.getTargets', { filter: [{}] });
    if (!Array.isArray(targetInfos)) throw new Error(unsupportedMessage);
    for (const info of targetInfos) {
      if (['page', 'tab'].includes(info.type) && ['', 'about:blank'].includes(info.url)) permitted.add(info.targetId);
      else if (info.type !== 'browser' && info.targetId !== mainId) throw additionalTargetError(info);
    }
    const browserContextId = page.browserContext?.()?.id;
    await send(browserSession, 'Browser.setDownloadBehavior', {
      behavior: 'deny', ...(browserContextId ? { browserContextId } : {}),
    });
    // Watch future top-level targets too. Existing inert startup targets are
    // allowed by ID; a newly created about:blank popup is still rejected.
    browserSession.on('Target.targetCreated', created);
    attach(pageSession);
    attach(browserSession);
    await send(pageSession, 'Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}],
    });
    await send(browserSession, 'Target.setDiscoverTargets', { discover: true, filter: [{}] });
    await send(browserSession, 'Target.setAutoAttach', {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      // Chromium rejects a browser-level filter that includes both tabs and
      // pages. Attach pages through the tab sessions configured above.
      filter: [{ type: 'browser', exclude: true }, { type: 'page', exclude: true }, {}],
    });
    while (pending.size) await Promise.allSettled([...pending]);
    signal.throwIfAborted();
    if (failure) throw failure;
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { guardNativeTargets };
