import { type ReactNode, memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type {
  AgentId,
  AgentStatus,
  AskTask,
  CheckRun,
  CodeSelection,
  CompanionMessage,
  ErrorCode,
  FolderPickedResponse,
  FixStep,
  HistoryTurn,
  ProgressStep,
  WorkspaceStatus,
} from '@quacksteps/shared';
import { INSTALL_COMMAND, PROTOCOL_VERSION, QUACK_VERSION, answerProse, ciCommentText, isOlderVersion, parseCiReport, parseSuggestedChange } from '@quacksteps/shared';
import { type CompanionClient, newRequestId } from '../lib/client';
import { type FileTarget, prKey, selectionChip, selectionLabel } from '../lib/github';
import type { PanelPage } from '../lib/page';
import type { RevealResult, TabRequest } from '../lib/messages';
import { AgentPicker, ModelPicker, StatusDot, agentLabel, agentNeedsUpdate, agentStateLabel, modelLabel } from './AgentPicker';
import { AnswerBody } from './CiReport';
import { HomeIntro, usePrListSwitch } from './Home';
import { HomeSettings, Overview, usePrListState } from './Overview';
import { SuggestedChangeCard } from './SuggestedChange';
import { Footprints, LiveTrail, TrailRecap } from './ActivityTrail';
import { DuckError, DuckSuccess, QuackstepsLogo, StatusIcon } from './brand';
import { CommandBlock, FixSteps } from './FixSteps';
import { ArrowUp, ChevronRight, Circle, Close, CollapsePanel, FileIcon, Gear, Plus, Retry, Search, StopSquare, Terminal, Warning } from './icons';
import { hasUpdate, useUpdates } from './Updates';
import { type CloneState, ClonedIntro, type FolderActions, Onboarding, type PickHandler, RepoMissing, type SavePatch, SettingsView } from './Setup';
import type { RepoLink } from './Markdown';
import { type Phase, ROTATE_MS, messagesFor, nextMessage, pickPhase } from './thinking';

interface Turn {
  id: string;
  question: string;
  selections: CodeSelection[];
  agent: AgentId;
  model: string;
  steps: { step: ProgressStep; at: number; detail?: string }[];
  activity: string[];
  text: string;
  status: 'running' | 'done' | 'error';
  error?: { code: ErrorCode | 'disconnected'; message: string; fixSteps?: FixStep[] };
  headSha?: string;
  startedAt: number;
  finishedAt?: number;
  /** First question of the thread, which also creates or refreshes the worktree. */
  first: boolean;
  /** Set for answers started from a button: Check CI, or the files worth reading first. */
  task?: AskTask;
}

interface Thread {
  agent: AgentId;
  sessionId: string | null;
  turns: Turn[];
}

type Action =
  | { type: 'start'; key: string; turn: Turn }
  | { type: 'update'; key: string; id: string; patch: (t: Turn) => Partial<Turn> }
  | { type: 'session'; key: string; sessionId: string | null }
  | { type: 'reset'; key: string; agent: AgentId }
  /** Another agent continues the thread: same turns, new session. */
  | { type: 'switch'; key: string; agent: AgentId };

function threadsReducer(state: Record<string, Thread>, action: Action): Record<string, Thread> {
  const thread = state[action.key];
  switch (action.type) {
    case 'start': {
      const base = thread ?? { agent: action.turn.agent, sessionId: null, turns: [] };
      return { ...state, [action.key]: { ...base, turns: [...base.turns, action.turn] } };
    }
    case 'update':
      if (!thread) return state;
      return {
        ...state,
        [action.key]: { ...thread, turns: thread.turns.map((t) => (t.id === action.id ? { ...t, ...action.patch(t) } : t)) },
      };
    case 'session':
      if (!thread) return state;
      return { ...state, [action.key]: { ...thread, sessionId: action.sessionId } };
    case 'reset':
      return { ...state, [action.key]: { agent: action.agent, sessionId: null, turns: [] } };
    case 'switch':
      if (!thread) return state;
      return { ...state, [action.key]: { ...thread, agent: action.agent, sessionId: null } };
  }
}

type Connection =
  | { state: 'checking' }
  | { state: 'connected'; version: string; protocol: number; workspaceSupported?: boolean; pickFolderSupported?: boolean; cloneSupported?: boolean }
  | { state: 'disconnected'; error: string };

const EXPLAIN_CI = 'Explain failing CI';
const IMPORTANT_FILES = 'Which files should I read first, and why?';

interface Prefs {
  agent: AgentId;
  models: Partial<Record<AgentId, string>>;
  recentModels?: Partial<Record<AgentId, string[]>>;
}

/** A PR the user asked about, listed on the panel's start screen. */
interface RecentPr {
  owner: string;
  repo: string;
  number: number;
  title?: string;
  questions: number;
  at: number;
}

const PREFS_KEY = 'quack.prefs';
const RECENT_KEY = 'quack.recent';
/** Set once first-time setup is finished, or skipped because a config already existed. */
const ONBOARDED_KEY = 'quack.onboarded';
const MAX_RECENT = 5;
const SHORTCUT = /Mac/.test(navigator.platform) ? '⌘⇧K' : 'Ctrl+Shift+K';
/** Earlier turns sent to an agent that joins a thread, newest last. */
const MAX_HISTORY = 5;
const MAX_HISTORY_ANSWER = 4000;

const sameSelection = (a: CodeSelection, b: CodeSelection) =>
  a.path === b.path && a.fileAnchor === b.fileAnchor && a.side === b.side && a.startLine === b.startLine && a.endLine === b.endLine &&
  !!a.wholeFile === !!b.wholeFile && (a.comment?.id ?? a.comment?.body) === (b.comment?.id ?? b.comment?.body);

/** What the attached context is, for copy that names it. */
const kindOf = (s: CodeSelection) => (s.comment ? 'comment' : s.wholeFile ? 'file' : 'code');
const onlyKind = (chips: CodeSelection[]) => (chips.length && chips.every((c) => kindOf(c) === kindOf(chips[0])) ? kindOf(chips[0]) : null);

/** Companions from before comments could be attached ignore `comment` but read `text`; newer ones do the opposite. */
const commentAsText = (s: CodeSelection): CodeSelection =>
  s.comment ? { ...s, text: [s.comment, ...(s.comment.replies ?? [])].map((c) => `${c.author} commented: ${c.body}`).join('\n\n').slice(0, 20_000) } : s;

const shortSha = (sha?: string) => sha?.slice(0, 7);

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** True once `value` has stayed true for `ms`. */
function useDelayed(value: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!value) {
      setLate(false);
      return;
    }
    const id = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return value && late;
}

function duration(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  return `${Math.floor(s / 60)} min${s % 60 >= 1 ? ` ${Math.round(s % 60)} s` : ''}`;
}

function timeAgo(at: number, now = Date.now()): string {
  const min = (now - at) / 60_000;
  if (min < 1) return 'just now';
  if (min < 60) return `${Math.round(min)} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 1) return 'yesterday';
  if (days < 7) return new Date(at).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const lineCount = (s: CodeSelection) => (s.startLine ? (s.endLine ?? s.startLine) - s.startLine + 1 : 0);

function historyOf(turns: Turn[]): HistoryTurn[] {
  return turns
    .filter((t) => t.status === 'done' && t.text.trim())
    .slice(-MAX_HISTORY)
    .map((t) => {
      const answer = answerProse(t.text);
      return { question: t.question, answer: answer.length > MAX_HISTORY_ANSWER ? `${answer.slice(0, MAX_HISTORY_ANSWER)}\n[…]` : answer };
    });
}

type Tone = 'ok' | 'warn' | 'err' | 'idle' | 'busy';

export function Panel({ page, client }: { page: PanelPage; client: CompanionClient }) {
  const pr = page.pr;
  const key = pr ? prKey(pr) : '';

  const [connection, setConnection] = useState<Connection>({ state: 'checking' });
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  /** Agents the companion is still checking. */
  const [pendingAgents, setPendingAgents] = useState<AgentId[]>([]);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [prefs, setPrefs] = useState<Prefs>({ agent: 'cursor', models: {} });
  const [recent, setRecent] = useState<RecentPr[]>([]);
  /** Failing checks for the open PR. Null until the companion answers. */
  const [checks, setChecks] = useState<{ failing: CheckRun[]; available: boolean } | null>(null);
  /** Asked before the agent was known to be ready; sent once it is. */
  const [queued, setQueued] = useState(false);
  const [threads, dispatch] = useReducer(threadsReducer, {});
  const [chips, setChips] = useState<CodeSelection[]>([]);
  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState<{ requestId: string; turnId: string } | null>(null);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceStatus | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [workspaceFeedback, setWorkspaceFeedback] = useState<{ error?: string; notice?: string } | null>(null);
  /** Null until storage answers. */
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  const [onboarding, setOnboarding] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The open folder dialog's request, so Cancel can close it. */
  const [picking, setPicking] = useState<string | null>(null);
  const [clone, setClone] = useState<CloneState | null>(null);
  const cancelledClones = useRef(new Set<string>());
  /** The comment just copied for GitHub, offered again from the toast. */
  const [toast, setToast] = useState<{ selection: CodeSelection | null; seq: number } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const answerEndRef = useRef<HTMLDivElement>(null);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const thread = threads[key];
  const listSwitch = usePrListSwitch();
  const listState = usePrListState(!pr && listSwitch.on);
  const agent = prefs.agent;
  const agentStatus = agents.find((b) => b.id === agent);
  const modelFor = (id: AgentId) => prefs.models[id] ?? agents.find((b) => b.id === id)?.models[0] ?? '';
  const model = modelFor(agent);
  const offline = connection.state === 'disconnected';
  const loading = !offline && !agentStatus && (connection.state === 'checking' || pendingAgents.includes(agent));

  useEffect(() => {
    browser.storage.local.get(PREFS_KEY).then((r) => {
      const saved = r[PREFS_KEY] as (Partial<Prefs> & { backend?: AgentId }) | undefined;
      const chosen = saved?.agent ?? saved?.backend;
      if (chosen) setPrefs({ agent: chosen, models: saved?.models ?? {}, recentModels: saved?.recentModels });
    });
    browser.storage.local.get(RECENT_KEY).then((r) => setRecent((r[RECENT_KEY] as RecentPr[] | undefined) ?? []));
    browser.storage.local.get(ONBOARDED_KEY).then((r) => setOnboarded(Boolean(r[ONBOARDED_KEY])));
  }, []);

  const markOnboarded = () => {
    setOnboarded(true);
    browser.storage.local.set({ [ONBOARDED_KEY]: true });
  };

  function recordQuestion(about: NonNullable<PanelPage['pr']>) {
    setRecent((list) => {
      const old = list.find((r) => prKey(r) === prKey(about));
      const entry: RecentPr = {
        owner: about.owner,
        repo: about.repo,
        number: about.number,
        title: about.title ?? old?.title,
        questions: (old?.questions ?? 0) + 1,
        at: Date.now(),
      };
      const next = [entry, ...list.filter((r) => r !== old)].slice(0, MAX_RECENT);
      browser.storage.local.set({ [RECENT_KEY]: next });
      return next;
    });
  }

  const savePrefs = (next: Prefs) => {
    setPrefs(next);
    browser.storage.local.set({ [PREFS_KEY]: next });
  };

  const checkStatus = useCallback(() => {
    // Keep the offline screen up while retrying instead of flashing "Connecting".
    setConnection((c) => (c.state === 'disconnected' ? c : { state: 'checking' }));
    const requestId = newRequestId();
    client.send({ type: 'status', requestId }, (msg) => {
      if (msg.type !== 'status') return;
      const pending = msg.pending ?? [];
      const reported = msg.agents ?? [];
      setConnection({
        state: 'connected',
        version: msg.version,
        protocol: msg.protocol ?? 0,
        workspaceSupported: Boolean(msg.capabilities?.workspace),
        pickFolderSupported: Boolean(msg.capabilities?.pickFolder),
        cloneSupported: Boolean(msg.capabilities?.clone),
      });
      setPendingAgents(pending);
      // While a re-check is running, keep showing the previous result for agents not checked yet.
      setAgents((prev) =>
        pending.length
          ? [...prev.map((b) => reported.find((n) => n.id === b.id) ?? b), ...reported.filter((n) => !prev.some((b) => b.id === n.id))]
          : reported,
      );
      if (!pending.length) setCheckedAt(Date.now());
    });
  }, [client]);

  useEffect(() => {
    checkStatus();
    return client.onDisconnect((error, requestIds) => {
      setConnection({ state: 'disconnected', error });
      setWorkspace(null);
      setWorkspaceBusy(false);
      setPicking(null);
      setClone((c) => (c?.status === 'running' ? { key: c.key, status: 'failed', into: c.into, error: 'The companion stopped while cloning.' } : c));
      setRunning((r) => (r && requestIds.includes(r.requestId) ? null : r));
      for (const k of Object.keys(threadsRef.current)) {
        for (const t of threadsRef.current[k].turns) {
          if (t.status === 'running') {
            dispatch({
              type: 'update',
              key: k,
              id: t.id,
              patch: () => ({ status: 'error', finishedAt: Date.now(), error: { code: 'disconnected', message: `Companion disconnected: ${error}` } }),
            });
          }
        }
      }
    });
  }, [client, checkStatus]);

  const updates = useUpdates({
    companionVersion: connection.state === 'connected' ? connection.version : undefined,
    busy: Boolean(running) || clone?.status === 'running',
  });

  /** `quiet` looks again without showing that it is looking. */
  const checkWorkspace = useCallback((quiet = false) => {
    if (connection.state !== 'connected' || !connection.workspaceSupported) return;
    const requestId = newRequestId();
    if (!quiet) setWorkspaceBusy(true);
    client.send(
      {
        type: 'workspace_check',
        requestId,
        ...(pr && { pr: { owner: pr.owner, repo: pr.repo } }),
      },
      (msg) => {
        if (msg.type === 'workspace') {
          setWorkspace(msg.workspace);
          if (quiet) return;
          setWorkspaceFeedback(msg.error || msg.notice ? { error: msg.error, notice: msg.notice } : null);
          setWorkspaceBusy(false);
        } else if (!quiet && msg.type === 'event' && msg.event.type === 'error') {
          setWorkspaceFeedback({ error: msg.event.message });
          setWorkspaceBusy(false);
        }
      },
    );
  }, [client, connection.state, connection.state === 'connected' ? connection.workspaceSupported : false, pr?.owner, pr?.repo]);

  const saveWorkspace = useCallback(
    (patch: SavePatch) => {
      if (connection.state !== 'connected' || !connection.workspaceSupported) return;
      const requestId = newRequestId();
      setWorkspaceBusy(true);
      client.send(
        {
          type: 'workspace_save',
          requestId,
          ...patch,
          ...(pr && { pr: { owner: pr.owner, repo: pr.repo } }),
        },
        (msg) => {
          if (msg.type === 'workspace') {
            setWorkspace(msg.workspace);
            setWorkspaceFeedback(msg.error || msg.notice ? { error: msg.error, notice: msg.notice } : null);
            setWorkspaceBusy(false);
          } else if (msg.type === 'event' && msg.event.type === 'error') {
            setWorkspaceFeedback({ error: msg.event.message });
            setWorkspaceBusy(false);
          }
        },
      );
    },
    [client, connection.state, connection.state === 'connected' ? connection.workspaceSupported : false, pr?.owner, pr?.repo],
  );

  const pickFolderSupported = connection.state === 'connected' && Boolean(connection.pickFolderSupported);
  const cloneSupported = connection.state === 'connected' && Boolean(connection.cloneSupported);

  /** Saves what was picked unless the caller handles it: the companion re-tests it and reports a block itself. */
  const savePicked: PickHandler = useCallback(
    (r) => {
      if (r.path) saveWorkspace({ addPath: r.path });
    },
    [saveWorkspace],
  );

  const pickFolder = useCallback(
    (onPicked: PickHandler = savePicked) => {
      if (!pickFolderSupported) return;
      const requestId = newRequestId();
      setPicking(requestId);
      setWorkspaceFeedback(null);
      client.send(
        {
          type: 'pick_folder',
          requestId,
          ...(pr && { pr: { owner: pr.owner, repo: pr.repo } }),
        },
        (msg) => {
          if (msg.type === 'folder_picked') {
            setPicking((p) => (p === requestId ? null : p));
            if (msg.error) setWorkspaceFeedback({ error: msg.error });
            if (msg.path) onPicked(msg as FolderPickedResponse);
          } else if (msg.type === 'event' && msg.event.type === 'error') {
            setPicking((p) => (p === requestId ? null : p));
            setWorkspaceFeedback({ error: msg.event.message });
          }
        },
      );
    },
    [client, pickFolderSupported, savePicked, pr?.owner, pr?.repo],
  );

  const cancelPick = useCallback(() => {
    if (!picking) return;
    client.send({ type: 'cancel', requestId: picking });
    setPicking(null);
  }, [client, picking]);

  const openPrivacy = useCallback(() => {
    client.send({ type: 'open_privacy_settings', requestId: newRequestId() }, (msg) => {
      if (msg.type === 'action_result' && !msg.ok && msg.error) setWorkspaceFeedback({ error: msg.error });
    });
  }, [client]);

  function startClone(into: string) {
    if (!pr || !cloneSupported) return;
    const requestId = newRequestId();
    const cloneKey = key;
    const dest = `${into.replace(/\/+$/, '')}/${pr.repo}`;
    setClone({ key: cloneKey, status: 'running', requestId, into, dest, phase: 'Starting' });
    client.send({ type: 'clone_repo', requestId, pr: { owner: pr.owner, repo: pr.repo }, into }, (msg) => {
      if (msg.type === 'clone_progress') {
        setClone((c) => (c?.status === 'running' && c.requestId === requestId ? { ...c, phase: msg.phase, percent: msg.percent } : c));
      } else if (msg.type === 'cloned' || (msg.type === 'event' && msg.event.type === 'error')) {
        if (cancelledClones.current.delete(requestId)) return;
        if (msg.type === 'cloned' && msg.path) {
          setClone({ key: cloneKey, status: 'done', path: msg.path });
          checkWorkspace();
        } else {
          const error = msg.type === 'cloned' ? msg.error ?? 'git clone failed.' : msg.type === 'event' && msg.event.type === 'error' ? msg.event.message : '';
          setClone({ key: cloneKey, status: 'failed', into, error, command: msg.type === 'cloned' ? msg.command : undefined });
          setQueued(false);
        }
      }
    });
  }

  function cancelClone() {
    if (clone?.status !== 'running') return;
    cancelledClones.current.add(clone.requestId);
    client.send({ type: 'cancel', requestId: clone.requestId });
    setClone(null);
    setQueued(false);
  }

  const folders: FolderActions = {
    workspace,
    busy: workspaceBusy,
    feedback: workspaceFeedback,
    picking: picking !== null,
    pick: pickFolderSupported ? pickFolder : undefined,
    cancelPick,
    save: saveWorkspace,
    test: () => checkWorkspace(),
    openPrivacy: workspace?.canOpenPrivacySettings ? openPrivacy : undefined,
  };

  // First run: no config on disk and setup never finished. An existing config counts as set up.
  useEffect(() => {
    if (onboarded !== false || !workspace || onboarding) return;
    if (workspace.configured) markOnboarded();
    else setOnboarding(true);
  }, [onboarded, workspace, onboarding]);

  useEffect(() => {
    if (connection.state !== 'connected' || !connection.workspaceSupported) return;
    setWorkspaceFeedback(null);
    checkWorkspace();
  }, [connection.state, connection.state === 'connected' ? connection.workspaceSupported : false, pr?.owner, pr?.repo, checkWorkspace]);

  // Failing checks for the empty state's "Check CI" row. Hidden when gh can't answer.
  useEffect(() => {
    if (!pr || connection.state !== 'connected') return;
    const requestId = newRequestId();
    let live = true;
    setChecks(null);
    client.send(
      {
        type: 'checks',
        requestId,
        pr: { owner: pr.owner, repo: pr.repo, number: pr.number, headSha: pr.headSha, baseRef: pr.baseRef, title: pr.title },
      },
      (msg) => {
        if (live && msg.type === 'checks') setChecks({ failing: msg.failing, available: msg.available });
      },
    );
    return () => {
      live = false;
      client.forget(requestId);
    };
  }, [client, connection.state, pr?.owner, pr?.repo, pr?.number, pr?.headSha, pr?.baseRef, pr?.title]);

  // The offline screen promises a retry every 5 s.
  useEffect(() => {
    if (!offline) return;
    const id = setInterval(checkStatus, 5000);
    return () => clearInterval(id);
  }, [offline, checkStatus]);

  // Shortcut or in-page button: attach the selection and focus the input.
  useEffect(() => {
    const { seq, selection } = page.attachRequest;
    if (!seq) return;
    if (selection) addChip(selection);
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [page.attachRequest.seq]);

  useEffect(() => {
    answerEndRef.current?.scrollIntoView({ block: 'end' });
  }, [thread?.turns.at(-1)?.text.length, thread?.turns.at(-1)?.activity.length, thread?.turns.length]);

  // Esc stops a running answer (unless it is closing a menu).
  useEffect(() => {
    if (!running) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.menu-popover')) stop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [running]);

  function addChip(selection: CodeSelection) {
    setChips((prev) => (prev.some((c) => sameSelection(c, selection)) ? prev : [...prev, selection]));
  }

  /** Starts a fresh thread and lets the companion stop the agent kept open for the old one. */
  function resetThread(nextAgent: AgentId) {
    const old = threadsRef.current[key];
    if (old?.sessionId) {
      client.send({ type: 'close_session', requestId: newRequestId(), agent: old.agent, sessionId: old.sessionId });
    }
    dispatch({ type: 'reset', key, agent: nextAgent });
  }

  /** The next question goes to another agent, which gets the thread's earlier turns as history. */
  function switchThread(nextAgent: AgentId) {
    const old = threadsRef.current[key];
    if (!old || old.agent === nextAgent) return;
    if (old.sessionId) {
      client.send({ type: 'close_session', requestId: newRequestId(), agent: old.agent, sessionId: old.sessionId });
    }
    dispatch({ type: 'switch', key, agent: nextAgent });
  }

  function selectAgent(id: AgentId) {
    if (id === agent) return;
    savePrefs({ ...prefs, agent: id });
    if (key && thread?.turns.length) switchThread(id);
  }

  function selectModel(m: string) {
    const recent = [m, ...(prefs.recentModels?.[agent] ?? []).filter((r) => r !== m)].slice(0, 5);
    savePrefs({ ...prefs, models: { ...prefs.models, [agent]: m }, recentModels: { ...prefs.recentModels, [agent]: recent } });
  }

  function ask(text = question, selections = chips, useAgent = agent, task?: AskTask) {
    const status = agents.find((b) => b.id === useAgent);
    if (!pr || !text.trim() || running || status?.state !== 'ready') return;
    const useModel = modelFor(useAgent);
    const current = threadsRef.current[key];
    const sessionId = current?.agent === useAgent ? current.sessionId : null;
    if (current && current.agent !== useAgent) switchThread(useAgent);
    const history = !sessionId && current?.turns.length ? historyOf(current.turns) : [];

    const requestId = newRequestId();
    const turn: Turn = {
      id: requestId,
      question: text.trim(),
      selections,
      agent: useAgent,
      model: useModel,
      steps: [],
      activity: [],
      text: '',
      status: 'running',
      startedAt: Date.now(),
      first: !sessionId,
      task,
    };
    const turnKey = key;
    dispatch({ type: 'start', key: turnKey, turn });
    recordQuestion(pr);
    setRunning({ requestId, turnId: turn.id });
    setQuestion('');
    setChips([]);

    const update = (patch: (t: Turn) => Partial<Turn>) => dispatch({ type: 'update', key: turnKey, id: turn.id, patch });
    client.send(
      {
        type: 'ask',
        requestId,
        agent: useAgent,
        model: useModel,
        pr: { owner: pr.owner, repo: pr.repo, number: pr.number, headSha: pr.headSha, baseRef: pr.baseRef, title: pr.title },
        selections: turn.selections.map(commentAsText),
        question: turn.question,
        sessionId,
        ...(history.length && { history }),
        // An older companion rejects tasks it doesn't know; the question alone still gets an answer.
        ...(task && !(task === 'important_files' && companionOutdated) && { task }),
      },
      (msg: CompanionMessage) => {
        if (msg.type === 'progress') {
          update((t) => ({ steps: [...t.steps, { step: msg.step, at: Date.now(), detail: msg.detail }] }));
        } else if (msg.type === 'event') {
          const ev = msg.event;
          if (ev.type === 'text') update((t) => ({ text: t.text + ev.delta }));
          else if (ev.type === 'tool') update((t) => ({ activity: [...t.activity, ev.summary] }));
          else if (ev.type === 'done') {
            update(() => ({ status: 'done', finishedAt: Date.now(), headSha: ev.headSha, model: ev.model || turn.model }));
            dispatch({ type: 'session', key: turnKey, sessionId: ev.sessionId });
            setRunning(null);
          } else if (ev.type === 'error') {
            update(() => ({ status: 'error', finishedAt: Date.now(), error: { code: ev.code, message: ev.message, fixSteps: ev.fixSteps } }));
            setRunning(null);
            if (ev.code === 'agent_not_installed' || ev.code === 'agent_not_logged_in') checkStatus();
          }
        }
      },
    );
  }

  const cloning = clone?.status === 'running' && clone.key === key;
  const prRepo = pr ? `${pr.owner}/${pr.repo}`.toLowerCase() : '';
  const matchForPr = workspace?.prMatch?.repo === prRepo ? workspace.prMatch : undefined;
  // A quick check stays invisible; a slow one (the deep search) shows "Looking for…".
  const slowSearch = useDelayed(Boolean(pr) && workspaceBusy && !matchForPr?.found, 600);
  // After a failed clone, a copy that turns up some other way settles it.
  const cloneHere = clone?.key === key && !(clone.status === 'failed' && matchForPr?.found) ? clone : null;
  const repoMissing = Boolean(cloneHere && cloneHere.status !== 'done') || slowSearch || matchForPr?.found === false;
  const justCloned = cloneHere?.status === 'done' && matchForPr?.found ? (matchForPr.path ?? cloneHere.path) : null;

  // The failed screen offers a command to run by hand, so look for its result.
  const cloneFailed = cloneHere?.status === 'failed' && !picking;
  useEffect(() => {
    if (!cloneFailed) return;
    const id = setInterval(() => checkWorkspace(true), 10_000);
    return () => clearInterval(id);
  }, [cloneFailed, checkWorkspace]);

  function submit() {
    if (loading || cloning) setQueued(!!question.trim());
    else ask();
  }

  useEffect(() => {
    if (!queued || loading || cloning) return;
    setQueued(false);
    ask();
  }, [queued, loading, cloning]);

  function stop() {
    if (!running) return;
    client.send({ type: 'cancel', requestId: running.requestId });
  }

  function retry(turn: Turn, withAgent?: AgentId) {
    if (withAgent) {
      savePrefs({ ...prefs, agent: withAgent });
      ask(turn.question, turn.selections, withAgent, turn.task);
    } else {
      ask(turn.question, turn.selections, turn.agent, turn.task);
    }
  }

  /** Scrolls the PR tab's diff to the file; opens it in a new tab when the diff doesn't have it. */
  function revealFile(target: FileTarget, url: string) {
    const fallback = () => window.open(url, '_blank', 'noopener,noreferrer');
    if (page.tabId === null) return fallback();
    browser.tabs
      .sendMessage(page.tabId, { kind: 'reveal-file', ...target } satisfies TabRequest)
      .then((result) => {
        if ((result as RevealResult | undefined) !== 'scrolled' && result !== 'navigating') fallback();
      })
      .catch(fallback);
  }

  function openComment(selection: CodeSelection | null) {
    if (page.tabId === null) return;
    browser.tabs.sendMessage(page.tabId, { kind: 'open-comment', selection } satisfies TabRequest).catch(() => {});
  }

  async function postComment(selection: CodeSelection | null, text: string) {
    await navigator.clipboard.writeText(text);
    openComment(selection);
    setToast((t) => ({ selection, seq: (t?.seq ?? 0) + 1 }));
  }

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 12_000);
    return () => clearTimeout(id);
  }, [toast?.seq]);

  const otherReadyAgent = useMemo(() => agents.find((b) => b.id !== agent && b.state === 'ready'), [agents, agent]);
  const lastTurn = thread?.turns.at(-1);

  // Newest commit the companion reported for this PR.
  const knownSha = useMemo(() => {
    for (const t of [...(thread?.turns ?? [])].reverse()) {
      const sha = t.headSha ?? t.steps.find((s) => s.step === 'preparing_worktree')?.detail;
      if (sha) return sha;
    }
    return pr?.headSha ?? pr?.latestSha;
  }, [thread, pr?.headSha, pr?.latestSha]);

  // The newest answer was read at an older commit than the page now shows.
  const lastDone = thread?.turns.findLast((t) => t.status === 'done' && t.headSha);
  const staleFrom =
    !running && lastDone?.headSha && pr?.latestSha && !pr.latestSha.startsWith(lastDone.headSha) && !lastDone.headSha.startsWith(pr.latestSha)
      ? lastDone
      : undefined;

  const companionOutdated = connection.state === 'connected' && isOlderVersion(connection.version, QUACK_VERSION);
  const revealRef = useRef(revealFile);
  revealRef.current = revealFile;
  const reveal = useCallback((target: FileTarget, url: string) => revealRef.current(target, url), []);
  const repoLink = useMemo<RepoLink | null>(
    () => (pr ? { owner: pr.owner, repo: pr.repo, sha: knownSha, reveal } : null),
    [pr?.owner, pr?.repo, knownSha, reveal],
  );

  // Stable for the panel's lifetime and always calling the latest handlers, so memoized turns don't re-render.
  const latest = useRef({ stop, retry, checkStatus, postComment });
  latest.current = { stop, retry, checkStatus, postComment };
  const turnActions = useMemo<TurnActions>(
    () => ({
      stop: () => latest.current.stop(),
      retry: (turn, withAgent) => latest.current.retry(turn, withAgent),
      recheck: () => latest.current.checkStatus(),
      post: (selection, text) => latest.current.postComment(selection, text),
    }),
    [],
  );

  const pickers = offline ? null : (
    <>
      <AgentPicker
        agents={agents}
        selected={agent}
        companionVersion={connection.state === 'connected' ? connection.version : undefined}
        checkedAt={checkedAt}
        offline={offline}
        onSelect={selectAgent}
        onRecheck={checkStatus}
        onOpenChange={setAgentMenuOpen}
      />
      <ModelPicker
        status={agentStatus}
        model={model}
        recent={prefs.recentModels?.[agent] ?? []}
        disabled={offline}
        onChange={selectModel}
      />
    </>
  );

  const gear = { on: settingsOpen, badge: hasUpdate(updates), onClick: () => setSettingsOpen((o) => !o) };

  if (onboarding && !offline) {
    return (
      <div className="quack panel">
        <PanelHeader pr={pr ?? undefined} pickers={null} status={{ tone: 'idle', text: '' }} running={false} setup />
        {page.notice && <Banner>{page.notice}</Banner>}
        <Onboarding
          folders={folders}
          pr={pr ? { owner: pr.owner, repo: pr.repo } : undefined}
          agents={agents}
          pending={pendingAgents}
          selectedAgent={agent}
          onSelectAgent={(id) => savePrefs({ ...prefs, agent: id })}
          onRecheck={checkStatus}
          onFinish={() => {
            const ready = agents.find((a) => a.id === agent && a.state === 'ready') ?? agents.find((a) => a.state === 'ready');
            if (ready && ready.id !== agent) savePrefs({ ...prefs, agent: ready.id });
            markOnboarded();
            setOnboarding(false);
          }}
        />
      </div>
    );
  }

  if (settingsOpen && !offline) {
    return (
      <div className="quack panel">
        <PanelHeader pr={pr ?? undefined} sha={knownSha} pickers={pickers} status={{ tone: 'idle', text: '' }} running={!!running} gear={gear} />
        <SettingsView
          folders={folders}
          agents={agents}
          agent={agent}
          model={model}
          companionVersion={connection.state === 'connected' ? connection.version : undefined}
          updates={updates}
          onSelectAgent={selectAgent}
          onSelectModel={selectModel}
          onClose={() => setSettingsOpen(false)}
        />
      </div>
    );
  }

  // Offline, the only settings that can change are the ones the browser keeps.
  if (settingsOpen && !pr) {
    return (
      <div className="quack panel">
        <PanelHeader pickers={pickers} status={{ tone: 'warn', text: 'Companion offline' }} running={false} gear={gear} />
        <main className="body settings" aria-label="Settings">
          <div className="settings-title">
            <h1 className="display">Settings</h1>
            <button type="button" className="ghost icon-only" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
              <Close size={14} />
            </button>
          </div>
          <HomeSettings />
          <p className="muted small">Connect the companion to change code folders and agents.</p>
        </main>
      </div>
    );
  }

  if (!pr) {
    const status: { tone: Tone; text: string } = offline
      ? { tone: 'warn', text: 'Companion offline' }
      : loading || !agentStatus
        ? { tone: 'idle', text: 'Checking…' }
        : agentStatus.state === 'ready'
          ? { tone: 'ok', text: 'Ready' }
          : { tone: 'warn', text: agentStateLabel(agentStatus) };
    const readiness: { kind: 'success' | 'error' | 'loading'; text: string } =
      loading || !agentStatus
        ? { kind: 'loading', text: 'Checking your agents…' }
        : agentStatus.state === 'ready'
          ? { kind: 'success', text: `${agentStatus.label} · ${modelLabel(agent, model)} is ready` }
          : { kind: 'error', text: agentProblemSentence(agentStatus) };
    return (
      <div className="quack panel">
        <PanelHeader pickers={pickers} status={status} running={false} gear={gear} />
        {page.notice && <Banner>{page.notice}</Banner>}
        <NoPullRequest
          listSwitch={listSwitch}
          listState={listState}
          offline={offline ? { error: connection.error, onRetry: checkStatus } : null}
          onOpen={(url) => openInTab(page, url)}
          recent={recent}
          readiness={offline ? null : readiness}
          folderProblem={workspace?.configured && workspaceNeedsSetup(workspace) ? folderProblem(workspace) : null}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      </div>
    );
  }

  const status: { tone: Tone; text: string } = offline
    ? { tone: 'warn', text: 'Companion offline' }
    : loading
      ? { tone: 'idle', text: 'Checking…' }
      : running
        ? { tone: 'busy', text: 'Working…' }
        : lastTurn?.status === 'error' && lastTurn.error?.code !== 'cancelled'
          ? { tone: 'err', text: 'Error' }
          : agentStatus && agentStatus.state !== 'ready'
            ? { tone: 'warn', text: agentStateLabel(agentStatus) }
            : { tone: 'ok', text: 'Ready' };

  const incompatible = connection.state === 'connected' && connection.protocol !== PROTOCOL_VERSION;
  const outdated = connection.state === 'connected' && !incompatible && !updateDismissed && updates.companionOutdated;
  const canAttach = page.lastSelection && !chips.some((c) => sameSelection(c, page.lastSelection!));
  const canAsk = !!question.trim() && (loading || agentStatus?.state === 'ready') && !running;
  const empty = !thread?.turns.length;
  // Nothing can be asked until the code is here. While it clones, a question can wait in the box.
  const setupOnly = !offline && !loading && empty && repoMissing && !cloning && !slowSearch;
  const hint = agentMenuOpen
    ? 'Switching keeps the thread. Different duck, same pond.'
    : cloning && queued
      ? 'Sends once the clone finishes'
      : queued
      ? `Sends once ${agentLabel(agent)} is ready`
      : loading
        ? 'Type now. It sends once the duck is up.'
        : running
          ? lastTurn && !lastTurn.text && !lastTurn.activity.length
            ? 'Esc cancels'
            : 'You can type while it paddles'
          : thread?.turns.length
            ? 'The duck remembers this thread'
            : 'Enter to send · Shift+Enter for a new line';

  return (
    <div className="quack panel">
      <PanelHeader pr={pr} sha={knownSha} pickers={pickers} status={status} running={!!running} gear={offline ? undefined : gear} />

      {page.notice && <Banner>{page.notice}</Banner>}
      {incompatible && connection.state === 'connected' && (
        <Banner>
          This extension speaks protocol {PROTOCOL_VERSION}, but the companion speaks{' '}
          {connection.protocol ? `protocol ${connection.protocol}` : 'an older protocol'}. Reinstall it:
          <CommandBlock command={INSTALL_COMMAND} />
        </Banner>
      )}
      {outdated && connection.state === 'connected' && (
        <UpdateBanner from={connection.version} to={QUACK_VERSION} onDismiss={() => setUpdateDismissed(true)} />
      )}
      {staleFrom && !offline && (
        <StaleBanner
          from={staleFrom.headSha!}
          to={pr.latestSha!}
          disabled={agentStatus?.state !== 'ready'}
          onReask={() => ask(staleFrom.question, staleFrom.selections, agent, staleFrom.task)}
        />
      )}

      <main className={`body ${empty ? 'roomy' : ''}`} aria-live="polite" aria-busy={loading}>
        {offline ? (
          <CompanionOffline error={connection.error} onRetry={checkStatus} />
        ) : (
          <>
            {empty && loading && <Readiness connection={connection} agent={agent} pending={pendingAgents} />}
            {empty && !loading && repoMissing && (
              <RepoMissing
                pr={pr}
                folders={folders}
                searching={slowSearch}
                clone={cloneHere && cloneHere.status !== 'done' ? cloneHere : null}
                canClone={cloneSupported}
                onClone={startClone}
                onCancelClone={cancelClone}
              />
            )}
            {empty && !loading && !repoMissing && justCloned && (
              <ClonedIntro
                name={`${pr.owner}/${pr.repo}`}
                path={justCloned}
                canAsk={agentStatus?.state === 'ready' && !running}
                onAsk={(q) => ask(q)}
              />
            )}
            {empty && !loading && !repoMissing && chips.length > 0 && <SelectionIntro chips={chips} sha={knownSha} />}
            {empty && !loading && !chips.length && !repoMissing && !justCloned && (
              <EmptyAsk
                failing={checks?.available ? checks.failing : []}
                canAsk={agentStatus?.state === 'ready' && !running}
                onCheck={() => ask(EXPLAIN_CI, [], agent, 'explain_ci')}
                onImportantFiles={() => ask(IMPORTANT_FILES, [], agent, 'important_files')}
                fileCount={pr.files}
              />
            )}
            {agentStatus && agentStatus.state !== 'ready' && !lastTurn?.error?.fixSteps && (
              <AgentSetup status={agentStatus} onRecheck={checkStatus} />
            )}
            {thread?.turns.map((turn) => (
              <TurnView
                key={turn.id}
                turn={turn}
                prNumber={pr.number}
                link={repoLink!}
                otherAgent={otherReadyAgent}
                checks={checks?.failing ?? []}
                actions={turnActions}
                latest={turn === lastTurn}
                mine={!!pr.mine}
              />
            ))}
            {thread?.turns.length && !running ? (
              <button type="button" className="ghost new-thread" onClick={() => resetThread(agent)}>
                Start a new thread
              </button>
            ) : null}
            <div ref={answerEndRef} />
          </>
        )}
      </main>

      {!setupOnly && (
        <footer className="composer">
          {toast && (
            <div className="toast" role="status">
              <DuckSuccess width={64} />
              <p>
                <strong>Copied.</strong>{' '}
                {toast.selection?.comment ? 'Paste it into GitHub’s reply box.' : 'Paste it into GitHub’s comment box, then Start a review.'}
              </p>
              <button type="button" className="link" onClick={() => openComment(toast.selection)}>
                Show
              </button>
              <button type="button" className="ghost icon-only" aria-label="Dismiss" onClick={() => setToast(null)}>
                <Close size={12} />
              </button>
            </div>
          )}
          {offline ? (
            <div className="composer-disabled">Connect the companion to ask</div>
          ) : (
            <>
              <div className="attachments" aria-label="Attached context">
                {!chips.length && !canAttach && <span className="muted small">No code attached · asks about the whole PR</span>}
                {chips.map((c, i) => {
                  const Chip = c.comment ? CommentChip : SelectionChip;
                  return <Chip key={i} selection={c} onRemove={() => setChips(chips.filter((_, j) => j !== i))} />;
                })}
                {canAttach && (
                  <button
                    type="button"
                    className="chip add"
                    title="Attach the lines you selected in the diff"
                    onClick={() => addChip(page.lastSelection!)}
                  >
                    <Plus size={12} />
                    <span className="chip-label">{selectionLabel(page.lastSelection!)}</span>
                  </button>
                )}
              </div>
              <div className="input-box">
                <textarea
                  ref={inputRef}
                  value={question}
                  rows={Math.min(6, Math.max(2, question.split('\n').length))}
                  placeholder={cloning ? 'Ask now, it sends when the clone is done' : thread?.turns.length ? 'Ask a follow-up…' : chips.length ? `Ask about this ${onlyKind(chips) ?? 'code'}…` : 'Ask about this PR…'}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  aria-label="Question"
                />
                <div className="input-foot">
                  <span className="muted small">{hint}</span>
                  {running ? (
                    <button type="button" className="secondary" onClick={stop}>
                      <StopSquare /> Stop <kbd>Esc</kbd>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={question.trim() && !queued ? 'primary' : 'secondary'}
                      onClick={submit}
                      disabled={!canAsk || queued}
                    >
                      Ask <ArrowUp size={14} />
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </footer>
      )}
    </div>
  );
}

function PanelHeader({
  pr,
  sha,
  pickers,
  status,
  running,
  gear,
  setup,
}: {
  pr?: NonNullable<PanelPage['pr']>;
  sha?: string;
  pickers: ReactNode;
  status: { tone: Tone; text: string };
  running: boolean;
  /** The Settings toggle. Absent while offline. */
  gear?: { on: boolean; badge?: boolean; onClick: () => void };
  /** First-time setup: no pickers, no gear. */
  setup?: boolean;
}) {
  return (
    <header className="header">
      <div className="title-row">
        <QuackstepsLogo onDark size={16} />
        <span className="wordmark display">Quacksteps</span>
        {pr && (
          <>
            <span className="divider" aria-hidden="true" />
            <span className="pr-number">#{pr.number}</span>
            <span className="pr-title" title={pr.title}>
              {pr.title ?? ''}
            </span>
            {sha && (
              <code className="sha" title="Head commit the agent reads">
                {shortSha(sha)}
              </code>
            )}
          </>
        )}
        {gear && !setup && (
          <button
            type="button"
            className={`ghost icon-only gear ${gear.on ? 'on' : ''}`}
            aria-label={gear.on ? 'Close settings' : 'Settings'}
            aria-pressed={gear.on}
            title={gear.badge ? 'Settings · update available' : 'Settings'}
            onClick={gear.onClick}
          >
            <Gear size={16} />
            {gear.badge && !gear.on && <span className="gear-badge" aria-hidden="true" />}
          </button>
        )}
        <button
          type="button"
          className={`ghost icon-only collapse ${gear && !setup ? 'after-gear' : ''}`}
          aria-label="Collapse panel"
          title={running ? 'Collapse panel (stops the current answer)' : `Collapse panel · reopen with ${SHORTCUT}`}
          onClick={() => window.close()}
        >
          <CollapsePanel size={16} />
        </button>
      </div>
      {!setup && (
        <div className="picker-row">
          {pickers}
          {status.text && (
            <span className={`status ${status.tone}`} title={status.text}>
              <StatusDot tone={status.tone === 'busy' ? 'ok' : status.tone} /> <span className="status-text">{status.text}</span>
            </span>
          )}
        </div>
      )}
    </header>
  );
}

function Banner({ children }: { children: ReactNode }) {
  return (
    <div className="banner" role="status">
      <Warning size={16} />
      <div>{children}</div>
    </div>
  );
}

function UpdateBanner({ from, to, onDismiss }: { from: string; to: string; onDismiss: () => void }) {
  return (
    <div className="banner update" role="status">
      <Warning size={16} />
      <div>
        Companion update available: v{from} → v{to}. Run this, then reopen the panel:
        <CommandBlock command={INSTALL_COMMAND} />
      </div>
      <button type="button" className="ghost icon-only" aria-label="Dismiss until the panel reopens" onClick={onDismiss}>
        <Close size={12} />
      </button>
    </div>
  );
}

function StaleBanner({ from, to, disabled, onReask }: { from: string; to: string; disabled: boolean; onReask: () => void }) {
  return (
    <div className="banner stale" role="status">
      <div className="stale-text">
        <strong>New commits since this answer. The pond moved.</strong>
        <code className="small">
          {shortSha(from)} → {shortSha(to)}
        </code>
      </div>
      <button type="button" className="primary" disabled={disabled} onClick={onReask}>
        Re-ask on latest
      </button>
    </div>
  );
}

function NoPullRequest({
  listSwitch,
  listState,
  offline,
  onOpen,
  recent,
  readiness,
  folderProblem,
  onOpenSettings,
}: {
  listSwitch: ReturnType<typeof usePrListSwitch>;
  listState: ReturnType<typeof usePrListState>;
  offline: { error: string; onRetry: () => void } | null;
  /** Opens a page in the panel's own tab. */
  onOpen: (url: string) => void;
  recent: RecentPr[];
  /** Null while the companion is offline: that is said separately. */
  readiness: { kind: 'success' | 'error' | 'loading'; text: string } | null;
  /** One sentence when a code folder needs attention. */
  folderProblem: string | null;
  onOpenSettings: () => void;
}) {
  const [fixing, setFixing] = useState(false);
  if (!listSwitch.loaded) return null;
  if (offline && fixing) {
    return (
      <main className="body">
        <CompanionOffline error={offline.error} onRetry={offline.onRetry} onBack={() => setFixing(false)} />
      </main>
    );
  }
  const inviting = !listSwitch.on && !listSwitch.chosen;
  // The invitation needs the room, so fewer fit beside it.
  const shown = inviting ? recent.slice(0, 2) : recent;
  const recentList = shown.length > 0 && (
    <section className="ov-recent" aria-labelledby="recent-h">
      <h2 id="recent-h" className="section-title">
        Recently quacked about
      </h2>
      <div className="list-card">
        {shown.map((r) => (
          <button key={prKey(r)} type="button" className="list-row" onClick={() => onOpen(`https://github.com/${r.owner}/${r.repo}/pull/${r.number}/files`)}>
            <span className="list-row-text">
              <span className="list-row-title">{r.title ?? `Pull request #${r.number}`}</span>
              <span className="muted small">
                {r.owner}/{r.repo} #{r.number} · {plural(r.questions, 'question')} · {timeAgo(r.at)}
              </span>
            </span>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
    </section>
  );
  // With the list on, its own screen already says how to connect.
  const saysOffline = listSwitch.on && listState.state?.problem === 'offline';
  return (
    <>
      <main className="body start">
        {listSwitch.on ? (
          <Overview listState={listState} onOpen={onOpen} onTurnOff={() => listSwitch.set(false)} recent={recentList} />
        ) : (
          <HomeIntro
            onFindPr={() => onOpen('https://github.com/pulls')}
            recent={recentList}
            invite={inviting ? { onTurnOn: () => listSwitch.set(true), onDismiss: () => listSwitch.set(false) } : null}
          />
        )}
      </main>
      {offline && !saysOffline ? (
        <footer className="start-foot flush">
          <button type="button" className="attention" onClick={() => setFixing(true)}>
            <Warning size={16} />
            <span>
              <b>The companion isn’t running</b>
              You need it to ask about code.
            </span>
            <b>Fix it</b>
            <ChevronRight size={14} />
          </button>
        </footer>
      ) : folderProblem ? (
        <footer className="start-foot">
          <button type="button" className="attention" onClick={onOpenSettings}>
            <Warning size={16} />
            <span>{folderProblem}</span>
            <ChevronRight size={14} />
          </button>
        </footer>
      ) : readiness?.kind === 'error' ? (
        <footer className="start-foot">
          <div className="start-status" role="status">
            <StatusIcon kind={readiness.kind} size={14} /> {readiness.text}
          </div>
        </footer>
      ) : null}
    </>
  );
}

/**
 * Opens a PR in the panel's own tab, so the panel follows it. From a tab that
 * isn't on GitHub it opens a new one instead, with its own panel, and leaves
 * the person's page alone.
 */
async function openInTab(page: PanelPage, url: string) {
  if (page.tabId !== null && page.onGitHub) return void browser.tabs.update(page.tabId, { url });
  const tab = await browser.tabs.create({ url });
  if (tab.id === undefined) return;
  browser.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tabId=${tab.id}`, enabled: true }).catch(() => {});
  // Works while the click still counts as the person's; otherwise the PR opens without a panel.
  browser.sidePanel.open({ tabId: tab.id }).catch(() => {});
}

function workspaceNeedsSetup(w: WorkspaceStatus): boolean {
  const blocked = w.roots.some((r) => r.state === 'blocked') || w.overrides.some((o) => o.state === 'blocked');
  const badOverride = w.overrides.some((o) => o.state !== 'ok');
  return !w.configured || !w.gitAvailable || blocked || badOverride || w.totalRepos === 0;
}

function folderProblem(w: WorkspaceStatus): string {
  if (!w.gitAvailable) return 'The companion can’t run git. Open Settings to fix it.';
  if (w.roots.some((r) => r.state === 'blocked') || w.overrides.some((o) => o.state === 'blocked')) {
    return 'A code folder is blocked by permissions. Open Settings to fix it.';
  }
  if (w.totalRepos === 0) return 'No repos found in your code folders. Open Settings to add one.';
  return 'A linked repo needs attention. Open Settings to fix it.';
}

function EmptyAsk({
  failing,
  canAsk,
  onCheck,
  onImportantFiles,
  fileCount,
}: {
  failing: CheckRun[];
  canAsk: boolean;
  onCheck: () => void;
  onImportantFiles: () => void;
  /** Files changed, when GitHub shows the count. One file needs no ranking. */
  fileCount?: number;
}) {
  const showFiles = fileCount === undefined || fileCount > 1;
  return (
    <div className="empty-ask">
      <div className="empty-ask-head">
        <h2 className="display">Explain it to the duck.</h2>
        <p className="muted">Ask anything about this PR in the box below, or start here.</p>
      </div>
      {failing.length > 0 && (
        <ul className="review-actions" aria-label="Failing checks">
          <li className="review-action failing">
            <StatusIcon kind="error" size={20} />
            <span className="review-copy">
              <strong>{failing.length === 1 ? '1 check failing' : `${failing.length} checks failing`}</strong>
              <span>Find out if it’s this PR or a flake</span>
            </span>
            <button type="button" className="primary" disabled={!canAsk} onClick={onCheck}>
              Check CI
            </button>
          </li>
        </ul>
      )}
      {showFiles && <WhatMatters fileCount={fileCount} canAsk={canAsk} secondary={failing.length > 0} onShow={onImportantFiles} />}
      <HowToAsk />
    </div>
  );
}

/**
 * "What matters in this PR": a preview of the answer's shape (a numbered
 * list, still blank) so the action reads as a result to get, not a hint.
 */
function WhatMatters({
  fileCount,
  canAsk,
  secondary,
  onShow,
}: {
  fileCount?: number;
  canAsk: boolean;
  /** Failing CI keeps the yellow button; this one steps back. */
  secondary: boolean;
  onShow: () => void;
}) {
  const bars: [number, number][] = [
    [46, 22],
    [34, 30],
    [40, 16],
  ];
  return (
    <section className="matters" aria-labelledby="matters-title">
      <div className="matters-head">
        <strong id="matters-title">What matters in this PR</strong>
        <span>
          {fileCount ? `${fileCount} files changed. ` : ''}See which need a careful read, and why.
        </span>
      </div>
      <ol className="matters-preview" aria-hidden="true">
        {bars.map(([a, b], i) => (
          <li key={i}>
            <span className={i === 0 ? 'matters-n first' : 'matters-n'}>{i + 1}</span>
            <span className="matters-bar" style={{ width: `${a}%` }} />
            <span className="matters-bar faint" style={{ width: `${b}%` }} />
          </li>
        ))}
      </ol>
      <div className="matters-foot">
        <span>Click any result to jump to it in the diff</span>
        <button type="button" className={secondary ? 'secondary' : 'primary'} disabled={!canAsk} onClick={onShow}>
          Show me
        </button>
      </div>
    </section>
  );
}

/**
 * A looping demo of asking about specific lines, drawn in the panel's own
 * tokens. Decorative: the numbered steps beside it carry the instructions.
 * With reduced motion it rests on the finished state.
 */
function HowToAsk() {
  const rows: { n: number; code: string; added?: boolean }[] = [
    { n: 38, code: 'export async function deleteInvoice(id, user) {' },
    { n: 39, code: '  if (!user.isOwner) throw new Forbidden()' },
    { n: 40, code: '  const invoice = await invoices.find(id)', added: true },
    { n: 41, code: '  return softDelete(invoice)', added: true },
    { n: 42, code: '}' },
  ];
  return (
    <section className="howto" aria-labelledby="howto-ask">
      <div className="howto-head">
        <h3 id="howto-ask">Ask about specific lines</h3>
        <span className="muted small">Works on any diff in this PR</span>
      </div>
      <div className="howto-demo" aria-hidden="true">
        <div className="demo-file">
          <span className="demo-file-name">src/billing/invoices.ts</span>
        </div>
        <div className="demo-diff">
          {rows.map((r) => (
            <div key={r.n} className={`demo-row${r.added ? ' added' : ''}${r.n === 40 ? ' sel-a' : r.n === 41 ? ' sel-b' : ''}`}>
              <span className="ln">{r.n}</span>
              <span className="sign">{r.added ? '+' : ' '}</span>
              <span className="code">{r.code}</span>
            </div>
          ))}
          <span className="demo-ask">
            <span className="demo-ask-badge">
              <QuackstepsLogo size={7} onDark />
            </span>
            Ask Quacksteps
          </span>
        </div>
        <div className="demo-composer">
          <span className="demo-chip">
            <span>
              <span className="chip-dir">billing/</span>
              <b>invoices.ts</b>
            </span>
            <span className="chip-lines">L40–41</span>
          </span>
          <span className="demo-placeholder">Ask about this code…</span>
        </div>
        <svg className="demo-cursor" width="14" height="18" viewBox="0 0 14 18">
          <path d="M1 1v13.5l3.6-3.3 2.4 5.6 2.3-1-2.4-5.5H12z" />
        </svg>
        <kbd className="demo-shift">⇧ Shift</kbd>
      </div>
      <ol className="howto-steps">
        <li className="step-1">
          <span className="step-n">1</span>
          <span>Click a line number in the diff.</span>
        </li>
        <li className="step-2">
          <span className="step-n">2</span>
          <span>Shift-click another line to grab the whole range.</span>
        </li>
        <li className="step-3">
          <span className="step-n">3</span>
          <span>
            Press <kbd>{SHORTCUT}</kbd> or <strong>Ask Quacksteps</strong>, then type your question.
          </span>
        </li>
      </ol>
    </section>
  );
}

function SelectionChip({ selection, onRemove }: { selection: CodeSelection; onRemove: () => void }) {
  const chip = selectionChip(selection);
  const title = selectionLabel(selection);
  return (
    <span className="chip" title={title}>
      <span className="chip-path">
        {chip.dir && <span className="chip-dir">{chip.dir}</span>}
        <b>{chip.name}</b>
      </span>
      {chip.lines && <span className="chip-lines">{chip.lines}</span>}
      <button type="button" className="ghost icon-only" aria-label={`Remove ${title}`} onClick={onRemove}>
        <Close size={12} />
      </button>
    </span>
  );
}

/** A comment, clamped to a few lines; the agent gets all of it and its replies. */
function CommentChip({ selection, onRemove }: { selection: CodeSelection; onRemove: () => void }) {
  const comment = selection.comment!;
  const chip = selectionChip(selection);
  const replies = comment.replies?.length ?? 0;
  return (
    <div className="chip comment" title={selection.path}>
      <div className="comment-head">
        <strong>{comment.author || 'Comment'}</strong>
        {selection.path ? (
          <span className="chip-path">
            {chip.dir && <span className="chip-dir">{chip.dir}</span>}
            <b>{chip.name}</b>
          </span>
        ) : (
          !selection.fileAnchor && <span className="muted">in Conversation</span>
        )}
        {chip.lines && <span className="chip-lines">{chip.lines}</span>}
        <button type="button" className="ghost icon-only" aria-label={`Remove ${selectionLabel(selection)}`} onClick={onRemove}>
          <Close size={12} />
        </button>
      </div>
      <p>{comment.body}</p>
      {replies > 0 && <span className="muted">+{replies === 1 ? '1 reply' : `${replies} replies`}</span>}
    </div>
  );
}

function SelectionIntro({ chips, sha }: { chips: CodeSelection[]; sha?: string }) {
  const kind = onlyKind(chips);
  const lines = chips.reduce((n, c) => n + lineCount(c), 0);
  const subject =
    kind === 'file' || kind === 'comment'
      ? chips.length === 1 ? `One ${kind}` : plural(chips.length, kind)
      : kind === 'code' && lines ? plural(lines, 'line') : 'Your selection';
  return (
    <section className="intro selection">
      <h2 className="display">{subject}, one duck.</h2>
      <p className="muted">
        Answers read the code at {sha ? <code>{shortSha(sha)}</code> : 'the PR’s latest commit'} plus what you attach. Nothing is posted unless
        you say so.
      </p>
    </section>
  );
}

const NO_ACTIVITY: string[] = [];

/** A thinking headline from `thinking.ts`, swapped every few seconds. Decoration only. */
function ThinkingHeadline({ phase, agent, activity, initial }: { phase: Phase; agent: string; activity: string[]; initial?: string }) {
  const options = useMemo(() => messagesFor(phase, { agent, activity }), [phase, agent, activity]);
  const [line, setLine] = useState(() => (initial && options.includes(initial) ? initial : nextMessage(options)));
  useEffect(() => {
    setLine((prev) => (options.includes(prev) ? prev : nextMessage(options, prev)));
    const id = setInterval(() => setLine((prev) => nextMessage(options, prev)), ROTATE_MS);
    return () => clearInterval(id);
  }, [options]);
  return (
    <span className="thinking-line display" aria-hidden="true" key={line}>
      {line}
    </span>
  );
}

function Readiness({ connection, agent, pending }: { connection: Connection; agent: AgentId; pending: AgentId[] }) {
  const connected = connection.state === 'connected';
  const othersDone = connected && !pending.some((id) => id !== agent);
  const steps: { state: 'done' | 'current' | 'waiting'; label: string; meta: string }[] = [
    connected
      ? { state: 'done', label: 'Companion connected', meta: `v${connection.version}` }
      : { state: 'current', label: 'Connecting to the companion', meta: '' },
    { state: connected ? 'current' : 'waiting', label: `Checking ${agentLabel(agent)}`, meta: 'Last used' },
    { state: othersDone ? 'done' : 'waiting', label: 'Other agents', meta: othersDone ? 'Done' : 'Waiting' },
  ];
  return (
    <section className="prep-card" role="status" aria-label="Getting Quacksteps ready">
      <div className="prep-head">
        <StatusIcon kind="loading" size={18} />
        <ThinkingHeadline phase="waking" agent={agentLabel(agent)} activity={NO_ACTIVITY} initial="Waking the duck. It is not a morning duck." />
      </div>
      <PrepSteps steps={steps} />
    </section>
  );
}

function PrepSteps({ steps }: { steps: { state: 'done' | 'current' | 'waiting'; label: ReactNode; meta: string }[] }) {
  return (
    <ol className="prep-steps">
      {steps.map((s, i) => (
        <li key={i} className={s.state}>
          <span className="prep-icon">
            {s.state === 'done' ? (
              <StatusIcon kind="success" size={14} />
            ) : s.state === 'current' ? (
              <StatusIcon kind="loading" size={14} />
            ) : (
              <Circle size={14} />
            )}
          </span>
          <span className="prep-label">{s.label}</span>
          <span className="muted small prep-state">{s.meta}</span>
        </li>
      ))}
    </ol>
  );
}

function agentProblemSentence(status: AgentStatus): string {
  if (agentNeedsUpdate(status)) return `${status.label} needs an update`;
  if (status.state === 'not_installed') return `${status.label} isn’t installed`;
  return `${status.label} isn’t logged in`;
}

function AgentSetup({ status, onRecheck }: { status: AgentStatus; onRecheck: () => void }) {
  return (
    <section className="setup-card">
      <div className="setup-head">
        <span className="setup-icon">
          <Terminal size={18} />
        </span>
        <div>
          <h3>
            {agentProblemSentence(status)}
          </h3>
          <p className="muted">Follow these steps, then re-check. Or pick another agent above.</p>
        </div>
      </div>
      <FixSteps steps={status.fixSteps} />
      <div className="row">
        <button type="button" className="primary" onClick={onRecheck}>
          <Retry size={14} /> Re-check
        </button>
      </div>
    </section>
  );
}

function CompanionOffline({
  error,
  onRetry,
  onBack,
}: {
  error: string;
  onRetry: () => void;
  onBack?: () => void;
}) {
  return (
    <section className="offline">
      <div>
        <h2 className="display">The duck can’t hear the companion.</h2>
        <p className="muted">Quacksteps needs its local companion to read a PR’s code. Once installed, your browser starts it on its own.</p>
      </div>
      <h3>1. Install it once</h3>
      <CommandBlock command={INSTALL_COMMAND} />
      <h3>2. Restart your browser</h3>
      <p className="muted">No terminal needs to stay open.</p>
      <div className="row">
        <button type="button" className="primary" onClick={onRetry}>
          Retry connection
        </button>
        {onBack && (
          <button type="button" className="ghost" onClick={onBack}>
            Back
          </button>
        )}
        <span className="muted small">Also retrying every 5 s</span>
      </div>
      <p className="muted small">
        Already installed? Run the command again to repair it. Details: {error}
      </p>
    </section>
  );
}

const PREP_STEPS: ProgressStep[] = ['finding_repo', 'fetching_pr', 'preparing_worktree', 'starting_agent'];

function prepOrder(turn: Turn): ProgressStep[] {
  if (turn.task !== 'explain_ci') return PREP_STEPS;
  return ['finding_repo', 'fetching_pr', 'preparing_worktree', 'fetching_ci', 'starting_agent'];
}

function PrepCard({ turn, prNumber, onCancel, now }: { turn: Turn; prNumber: number; onCancel: () => void; now: number }) {
  const order = prepOrder(turn);
  const current = turn.steps.at(-1)?.step ?? 'finding_repo';
  const currentIndex = Math.max(0, order.indexOf(current));
  const agent = agentLabel(turn.agent);
  const label = (step: ProgressStep, done: boolean, detail?: string) => {
    switch (step) {
      case 'finding_repo':
        return done ? 'Found the local clone' : 'Finding the local clone';
      case 'fetching_pr':
        return done ? `Fetched PR #${prNumber}` : `Fetching PR #${prNumber}`;
      case 'preparing_worktree':
        return detail ? (
          <>
            {done ? 'Worktree ready at' : 'Preparing worktree at'} <code>{shortSha(detail)}</code>
          </>
        ) : (
          'Preparing worktree'
        );
      case 'fetching_ci':
        return done ? 'Fetched CI logs' : 'Fetching CI logs';
      case 'starting_agent':
        return `Starting ${agent}`;
      default:
        return step;
    }
  };
  const steps = order.map((step, i) => {
    const entry = turn.steps.find((s) => s.step === step);
    const next = turn.steps.find((s) => s.step === order[i + 1]);
    const state = i < currentIndex ? 'done' : i === currentIndex ? 'current' : 'waiting';
    return {
      state,
      label: label(step, state === 'done', entry?.detail),
      meta: state === 'done' ? (entry && next ? duration(next.at - entry.at) : 'Done') : state === 'current' ? '' : 'Waiting',
    } as const;
  });
  const phase =
    current === 'fetching_ci' ? 'ci' : pickPhase({ preparing: true, activity: [], text: '', elapsedMs: now - turn.startedAt, task: turn.task });
  return (
    <section className="prep-card" aria-label="Preparing">
      <div className="prep-head">
        <StatusIcon kind="loading" size={18} />
        <ThinkingHeadline phase={phase} agent={agent} activity={NO_ACTIVITY} initial="Filling the pond…" />
        <span className="muted small prep-meta">{turn.first ? 'First question' : 'Follow-up'}</span>
      </div>
      <PrepSteps steps={steps} />
      <div className="progress" role="progressbar" aria-label="Preparing" aria-valuemin={0} aria-valuemax={order.length} aria-valuenow={currentIndex}>
        <span style={{ width: `${((currentIndex + 0.5) / order.length) * 100}%` }} />
      </div>
      <div className="row end">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

function DraftComment({
  selections,
  answer,
  onCancel,
  onConfirm,
}: {
  selections: CodeSelection[];
  answer: string;
  onCancel: () => void;
  onConfirm: (selection: CodeSelection | null, text: string) => void;
}) {
  const [target, setTarget] = useState(0);
  const [text, setText] = useState(() => ciCommentText(answer));
  const id = useRef(`draft-${Math.random().toString(36).slice(2)}`).current;
  // GitHub has no comment box for a whole file here, so an answer about one goes to the conversation.
  const options: { label: string; selection: CodeSelection | null }[] = [
    ...selections
      .filter((s) => !s.wholeFile)
      .map((s) => ({ label: s.comment ? `Reply to ${selectionLabel({ ...s, startLine: undefined })}` : selectionLabel(s).replace(' · ', ' · lines '), selection: s })),
    { label: 'Whole PR (conversation)', selection: null },
  ];
  return (
    <section className="draft" aria-labelledby={`${id}-h`}>
      <div className="draft-head">
        <h3 id={`${id}-h`} className="display">
          {options[target].selection?.comment ? 'Draft reply' : 'Draft review comment'}
        </h3>
        <span className="muted small">Not posted. Yet.</span>
      </div>
      <div className="draft-body">
        <label htmlFor={`${id}-on`}>Comment on</label>
        <select id={`${id}-on`} className="mono" value={target} onChange={(e) => setTarget(Number(e.target.value))}>
          {options.map((o, i) => (
            <option key={i} value={i}>
              {o.label}
            </option>
          ))}
        </select>
        <label htmlFor={`${id}-text`}>Comment</label>
        <textarea id={`${id}-text`} className="mono" rows={9} value={text} onChange={(e) => setText(e.target.value)} />
        <p className="muted small">Markdown works. Edit freely; the duck won’t mind.</p>
        <div className="row end">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!text.trim()} onClick={() => onConfirm(options[target].selection, text)}>
            Copy and open in GitHub
          </button>
        </div>
      </div>
    </section>
  );
}

/** The alert's headline: it may wink; the explanation under it stays plain. */
function errorTitle(code: ErrorCode | 'disconnected', agent: string, seconds: number): string {
  switch (code) {
    case 'repo_not_found':
      return 'No local clone found';
    case 'fetch_failed':
      return 'Couldn’t fetch the PR';
    case 'agent_not_installed':
      return `${agent} isn’t installed`;
    case 'agent_not_logged_in':
      return `${agent} isn’t logged in`;
    case 'timeout':
      return `No reply in ${seconds} s. The duck went under.`;
    case 'agent_failed':
      return `${agent} failed`;
    case 'disconnected':
      return 'Companion disconnected';
    case 'version_mismatch':
      return 'Companion needs updating';
    default:
      return 'Something went wrong';
  }
}

interface TurnActions {
  stop: () => void;
  retry: (turn: Turn, agent?: AgentId) => void;
  recheck: () => void;
  post: (selection: CodeSelection | null, text: string) => Promise<void>;
}

// Memoized so typing or picking lines in the diff doesn't re-render (and
// re-highlight) every answer; only the turn being streamed changes.
const TurnView = memo(function TurnView({
  turn,
  prNumber,
  link,
  otherAgent,
  checks,
  actions,
  latest,
  mine,
}: {
  turn: Turn;
  prNumber: number;
  link: RepoLink;
  otherAgent?: AgentStatus;
  checks: CheckRun[];
  actions: TurnActions;
  /** The newest turn gets the primary action. */
  latest: boolean;
  /** The reviewer opened this PR, so a suggested change's Copy prompt is the main action instead of Post as review comment. */
  mine: boolean;
}) {
  const onStop = actions.stop;
  const onRetry = () => actions.retry(turn);
  const onRecheck = actions.recheck;
  const onRetryOther = (id: AgentId) => actions.retry(turn, id);
  const [activityOpen, setActivityOpen] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [copied, setCopied] = useState(false);
  const isRunning = turn.status === 'running';
  const now = useNow(isRunning);
  const silent = isRunning && !turn.text && !turn.activity.length;
  const preparing = silent && turn.steps.at(-1)?.step !== 'thinking';
  const elapsedMs = (turn.finishedAt ?? now) - turn.startedAt;
  const elapsed = duration(elapsedMs);
  const label = agentLabel(turn.agent);
  const jobLogs = turn.task === 'explain_ci' ? (parseCiReport(turn.text).findings?.length ?? 0) : 0;
  const error = turn.error;
  const cancelled = error?.code === 'cancelled';
  const sha = turn.headSha ?? turn.steps.find((s) => s.step === 'preparing_worktree')?.detail;
  const change = turn.status === 'done' && turn.task !== 'important_files' ? parseSuggestedChange(turn.text).change : null;
  // The Suggested change card shows only on the reviewer's own PR, where they make the change
  // themselves; on someone else's PR, posting a review comment is the way to suggest it.
  const ownChange = mine ? change : null;
  const changeLeads = latest && !!ownChange;

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);

  const meta = isRunning ? (
    elapsed
  ) : turn.status === 'done' ? (
    <>
      {elapsed}
      {sha && (
        <>
          {' '}
          · at <code>{shortSha(sha)}</code>
        </>
      )}
    </>
  ) : cancelled ? (
    `Stopped after ${elapsed}`
  ) : (
    `Failed after ${elapsed}`
  );

  return (
    <article className="turn">
      <section className="question" aria-label="Your question">
        <div className="question-head">
          <span className="you">You</span>
          {turn.selections.map((s, i) => (
            <span key={i} className="pill mono">
              {selectionLabel(s)}
            </span>
          ))}
        </div>
        <p>{turn.question}</p>
      </section>

      {preparing && turn.first ? (
        <PrepCard turn={turn} prNumber={prNumber} onCancel={onStop} now={now} />
      ) : (
        <section className="answer" aria-label="Answer">
          <div className="answer-head">
            <span className="badge">
              {label} · {modelLabel(turn.agent, turn.model)}
              {jobLogs > 0 && ` · read ${jobLogs} job ${jobLogs === 1 ? 'log' : 'logs'}`}
            </span>
            <span className="muted meta">{meta}</span>
          </div>

          {turn.activity.length > 0 &&
            (isRunning ? (
              <LiveTrail activity={turn.activity} live={!turn.text} />
            ) : (
              <TrailRecap
                activity={turn.activity}
                open={activityOpen}
                onToggle={() => setActivityOpen((o) => !o)}
                stopped={!!(cancelled || error)}
                link={link}
              />
            ))}

          {turn.text && <AnswerBody text={turn.text} link={link} streaming={isRunning} checks={checks} task={turn.task} />}

          {isRunning && (
            <div className="thinking">
              <Footprints />
              <ThinkingHeadline
                phase={pickPhase({ preparing, activity: turn.activity, text: turn.text, elapsedMs, task: turn.task })}
                agent={label}
                activity={turn.activity}
              />
            </div>
          )}

          {turn.status === 'done' && turn.text && (drafting ? (
            <DraftComment
              selections={turn.selections}
              answer={turn.text}
              onCancel={() => setDrafting(false)}
              onConfirm={(selection, text) => {
                actions.post(selection, text).then(() => setDrafting(false), () => {});
              }}
            />
          ) : (
            <div className="row answer-actions">
              <button type="button" className={latest && !changeLeads ? 'primary' : 'secondary'} onClick={() => setDrafting(true)}>
                {turn.selections[0]?.comment ? 'Post as reply' : 'Post as review comment'}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => navigator.clipboard.writeText(ciCommentText(turn.text)).then(() => setCopied(true), () => {})}
              >
                {copied ? 'Copied' : 'Copy answer'}
              </button>
            </div>
          ))}

          {ownChange && <SuggestedChangeCard change={ownChange} link={link} primary={changeLeads} />}

          {error && cancelled && (
            <div className="row">
              <button type="button" className="secondary" onClick={onRetry}>
                <Retry size={14} /> Ask again
              </button>
            </div>
          )}

          {error && !cancelled && (
            <div className="error-card" role="alert">
              <div className="error-head">
                <DuckError width={52} />
                <div className="error-summary">
                  <strong className="error-title">{errorTitle(error.code, label, Math.round(elapsedMs / 1000))}</strong>
                  <p className="muted small">{error.message}</p>
                </div>
              </div>
              {error.fixSteps && error.fixSteps.length > 0 && <FixSteps steps={error.fixSteps} />}
              <div className="row">
                {(error.code === 'agent_not_installed' || error.code === 'agent_not_logged_in') && (
                  <button type="button" className="secondary" onClick={onRecheck}>
                    Re-check
                  </button>
                )}
                <button type="button" className="primary" onClick={onRetry}>
                  Retry
                </button>
                {otherAgent && error.code !== 'repo_not_found' && (
                  <button type="button" className="secondary" onClick={() => onRetryOther(otherAgent.id)}>
                    Try {otherAgent.label}
                  </button>
                )}
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    navigator.clipboard.writeText(`${error.code}: ${error.message}${sha ? ` (worktree ${sha})` : ''}`)
                  }
                >
                  Copy log
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </article>
  );
});
