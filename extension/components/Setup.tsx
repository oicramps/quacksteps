import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { AgentId, AgentStatus, FolderPickedResponse, FolderProbe, Housekeeping, RootCheck, WorkspaceSaveRequest, WorkspaceStatus } from '@quacksteps/shared';
import { REPO_URL, storeUrl } from '@quacksteps/shared';
import { StatusDot, agentNeedsUpdate, agentStateLabel, modelLabel } from './AgentPicker';
import { StatusIcon } from './brand';
import { CommandBlock, FixSteps } from './FixSteps';
import { type Updates, UpdatesSection } from './Updates';
import { FOOT } from './ActivityTrail';
import { ChevronRight, Close, Download, Folder, Retry } from './icons';
import { HomeSettings } from './Overview';

export type SavePatch = Omit<WorkspaceSaveRequest, 'type' | 'requestId' | 'pr'>;
export type PickHandler = (result: FolderPickedResponse) => void;

/** The folder dialog and saving, shared by onboarding, the repo card and Settings. */
export interface FolderActions {
  workspace: WorkspaceStatus | null;
  busy: boolean;
  feedback: { error?: string; notice?: string } | null;
  /** True while the native folder dialog is open. */
  picking: boolean;
  /** Absent when the companion can't open a folder dialog: typing a path is the fallback. */
  pick?: (onPicked?: PickHandler) => void;
  cancelPick: () => void;
  save: (patch: SavePatch) => void;
  test: () => void;
  openPrivacy?: () => void;
}

export type CloneState =
  | { key: string; status: 'running'; requestId: string; into: string; dest: string; phase: string; percent?: number }
  | { key: string; status: 'done'; path: string }
  | { key: string; status: 'failed'; into: string; error: string; command?: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const IS_MAC = /Mac/.test(navigator.platform);

export const SETTINGS_HINT = 'You can change this later in Settings, behind the gear at the top of the panel.';

export function PickingNotice({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="picking" role="status">
      <StatusIcon kind="loading" size={16} />
      <div className="picking-text">
        <strong>Waiting for the folder dialog…</strong>
        <span className="muted small">
          The {IS_MAC ? 'macOS ' : ''}folder picker is open. If you can’t see it, it may be behind your browser window.
        </span>
      </div>
      <button type="button" className="secondary" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function PathForm({ placeholder, busy, onSubmit, label = 'Use' }: { placeholder: string; busy: boolean; onSubmit: (path: string) => void; label?: string }) {
  const [value, setValue] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || busy) return;
    onSubmit(value.trim());
  };
  return (
    <form className="workspace-form" onSubmit={submit}>
      <input type="text" value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} aria-label="Folder path" />
      <button type="submit" className="secondary" disabled={busy || !value.trim()}>
        {label}
      </button>
    </form>
  );
}

function StepHead({ step, title, children }: { step: 1 | 2; title: string; children?: ReactNode }) {
  return (
    <header className="onboard-head">
      <span className="onboard-step">First-time setup · Step {step} of 2</span>
      <h1 className="display">{title}</h1>
      {children && <p className="muted">{children}</p>}
    </header>
  );
}

function PrivacySteps({ path, onOpen }: { path: string; onOpen?: () => void }) {
  return (
    <section className="setup-card blocked-card">
      <div className="setup-head">
        <span className="setup-icon">
          <StatusIcon kind="error" size={16} />
        </span>
        <div>
          <h3>Can’t read {path}</h3>
          <p className="muted">Permission blocked{IS_MAC ? ' by macOS' : ''}. Nothing is wrong with your clones.</p>
        </div>
      </div>
      {IS_MAC ? (
        <ol className="fix-steps">
          <li>
            <span>
              <strong>Open System Settings</strong> → Privacy &amp; Security → Files and Folders
            </span>
          </li>
          <li>
            <span>
              <strong>Turn on the folder for your browser</strong> (listed as Google Chrome, Microsoft Edge or Brave Browser)
            </span>
          </li>
          <li>
            <span>
              <strong>Restart your browser.</strong> Setup picks up where you left off.
            </span>
          </li>
        </ol>
      ) : (
        <p className="small">Make sure your user can read this folder, then try again.</p>
      )}
      {onOpen && (
        <button type="button" className="primary" onClick={onOpen}>
          Open System Settings
        </button>
      )}
    </section>
  );
}

/** The folders the companion found with repos in them, best guess first. */
function suggestionsOf(workspace: WorkspaceStatus | null): RootCheck[] {
  if (!workspace) return [];
  return workspace.roots
    .filter((r) => r.state === 'ok')
    .sort((a, b) => Number(Boolean(b.hasPr)) - Number(Boolean(a.hasPr)) || b.repoCount - a.repoCount);
}

type FolderView =
  | { kind: 'choose' }
  | { kind: 'verified' }
  | { kind: 'zero'; probe: FolderProbe }
  | { kind: 'blocked'; path: string };

/** Step 1: where the clones live. */
function FolderStep({
  folders,
  pr,
  view,
  setView,
  onSkip,
  onContinue,
}: {
  folders: FolderActions;
  pr?: { owner: string; repo: string };
  view: FolderView;
  setView: (view: FolderView) => void;
  onSkip: () => void;
  onContinue: () => void;
}) {
  const { workspace, busy, feedback } = folders;
  const suggestions = suggestionsOf(workspace);
  const [selected, setSelected] = useState<string | null>(null);
  const [awaitingSave, setAwaitingSave] = useState(false);
  const chosen = selected ?? suggestions[0]?.path ?? null;

  // A save finished: go to "Nice pond" unless it failed.
  useEffect(() => {
    if (!awaitingSave || busy) return;
    setAwaitingSave(false);
    if (!feedback?.error) setView({ kind: 'verified' });
  }, [awaitingSave, busy, feedback?.error]);

  const save = (path: string) => {
    setAwaitingSave(true);
    folders.save({ addPath: path });
  };

  const onPicked: PickHandler = (r) => {
    if (!r.path) return;
    if (r.readable === false || r.probe?.state === 'blocked') return setView({ kind: 'blocked', path: r.probe?.path ?? r.path });
    if (r.probe && r.probe.state === 'empty') return setView({ kind: 'zero', probe: r.probe });
    save(r.path);
  };
  const pick = folders.pick ? () => folders.pick!(onPicked) : undefined;

  if (view.kind === 'verified' && workspace) {
    const roots = workspace.roots.filter((r) => r.state === 'ok');
    const names = roots.flatMap((r) => r.repos ?? []);
    const linked = workspace.overrides.filter((o) => o.state === 'ok');
    const shown = [...new Set([...linked.map((o) => o.repo.split('/')[1]), ...names])].slice(0, 4);
    const more = workspace.totalRepos - shown.length;
    return (
      <>
        <StepHead step={1} title={`Nice pond. ${plural(workspace.totalRepos, 'repo')} found.`}>
          Quack will look for every PR’s repo {roots.length + linked.length > 1 ? 'in these folders' : 'in this folder'}.
        </StepHead>
        <div className="list-card">
          {roots.map((r) => (
            <div key={r.path} className="list-row static">
              <Folder size={16} />
              <span className="list-row-text">
                <span className="list-row-title mono">{r.path}</span>
              </span>
              <span className="workspace-badge ok">{plural(r.repoCount, 'repo')}</span>
            </div>
          ))}
          {linked.map((o) => (
            <div key={o.repo} className="list-row static">
              <Folder size={16} />
              <span className="list-row-text">
                <span className="list-row-title mono">{o.path}</span>
              </span>
              <span className="workspace-badge ok">Linked</span>
            </div>
          ))}
        </div>
        {shown.length > 0 && (
          <div className="pill-row repo-pills">
            {shown.map((n) => (
              <span key={n} className="pill static">
                {n}
                {pr && n.toLowerCase() === pr.repo.toLowerCase() && <span className="tag">This PR</span>}
              </span>
            ))}
            {more > 0 && <span className="muted small">+ {more} more</span>}
          </div>
        )}
        {folders.picking ? (
          <PickingNotice onCancel={folders.cancelPick} />
        ) : (
          <div className="stack">
            <button type="button" className="primary block" disabled={busy} onClick={onContinue}>
              Continue
            </button>
            {pick && (
              <button type="button" className="ghost block" disabled={busy} onClick={pick}>
                Add another folder
              </button>
            )}
          </div>
        )}
        {feedback?.error && <p className="workspace-msg err">{feedback.error}</p>}
        <p className="muted small">{SETTINGS_HINT}</p>
      </>
    );
  }

  if (view.kind === 'blocked') {
    return (
      <>
        <StepHead step={1} title={IS_MAC ? 'macOS is guarding that folder.' : 'Quack can’t read that folder.'}>
          Your browser starts the Quack companion, so it needs permission to read {view.path}. You only grant it once.
        </StepHead>
        <PrivacySteps path={view.path} onOpen={folders.openPrivacy} />
        {folders.picking ? (
          <PickingNotice onCancel={folders.cancelPick} />
        ) : (
          pick && (
            <button type="button" className="secondary block" onClick={pick}>
              Choose a different folder…
            </button>
          )
        )}
      </>
    );
  }

  const intro =
    suggestions.length > 0
      ? 'Pick the folder that holds your git clones. Quack looks inside it for every repo, so you only do this once.'
      : 'Quack didn’t find any git clones in the usual places, like ~/Projects, ~/code or ~/Developer. Point it at yours.';

  return (
    <>
      <StepHead step={1} title="Where do you keep your code?">
        {intro}
      </StepHead>

      {view.kind === 'zero' && (
        <section className="setup-card">
          <div className="setup-head">
            <span className="setup-icon">
              <Folder size={16} />
            </span>
            <div>
              <h3>No git repos in {view.probe.path}</h3>
              <p className="muted">Quack looked two levels inside and found none. Try the folder one level closer to your clones.</p>
            </div>
          </div>
        </section>
      )}

      {suggestions.length > 0 && (
        <section className="list-section" aria-labelledby="found-h">
          <h2 id="found-h" className="section-title">
            Found on this {IS_MAC ? 'Mac' : 'computer'}
          </h2>
          <div className="list-card" role="radiogroup" aria-label="Detected code folders">
            {suggestions.map((r) => (
              <label key={r.path} className={`list-row choice ${chosen === r.path ? 'selected' : ''}`}>
                <input type="radio" name="code-folder" checked={chosen === r.path} onChange={() => setSelected(r.path)} />
                <span className="list-row-text">
                  <span className="list-row-title mono">{r.path}</span>
                  {r.hasPr && pr && (
                    <span className="small ok-text">
                      Has {pr.owner}/{pr.repo}, the PR you have open
                    </span>
                  )}
                </span>
                <span className="workspace-badge ok">{plural(r.repoCount, 'repo')}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      {folders.picking ? (
        <PickingNotice onCancel={folders.cancelPick} />
      ) : (
        <div className="stack">
          {view.kind !== 'zero' && suggestions.length > 0 && chosen && (
            <button type="button" className="primary block" disabled={busy} onClick={() => save(chosen)}>
              {busy && awaitingSave ? 'Checking…' : `Use ${chosen}`}
            </button>
          )}
          {pick && (
            <button
              type="button"
              className={view.kind === 'zero' || !suggestions.length ? 'primary block' : 'ghost block'}
              disabled={busy}
              onClick={pick}
            >
              {suggestions.length || view.kind === 'zero' ? 'Choose another folder…' : 'Choose folder…'}
            </button>
          )}
          {view.kind === 'zero' && (
            <button
              type="button"
              className="ghost block"
              disabled={busy}
              onClick={() => {
                folders.save({ addPath: view.probe.path });
                onSkip();
              }}
            >
              Use {view.probe.path} anyway
            </button>
          )}
        </div>
      )}

      {(!pick || !suggestions.length) && !folders.picking && (
        <section className="list-section">
          <h2 className="section-title">{pick ? 'Or type a path' : 'Type the folder’s path'}</h2>
          <PathForm placeholder="~/code or /path/to/repos" busy={busy} onSubmit={save} />
        </section>
      )}
      {feedback?.error && <p className="workspace-msg err">{feedback.error}</p>}
      <p className="muted small">
        {suggestions.length ? SETTINGS_HINT : 'Nothing cloned yet? Clone a repo anywhere, then choose the folder that holds it.'}
      </p>
    </>
  );
}

/** Step 2: which agent answers. */
function AgentStep({
  agents,
  pending,
  selected,
  onSelect,
  onRecheck,
  onBack,
  onFinish,
}: {
  agents: AgentStatus[];
  pending: AgentId[];
  selected: AgentId;
  onSelect: (id: AgentId) => void;
  onRecheck: () => void;
  onBack: () => void;
  onFinish: () => void;
}) {
  const checking = pending.length > 0;
  const ready = agents.filter((a) => a.state === 'ready');
  const current = ready.find((a) => a.id === selected) ?? ready[0];
  const none = !checking && ready.length === 0;
  const rows: (AgentStatus | { id: AgentId; label: string; pending: true })[] = [
    ...agents,
    ...pending.filter((id) => !agents.some((a) => a.id === id)).map((id) => ({ id, label: id === 'cursor' ? 'Cursor' : 'Claude Code', pending: true as const })),
  ];

  return (
    <>
      <StepHead step={2} title={none ? `No agent on this ${IS_MAC ? 'Mac' : 'computer'} yet.` : 'Pick your agent'}>
        {none
          ? 'Set up one of these, then check again. Quack never installs anything for you.'
          : `Quack asks your own AI agent, running on this ${IS_MAC ? 'Mac' : 'computer'} in read-only mode. You need one of these installed and signed in.`}
      </StepHead>
      <div className="list-card agent-list" role="radiogroup" aria-label="Agents">
        {rows.map((a) => {
          if ('pending' in a) {
            return (
              <div key={a.id} className="list-row static">
                <StatusIcon kind="loading" size={14} />
                <span className="list-row-text">
                  <span className="list-row-title">{a.label}</span>
                </span>
                <span className="muted small">Checking…</span>
              </div>
            );
          }
          const isReady = a.state === 'ready';
          return (
            <div key={a.id} className="agent-choice">
              <label className={`list-row choice ${isReady && current?.id === a.id ? 'selected' : ''} ${isReady ? '' : 'disabled'}`}>
                <input type="radio" name="agent" disabled={!isReady} checked={isReady && current?.id === a.id} onChange={() => onSelect(a.id)} />
                <span className="list-row-text">
                  <span className="list-row-title">{a.label}</span>
                  <span className="muted small">
                    {isReady
                      ? [a.version && `v${a.version}`, a.models[0] && `${modelLabel(a.id, a.models[0])} by default`].filter(Boolean).join(' · ')
                      : agentNeedsUpdate(a)
                        ? 'Installed, but needs an update'
                        : a.state === 'not_logged_in'
                          ? 'Installed, but not signed in'
                          : 'Not installed'}
                  </span>
                </span>
                <span className={`status ${isReady ? 'ok' : 'warn'}`}>
                  <StatusDot tone={isReady ? 'ok' : 'warn'} /> {isReady ? 'Ready' : agentStateLabel(a)}
                </span>
              </label>
              {!isReady && a.fixSteps.length > 0 && (
                <div className="agent-fix">
                  <FixSteps steps={a.fixSteps} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {checking && <p className="muted small">Checking takes a few seconds.</p>}
      <div className="stack">
        <button type="button" className="primary block" disabled={!current} onClick={onFinish}>
          Start quacking
        </button>
        {!checking && ready.length < agents.length && (
          <button type="button" className="secondary block" onClick={onRecheck}>
            <Retry size={14} /> Check again
          </button>
        )}
        <button type="button" className="ghost block" onClick={onBack}>
          Back
        </button>
      </div>
      <p className="muted small">{none ? 'Finish one agent’s steps to continue.' : 'You can switch agents in any thread from the header.'}</p>
    </>
  );
}

export function Onboarding({
  folders,
  pr,
  agents,
  pending,
  selectedAgent,
  onSelectAgent,
  onRecheck,
  onFinish,
}: {
  folders: FolderActions;
  pr?: { owner: string; repo: string };
  agents: AgentStatus[];
  pending: AgentId[];
  selectedAgent: AgentId;
  onSelectAgent: (id: AgentId) => void;
  onRecheck: () => void;
  onFinish: () => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [view, setView] = useState<FolderView>({ kind: 'choose' });
  return (
    <main className="body onboard">
      {step === 1 ? (
        <FolderStep folders={folders} pr={pr} view={view} setView={setView} onSkip={() => setStep(2)} onContinue={() => setStep(2)} />
      ) : (
        <AgentStep
          agents={agents}
          pending={pending}
          selected={selectedAgent}
          onSelect={onSelectAgent}
          onRecheck={onRecheck}
          onBack={() => {
            setView(folders.workspace?.totalRepos ? { kind: 'verified' } : { kind: 'choose' });
            setStep(1);
          }}
          onFinish={onFinish}
        />
      )}
    </main>
  );
}

/** On a PR whose repo isn't on disk: search, then clone or locate. */
/** Three of the logo's feet, large: landed ones are solid, the rest are dotted outlines. */
function Feet({ landed, stepping }: { landed: number; stepping?: boolean }) {
  return (
    <svg className={`clone-feet${stepping ? ' stepping' : ''}`} viewBox="0 35 420 180" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {[
        [108, 150, -14],
        [210, 104, 10],
        [312, 142, -14],
      ].map(([x, y, turn], i) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${turn}) scale(5.2) translate(-18 -12)`}>
          {i < landed ? (
            <g className="foot">
              <path d={FOOT} fill="#ff980f" />
              <path d="M18 17.2L12.2 8.2M18 17.2V4.8M18 17.2L23.8 8.2" stroke="#ffcc33" strokeWidth="1.2" />
            </g>
          ) : (
            <path className="foot-missing" d={FOOT} strokeWidth="0.56" strokeDasharray="0.02 1.06" />
          )}
        </g>
      ))}
    </svg>
  );
}

export function RepoMissing({
  pr,
  folders,
  searching,
  clone,
  canClone,
  onClone,
  onCancelClone,
}: {
  pr: { owner: string; repo: string };
  folders: FolderActions;
  searching: boolean;
  clone: CloneState | null;
  canClone: boolean;
  onClone: (into: string) => void;
  onCancelClone: () => void;
}) {
  const name = `${pr.owner}/${pr.repo}`;
  const workspace = folders.workspace;
  const targets = (workspace?.roots ?? []).filter((r) => r.state === 'ok' || r.state === 'empty').map((r) => r.path);
  const [into, setInto] = useState<string | null>(null);
  const target = into && targets.includes(into) ? into : targets[0];
  const pick = folders.pick;

  if (clone?.status === 'running') {
    // Git counts from 0 to 100 for every phase; only the download is worth a number.
    const progress =
      clone.phase === 'Receiving objects' && clone.percent !== undefined ? `${clone.percent}%` : /^(Resolving|Updating)/.test(clone.phase) ? 'Unpacking…' : 'Starting…';
    return (
      <section className="clone-screen" aria-label={`Cloning ${name}`}>
        <Feet landed={3} stepping />
        <h2 className="display">Making tracks…</h2>
        <p>
          Copying <code>{name}</code> into <code>{clone.into}</code>.
        </p>
        <p className="clone-progress">{progress}</p>
        <button type="button" className="secondary" onClick={onCancelClone}>
          Cancel
        </button>
      </section>
    );
  }

  if (searching && clone?.status !== 'failed') {
    const where = targets.slice(0, 2).join(' and ');
    return (
      <section className="repo-card" role="status">
        <div className="repo-card-head">
          <StatusIcon kind="loading" size={16} />
          <h3>Looking for {name}…</h3>
        </div>
        {where && <p className="muted small">Searching {where}, four folders deep.</p>}
      </section>
    );
  }

  const failed = clone?.status === 'failed' ? clone : null;
  const choose = (kind: 'primary' | 'secondary') =>
    pick && (
      <button type="button" className={`${kind} tall`} disabled={folders.busy} onClick={() => pick()}>
        <Folder size={16} /> Choose its folder
      </button>
    );
  const feedback = folders.feedback?.error && <p className="workspace-msg err">{folders.feedback.error}</p>;

  if (failed) {
    return (
      <section className="clone-screen" role="alert">
        <Feet landed={1} />
        <h2 className="display">Couldn’t clone {name}</h2>
        <p>{failed.error}</p>
        {folders.picking ? (
          <PickingNotice onCancel={folders.cancelPick} />
        ) : (
          <div className="clone-pair">
            <button type="button" className="primary tall" onClick={() => onClone(failed.into)}>
              <Retry size={16} /> Try again
            </button>
            {choose('secondary')}
          </div>
        )}
        {failed.command && (
          <div className="clone-manual">
            <p>Or clone it yourself, and it shows up here on its own.</p>
            <CommandBlock command={failed.command} />
          </div>
        )}
        {feedback}
      </section>
    );
  }

  const offer = canClone && target;
  return (
    <section className="clone-screen" aria-label={`No local copy of ${name}`}>
      <Feet landed={0} />
      <h2 className="display">Haven’t set foot in here yet.</h2>
      <p>
        {workspace?.prMatch?.detail ?? (
          <>
            Your agent reads code from your computer, and <code>{name}</code> isn’t there yet.
          </>
        )}
      </p>
      {folders.picking ? (
        <PickingNotice onCancel={folders.cancelPick} />
      ) : (
        <>
          {offer && (
            <div className="clone-actions">
              <button type="button" className="primary tall" disabled={folders.busy} onClick={() => onClone(target)}>
                <Download size={16} /> Clone {name}
              </button>
              <p className="clone-into">
                Saves a copy in{' '}
                {targets.length > 1 ? (
                  <select value={target} onChange={(e) => setInto(e.target.value)} aria-label="Code folder to clone into">
                    {targets.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                ) : (
                  <code>{target}</code>
                )}
              </p>
              <p className="clone-or">Already have it?</p>
            </div>
          )}
          {pick ? (
            <div className="clone-actions">{choose(offer ? 'secondary' : 'primary')}</div>
          ) : (
            <PathForm placeholder={`~/code/${pr.repo}`} busy={folders.busy} onSubmit={(p) => folders.save({ addPath: p })} label="Link" />
          )}
        </>
      )}
      {feedback}
    </section>
  );
}

const START_WITH = ['Summarize what this PR changes and why', 'Does this duplicate anything we already have?', 'What could break?'];

export function ClonedIntro({ name, path, canAsk, onAsk }: { name: string; path: string; canAsk: boolean; onAsk: (q: string) => void }) {
  return (
    <section className="intro cloned">
      <div className="repo-card-head">
        <StatusIcon kind="success" size={16} />
        <h2 className="display">{name} is ready</h2>
      </div>
      <p className="muted">
        Cloned into <code>{path}</code>. Quack reads PRs from it without touching your branches.
      </p>
      <h3 className="section-title">Start with</h3>
      <div className="pill-row">
        {START_WITH.map((q) => (
          <button key={q} type="button" className="pill suggestion" disabled={!canAsk} onClick={() => onAsk(q)}>
            {q}
          </button>
        ))}
      </div>
    </section>
  );
}

function rootBadge(r: RootCheck): { text: string; tone: 'ok' | 'blocked' | 'muted' } {
  switch (r.state) {
    case 'ok':
      return { text: plural(r.repoCount, 'repo'), tone: 'ok' };
    case 'blocked':
      return { text: 'Permission blocked', tone: 'blocked' };
    case 'missing':
      return { text: 'Not found', tone: 'blocked' };
    case 'empty':
      return { text: '0 repos', tone: 'muted' };
  }
}

function HousekeepingField({ label, unit, value, max, onSave }: { label: string; unit: string; value: number; max: number; onSave: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (Number.isInteger(n) && n >= 1 && n <= max && n !== value) onSave(n);
    else setText(String(value));
  };
  return (
    <label className="settings-field">
      <span>{label}</span>
      <span className="settings-number">
        <input
          type="number"
          min={1}
          max={max}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
        <span className="muted">{unit}</span>
      </span>
    </label>
  );
}

export function SettingsView({
  folders,
  agents,
  agent,
  model,
  companionVersion,
  updates,
  onSelectAgent,
  onSelectModel,
  onClose,
}: {
  folders: FolderActions;
  agents: AgentStatus[];
  agent: AgentId;
  model: string;
  companionVersion?: string;
  updates: Updates;
  onSelectAgent: (id: AgentId) => void;
  onSelectModel: (model: string) => void;
  onClose: () => void;
}) {
  const { workspace, busy, feedback } = folders;
  const status = agents.find((a) => a.id === agent);
  const roots = workspace?.roots ?? [];
  const overrides = workspace?.overrides ?? [];
  const removeRoot = (path: string) => folders.save({ scanRoots: roots.filter((r) => r.path !== path).map((r) => r.path) });
  const overrideProblem = overrides.some((o) => o.state !== 'ok');

  return (
    <main className="body settings" aria-label="Settings">
      <div className="settings-title">
        <h1 className="display">Settings</h1>
        <button type="button" className="ghost icon-only" aria-label="Close settings" onClick={onClose}>
          <Close size={14} />
        </button>
      </div>

      <HomeSettings />

      <section className="settings-section" aria-labelledby="set-folders">
        <h2 id="set-folders">Code folders</h2>
        <p className="muted small">Quack finds any repo inside these folders.</p>
        {roots.length > 0 && (
          <ul className="workspace-list">
            {roots.map((r) => {
              const badge = rootBadge(r);
              return (
                <li key={r.path} className="workspace-row">
                  <div className="workspace-row-main">
                    <code className="workspace-path" title={r.path}>
                      {r.path}
                    </code>
                    {r.state === 'blocked' && (
                      <span className="small warn-text">
                        Allow your browser in System Settings → Privacy &amp; Security → Files and Folders, then restart it.{' '}
                        {folders.openPrivacy && (
                          <button type="button" className="link" onClick={folders.openPrivacy}>
                            Open System Settings
                          </button>
                        )}
                      </span>
                    )}
                    {r.state === 'missing' && <span className="small muted">This folder no longer exists.</span>}
                  </div>
                  <span className={`workspace-badge ${badge.tone}`}>{badge.text}</span>
                  <button type="button" className="ghost icon-only" aria-label={`Remove ${r.path}`} disabled={busy} onClick={() => removeRoot(r.path)}>
                    <Close size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {workspace && !workspace.gitAvailable && <p className="workspace-msg err">The companion couldn’t run git. Install git, then press Test.</p>}
        {folders.picking ? (
          <PickingNotice onCancel={folders.cancelPick} />
        ) : (
          <div className="row">
            {folders.pick && (
              <button type="button" className="secondary" disabled={busy} onClick={() => folders.pick!()}>
                <Folder size={14} /> Choose folder…
              </button>
            )}
            <button type="button" className="ghost" disabled={busy} onClick={folders.test}>
              <Retry size={14} /> {busy ? 'Testing…' : 'Test'}
            </button>
          </div>
        )}
        {!folders.pick && <PathForm placeholder="~/code or /path/to/repos" busy={busy} onSubmit={(p) => folders.save({ addPath: p })} label="Add" />}
        {feedback?.error && <p className="workspace-msg err">{feedback.error}</p>}
        {feedback?.notice && <p className="workspace-msg ok">{feedback.notice}</p>}
      </section>

      <section className="settings-section" aria-labelledby="set-agent">
        <h2 id="set-agent">Agent</h2>
        <p className="muted small">Used for new threads. You can still switch inside a thread.</p>
        <label className="settings-field">
          <span>Default agent</span>
          <select value={agent} onChange={(e) => onSelectAgent(e.target.value as AgentId)}>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        {status && status.models.length > 0 && (
          <label className="settings-field">
            <span>Model</span>
            <select value={model} onChange={(e) => onSelectModel(e.target.value)}>
              {[...new Set([model, ...status.models])].map((m) => (
                <option key={m || 'default'} value={m}>
                  {modelLabel(agent, m)}
                </option>
              ))}
            </select>
          </label>
        )}
        <ul className="settings-agents">
          {agents.map((a) => (
            <li key={a.id}>
              <StatusDot tone={a.state === 'ready' ? 'ok' : 'warn'} /> {a.label} {a.state === 'ready' ? 'ready' : `· ${agentStateLabel(a).toLowerCase()}`}
            </li>
          ))}
        </ul>
      </section>

      {overrides.length > 0 && (
        <details className="settings-section" open={overrideProblem}>
          <summary>
            <h2>Advanced · {plural(overrides.length, 'linked repo')}</h2>
            <ChevronRight size={14} />
          </summary>
          <p className="muted small">Clones that live outside your code folders. Quack adds these when you choose a single repo folder.</p>
          <ul className="workspace-list">
            {overrides.map((o) => (
              <li key={o.repo} className="workspace-row">
                <div className="workspace-row-main">
                  <span className="workspace-path">
                    <strong>{o.repo}</strong> → <code>{o.path}</code>
                  </span>
                  {o.state === 'mismatch' && (
                    <span className="small warn-text">
                      Its origin is {o.detail?.replace(/^Origin is /, '')}, not {o.repo}.
                    </span>
                  )}
                  {o.state === 'missing' && <span className="small muted">This folder no longer exists.</span>}
                  {o.state === 'not_git' && <span className="small muted">This folder isn’t a git clone.</span>}
                  {o.state === 'blocked' && <span className="small warn-text">Your browser isn’t allowed to read it.</span>}
                </div>
                <span className={`workspace-badge ${o.state === 'ok' ? 'ok' : 'blocked'}`}>
                  {o.state === 'ok' ? 'Linked' : o.state === 'mismatch' ? 'Wrong repo' : o.state === 'missing' ? 'Not found' : 'Problem'}
                </span>
                <button type="button" className="ghost icon-only" aria-label={`Unlink ${o.repo}`} disabled={busy} onClick={() => folders.save({ repoPaths: { [o.repo]: null } })}>
                  <Close size={12} />
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {workspace?.housekeeping && (
        <section className="settings-section" aria-labelledby="set-house">
          <h2 id="set-house">Housekeeping</h2>
          <p className="muted small">
            Review copies live in <code>{workspace.worktreeRoot ?? '~/.quack/worktrees'}</code>. Your own clones are never touched.
          </p>
          <HousekeepingField
            label="Delete review copies after"
            unit="days"
            max={365}
            value={workspace.housekeeping.retentionDays}
            onSave={(n) => folders.save({ housekeeping: { retentionDays: n } satisfies Partial<Housekeeping> })}
          />
          <HousekeepingField
            label="Keep at most"
            unit="copies"
            max={500}
            value={workspace.housekeeping.maxWorktrees}
            onSave={(n) => folders.save({ housekeeping: { maxWorktrees: n } })}
          />
        </section>
      )}

      {companionVersion && <UpdatesSection updates={updates} companionVersion={companionVersion} />}
      <p className="muted small settings-foot">
        Finding Quacksteps useful?{' '}
        <a href={storeUrl('extension', 'settings', '/reviews')} target="_blank" rel="noreferrer">
          Rate it on the Chrome Web Store
        </a>{' '}
        ·{' '}
        <a href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer">
          Report a problem
        </a>
      </p>
    </main>
  );
}
