import type { AgentId, AgentStatus, CompanionMessage, ExtensionMessage } from '@quacksteps/shared';
import { ALLOWED_EXTENSION_IDS, DEV_EXTENSION_ID, PROTOCOL_VERSION, QUACK_VERSION } from '@quacksteps/shared';
import { adapters } from './adapters/index.ts';
import { listFailingChecks } from './checks.ts';
import { loadConfig } from './config.ts';
import { MessageDecoder, encodeMessage } from './framing.ts';
import { log } from './log.ts';
import { MenuActivity, startMenuBar, type MenuStatus } from './menubar.ts';
import { readOverview } from './overview.ts';
import { canPickFolder, pickFolder } from './picker.ts';
import { cloneRepo } from './clone.ts';
import { run } from './exec.ts';
import { contractHome } from './paths.ts';
import { findClone, inspectWorkspace, probeFolder, saveWorkspace } from './repo.ts';
import { handleAsk } from './session.ts';
import { ValidationError, validateMessage } from './validate.ts';
import { enforceRetention } from './worktree.ts';

const STATUS_TTL_MS = 60_000;
// Chrome limits host-to-extension native messages to 1 MB; chunk large text deltas to 64 KB.
const MAX_TEXT_DELTA = 64 * 1024;

/**
 * Checks whether the caller's `chrome-extension://<id>/` origin is allowlisted.
 * The unpacked dev id is accepted only when this process was launched with
 * `QUACK_ALLOW_DEV=1` (the `--dev` install). Store installs leave it unset.
 */
export function isAllowedOrigin(origin: string | undefined, allowDev = process.env.QUACK_ALLOW_DEV === '1'): boolean {
  const ids = allowDev ? ALLOWED_EXTENSION_IDS : ALLOWED_EXTENSION_IDS.filter((id) => id !== DEV_EXTENSION_ID);
  return ids.some((id) => origin === `chrome-extension://${id}/`);
}

/** Runs the Chrome Native Messaging stdio event loop for an allowlisted extension origin. */
export function startHost(origin: string | undefined): void {
  if (!isAllowedOrigin(origin)) {
    log('rejected caller origin', String(origin));
    process.exit(1);
  }
  log('host started', QUACK_VERSION);
  let bar: ReturnType<typeof startMenuBar> | null = null;
  const activity = new MenuActivity();
  const showMenu = (status: MenuStatus | null) => {
    if (status) bar?.update(status);
  };
  // Chrome can exit the host without a clean stdin end. The helper also watches our pid.
  process.on('exit', () => bar?.stop());
  const config = loadConfig();
  // The overview is read every few minutes by a companion that lives only for
  // that. It must not flash a menu bar icon or clean up worktrees each time.
  const startSession = () => {
    if (bar) return;
    bar = startMenuBar();
    void enforceRetention(config, (owner, repo) => findClone(config, owner, repo)).catch((err: unknown) => {
      log('retention failed', err instanceof Error ? err.message : String(err));
    });
  };

  const send = (message: CompanionMessage) => {
    if (message.type === 'progress') showMenu(activity.progress(message.requestId, message.step));
    else if (message.type === 'event' && (message.event.type === 'done' || message.event.type === 'error')) {
      showMenu(activity.end(message.requestId));
    }
    if (message.type === 'event' && message.event.type === 'text' && message.event.delta.length > MAX_TEXT_DELTA) {
      const { delta } = message.event;
      for (let i = 0; i < delta.length; i += MAX_TEXT_DELTA) {
        process.stdout.write(encodeMessage({ ...message, event: { type: 'text', delta: delta.slice(i, i + MAX_TEXT_DELTA) } }));
      }
      return;
    }
    process.stdout.write(encodeMessage(message));
  };

  const statusCache = new Map<AgentId, { at: number; status: AgentStatus }>();
  const refreshStatus = async (id: AgentId): Promise<AgentStatus> => {
    const status = await adapters[id].isAvailable();
    statusCache.set(id, { at: Date.now(), status });
    return status;
  };
  // Stale-while-revalidate: return cached 'ready' status immediately and refresh
  // in the background after STATUS_TTL_MS. Non-ready states always re-check.
  const cachedStatus = async (id: AgentId): Promise<AgentStatus> => {
    const hit = statusCache.get(id);
    if (hit?.status.state !== 'ready') return refreshStatus(id);
    if (Date.now() - hit.at >= STATUS_TTL_MS) {
      hit.at = Date.now();
      refreshStatus(id).catch(() => {});
    }
    return hit.status;
  };

  const running = new Map<string, AbortController>();

  const handle = (message: ExtensionMessage) => {
    if (message.type !== 'overview') startSession();
    switch (message.type) {
      case 'status': {
        // Emit an immediate status response so the extension detects the host,
        // then emit incremental updates as each agent probe completes.
        const ids = Object.keys(adapters) as AgentId[];
        const done = new Map<AgentId, AgentStatus>();
        const report = () =>
          send({
            type: 'status',
            requestId: message.requestId,
            version: QUACK_VERSION,
            protocol: PROTOCOL_VERSION,
            capabilities: { workspace: true, pickFolder: canPickFolder(), clone: true },
            agents: ids.flatMap((id) => done.get(id) ?? []),
            pending: ids.filter((id) => !done.has(id)),
          });
        report();
        for (const id of ids) {
          refreshStatus(id).then((status) => {
            done.set(id, status);
            report();
          });
        }
        break;
      }
      case 'overview':
        readOverview(message.hiddenOrgs)
          .catch((err) => {
            log('overview failed', String(err));
            return { problem: 'unreadable' as const };
          })
          .then((result) => send({ type: 'overview', requestId: message.requestId, ...result }));
        break;
      case 'cancel':
        running.get(message.requestId)?.abort();
        showMenu(activity.end(message.requestId));
        break;
      case 'close_session':
        adapters[message.agent].closeSession?.(message.sessionId);
        break;
      case 'checks':
        listFailingChecks(message.pr)
          .then((result) => send({ type: 'checks', requestId: message.requestId, ...result }))
          .catch((err) => {
            log('checks failed', String(err));
            send({ type: 'checks', requestId: message.requestId, failing: [], available: false });
          });
        break;
      case 'workspace_check':
        inspectWorkspace({ pr: message.pr })
          .then((workspace) => send({ type: 'workspace', requestId: message.requestId, workspace }))
          .catch((err) => {
            log('workspace check failed', String(err));
            send({
              type: 'workspace',
              requestId: message.requestId,
              workspace: { configured: false, gitAvailable: false, roots: [], overrides: [], totalRepos: 0 },
              error: (err as Error).message,
            });
          });
        break;
      case 'pick_folder': {
        const prompt = message.pr
          ? `Choose your clone of ${message.pr.owner}/${message.pr.repo}, or the folder that holds your repos.`
          : 'Choose the folder that holds your repos.';
        const controller = new AbortController();
        running.set(message.requestId, controller);
        pickFolder(prompt, controller.signal)
          .then(async (result) => {
            const probe = !result.path
              ? undefined
              : result.readable
                ? await probeFolder(result.path)
                : { path: contractHome(result.path), kind: 'folder' as const, state: 'blocked' as const, repoCount: 0 };
            send({ type: 'folder_picked', requestId: message.requestId, ...result, ...(probe && { probe }) });
          })
          .catch((err) => {
            log('pick folder failed', String(err));
            send({ type: 'folder_picked', requestId: message.requestId, path: null, error: 'The folder dialog could not open.' });
          })
          .finally(() => running.delete(message.requestId));
        break;
      }
      case 'clone_repo': {
        const controller = new AbortController();
        running.set(message.requestId, controller);
        showMenu(activity.begin(message.requestId, `Cloning ${message.pr.owner}/${message.pr.repo}`));
        cloneRepo(message.pr, message.into, controller.signal, (phase, percent) =>
          send({ type: 'clone_progress', requestId: message.requestId, phase, ...(percent !== undefined && { percent }) }),
        )
          .catch((err): { error: string } => {
            log('clone failed', String(err));
            return { error: (err as Error).message };
          })
          .then((result) => send({ type: 'cloned', requestId: message.requestId, ...result }))
          .finally(() => {
            running.delete(message.requestId);
            showMenu(activity.end(message.requestId));
          });
        break;
      }
      case 'open_privacy_settings': {
        if (process.platform !== 'darwin') {
          send({ type: 'action_result', requestId: message.requestId, ok: false, error: 'Only available on macOS.' });
          break;
        }
        run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'], { timeoutMs: 10_000 }).then(
          (res) => send({ type: 'action_result', requestId: message.requestId, ok: res.code === 0, ...(res.code !== 0 && { error: 'System Settings did not open.' }) }),
        );
        break;
      }
      case 'workspace_save':
        saveWorkspace(message)
          .then((result) => send({ type: 'workspace', requestId: message.requestId, ...result }))
          .catch((err) => {
            log('workspace save failed', String(err));
            send({
              type: 'workspace',
              requestId: message.requestId,
              workspace: { configured: false, gitAvailable: false, roots: [], overrides: [], totalRepos: 0 },
              error: (err as Error).message,
            });
          });
        break;
      case 'ask': {
        showMenu(activity.begin(message.requestId, `${message.pr.owner}/${message.pr.repo}#${message.pr.number}`));
        const controller = new AbortController();
        running.set(message.requestId, controller);
        handleAsk(message, send, controller.signal, cachedStatus).finally(() => running.delete(message.requestId));
        break;
      }
    }
  };

  const decoder = new MessageDecoder();
  process.stdin.on('data', (chunk: Buffer) => {
    let messages: unknown[];
    try {
      messages = decoder.push(chunk);
    } catch (err) {
      log('framing error, exiting:', String(err));
      process.exit(1);
    }
    for (const raw of messages) {
      try {
        handle(validateMessage(raw));
      } catch (err) {
        const requestId = (raw as { requestId?: unknown })?.requestId;
        log('rejected message:', err instanceof ValidationError ? err.message : String(err));
        if (typeof requestId === 'string' && requestId.length <= 100) {
          send({ type: 'event', requestId, event: { type: 'error', code: 'bad_request', message: (err as Error).message } });
        }
      }
    }
  });

  // When the browser closes the native port, abort in-flight requests and terminate agent processes.
  process.stdin.on('end', () => {
    log('port closed, stopping', running.size, 'request(s)');
    for (const c of running.values()) c.abort();
    for (const adapter of Object.values(adapters)) adapter.shutdown?.();
    bar?.stop();
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
