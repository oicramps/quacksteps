import { createRoot } from 'react-dom/client';
import type { AgentEvent, AgentStatus, CodeSelection, CompanionMessage, ExtensionMessage, ProgressStep, WorkspaceStatus } from '@quacksteps/shared';
import { PROTOCOL_VERSION, QUACK_VERSION } from '@quacksteps/shared';
import '../components/panel.css';
import { Panel } from '../components/Panel';
import type { CompanionClient } from '../lib/client';
import type { PanelPage } from '../lib/page';
import type { OverviewData, OverviewPr, OwnOverviewPr } from '@quacksteps/shared';
import { PR_LIST_STATE_KEY, type PrListState, HIDDEN_ORGS_KEY, KNOWN_ORGS_KEY, PR_LIST_ON_KEY } from '../lib/prList';
import { fakeRuntime, seedStorage } from './mockBrowser';

const params = new URLSearchParams(location.search);
const scenario = params.get('scenario') ?? 'done';
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
// `?frame` pins the panel to the side panel's usual size, for screenshots in a wide window.
if (params.has('frame')) {
  const style = document.createElement('style');
  style.textContent = '#root { width: 420px; height: 860px; border-right: 1px solid #ccc } .panel { height: 860px }';
  document.head.append(style);
}

const SHA = '44b360d9c1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6';
const NEWER_SHA = '7be03f1a2b3c4d5e6f708192a3b4c5d6e7f80912';
/** Scenarios that start from a finished answer, then act on it. */
const AFTER_DONE = ['stale', 'draft', 'posted', 'switch', 'ask-comment-draft'];
const bothReady = ['error-timeout', 'switch'].includes(scenario);

const agents: AgentStatus[] = [
  scenario === 'update'
    ? {
        id: 'cursor',
        label: 'Cursor',
        state: 'not_installed',
        version: '2025.01.01',
        models: [],
        fixSteps: [
          { text: 'Update the Cursor CLI. This version cannot sandbox a pull request, so Quacksteps will not start it.', command: 'cursor-agent update' },
          { text: 'Then press Re-check.' },
        ],
      }
    : { id: 'cursor', label: 'Cursor', state: 'ready', version: '2025.08.15', models: ['', 'auto', 'gpt-5', 'sonnet-4', 'sonnet-4-thinking'], fixSteps: [] },
  {
    id: 'claude-code',
    label: 'Claude Code',
    state: bothReady ? 'ready' : 'not_installed',
    models: ['sonnet', 'opus', 'haiku'],
    fixSteps: [
      { text: 'Install Claude Code', command: 'curl -fsSL https://claude.ai/install.sh | bash' },
      { text: 'Log in: run Claude Code once and complete the browser sign-in, then quit it', command: 'claude' },
      { text: 'Then press Recheck.' },
    ],
  },
];

const ANSWER = `**Yes — this mostly duplicates an existing setting.**

The Expo config already enables minification through \`app.config.ts:41\`, and \`mobile/plugins/withReleaseOptimizations.js:15\` sets the same Gradle properties again.

Differences from the new plugin:

- It only runs during \`expo prebuild\`, so it survives \`--clean\`.
- It also turns on \`org.gradle.caching\`, which the config doesn't.

| Property | Effect |
|---|---|
| \`android.enableMinifyInReleaseBuilds=true\` | Turns on \`minifyEnabled\` for release builds, so R8 shrinks the bytecode. |
| \`org.gradle.caching=true\` | Gradle's build cache. Doesn't change the APK. |

### Suggestion

Keep the plugin and drop the duplicate keys from the config:

\`\`\`js mobile/plugins/gradleProperties.js
// Shared by every plugin that edits gradle.properties
function setGradleProperty(props, key, value) {
  const existing = props.find((item) => item.type === 'property' && item.key === key);
  if (existing) {
    existing.value = value;
  } else {
    props.push({ type: 'property', key, value: String(42) });
  }
}

module.exports = { setGradleProperty };
\`\`\`
`;

const CHANGE_ANSWER = `**Partly.** \`withReleaseOptimizations.js:15\` writes the Gradle flags again, so the two can disagree.

- Drop the duplicate keys from \`app.config.ts:41\`.
- Keep the plugin as the only writer.

\`\`\`quack-change
${JSON.stringify({
  files: [
    { path: 'mobile/app.config.ts', startLine: 38, endLine: 44 },
    { path: 'mobile/plugins/withReleaseOptimizations.js', startLine: 15 },
  ],
  prompt:
    'In @mobile/app.config.ts around lines 38 - 44, remove the android.enableMinifyInReleaseBuilds and org.gradle.caching keys: @mobile/plugins/withReleaseOptimizations.js already writes them during prebuild, so the two can disagree. Keep the plugin as the only writer and leave its values unchanged.',
})}
\`\`\`
`;

type Script = { at: number; msg: (requestId: string) => CompanionMessage | 'disconnect' }[];

const progress = (step: ProgressStep, at: number, detail?: string) => ({
  at,
  msg: (requestId: string): CompanionMessage => ({ type: 'progress', requestId, step, detail }),
});
const event = (ev: AgentEvent, at: number) => ({ at, msg: (requestId: string): CompanionMessage => ({ type: 'event', requestId, event: ev }) });
const PREP = [progress('finding_repo', 10), progress('fetching_pr', 60), progress('preparing_worktree', 900, SHA), progress('starting_agent', 1000, 'Cursor')];
const CI_PREP = [progress('finding_repo', 10), progress('fetching_pr', 60), progress('preparing_worktree', 900, SHA), progress('fetching_ci', 950), progress('starting_agent', 1000, 'Cursor')];
const FAILING_CHECKS = [
  { name: 'test / unit (node 20)', workflow: 'CI', link: 'https://github.com/ProjetoParcas/mynah/actions/runs/100/job/200', runId: '100', jobId: '200' },
  { name: 'e2e / billing', workflow: 'CI', link: 'https://github.com/ProjetoParcas/mynah/actions/runs/100/job/201', runId: '100', jobId: '201' },
];
const CI_FINDINGS = [
  {
    check: 'test / unit (node 20)',
    verdict: 'caused_by_pr',
    summary:
      '`DELETE /invoices/:id` expected **204**, got **403**. The new `billing:delete` permission at `src/auth/permissions.ts:42` isn’t in the admin fixture at `test/fixtures/roles.ts:18`.',
    refs: [
      { path: 'src/auth/permissions.ts', line: 42 },
      { path: 'test/fixtures/roles.ts', line: 18 },
    ],
    fix: {
      path: 'test/fixtures/roles.ts',
      patch: "// test/fixtures/roles.ts\nadmin: [\n  'billing:read',\n  'billing:write',\n+ 'billing:delete',\n],",
    },
  },
  {
    check: 'e2e / billing',
    verdict: 'flaky',
    summary: 'Timed out waiting for the PDF preview. Same step failed in 3 of the last 20 runs on `main`; nothing in this diff touches it.',
    refs: [],
  },
];
const CI_ANSWER = `**One real failure, one flake.** The unit test broke because of this PR; the e2e job has been wobbly on main all week.

\`\`\`quack-ci
${JSON.stringify(CI_FINDINGS, null, 2)}
\`\`\`
`;
const FILES_ANSWER = `1. \`mobile/plugins/withReleaseOptimizations.js:15\` — New config plugin that writes the release Gradle flags; everything else depends on it.
2. \`mobile/app.config.ts:41\` — Registers the plugin and keeps minification on, so the two can now disagree.
3. \`mobile/android/gradle.properties\` — Generated output. Skim it to check the flags actually land.
`;
const FILES_TOOLS = [
  event({ type: 'tool', summary: 'Read mobile/plugins/withReleaseOptimizations.js' }, 1300),
  event({ type: 'tool', summary: 'Read mobile/app.config.ts' }, 1400),
];
const TOOLS = [
  event({ type: 'tool', summary: 'Searched repo for enableMinifyInReleaseBuilds' }, 1200),
  event({ type: 'tool', summary: 'Read mobile/app.config.ts' }, 1300),
  event({ type: 'tool', summary: 'Searched repo for withGradleProperties' }, 1400),
  event({ type: 'tool', summary: 'Read mobile/plugins/withReleaseOptimizations.js' }, 1500),
];
const SNAP = 'integration-tests/__image_snapshots__/photos-page-integration-spec-ts-photo-grid';
const WORK_TOOLS = [
  'Searched repo for integration-tests/**/*',
  'Read integration-tests/photos-page.integration.spec.ts',
  'Ran git log --oneline 112101a968fd..91787a4937b8',
  'Searched repo for node_modules/@acme/book-pages/**/*',
  'Read integration-tests/test-utils.ts',
  'Read integration-tests/setup.js',
  'Read integration-tests/setup.ci.js',
  `Read ${SNAP}-1-snap.png`,
  `Read ${SNAP}-2-snap.png`,
  `Read ${SNAP}-3-snap.png`,
].map((summary, i) => event({ type: 'tool', summary }, 1200 + i * 60));
const chunks = (text: string, from: number) =>
  text.match(/[\s\S]{1,40}/g)!.map((delta, i) => event({ type: 'text', delta }, from + i * 5));

const scripts: Record<string, Script> = {
  preparing: PREP.slice(0, 3),
  thinking: [...PREP, progress('thinking', 1100)],
  streaming: [...PREP, ...TOOLS, ...chunks(ANSWER.slice(0, 260), 1600)],
  done: [...PREP, ...TOOLS, ...chunks(ANSWER, 1600), event({ type: 'done', sessionId: 's1', headSha: SHA, model: 'auto' }, 2400)],
  suggestion: [...PREP, ...TOOLS, ...chunks(CHANGE_ANSWER, 1600), event({ type: 'done', sessionId: 's1', headSha: SHA, model: 'auto' }, 2400)],
  error: [
    ...PREP,
    ...TOOLS.slice(0, 2),
    event({ type: 'error', code: 'timeout', message: 'No response for 5 min while reading the repo. The worktree is fine; retrying usually works.' }, 1700),
  ],
  'repo-not-found': [
    progress('finding_repo', 10),
    event(
      {
        type: 'error',
        code: 'repo_not_found',
        message: 'Could not find ProjetoParcas/mynah. Your browser does not have permission to read ~/Documents/Dev/Projects.',
        fixSteps: [
          {
            text: 'Allow your browser to read ~/Documents/Dev/Projects in System Settings → Privacy & Security → Files and Folders, restart the browser, then click Retry.',
          },
          {
            text: 'Already cloned elsewhere? Run this with your clone’s path (or set "repoPaths" in ~/.quack/config.json), then click Retry:',
            command: '~/.quack/bin/quack-companion link /path/to/mynah ProjetoParcas/mynah',
          },
          {
            text: 'Not cloned yet? Clone it into ~/Projects (or any folder in "scanRoots" in ~/.quack/config.json):',
            command: 'git clone git@github.com:ProjetoParcas/mynah.git ~/Projects/mynah',
          },
        ],
      },
      60,
    ),
  ],
  'explain-ci': [
    ...CI_PREP,
    progress('thinking', 1100),
    ...chunks(CI_ANSWER, 1200),
    event({ type: 'done', sessionId: 's1', headSha: SHA, model: 'sonnet' }, 2200),
  ],
  'important-files': [
    ...PREP,
    progress('thinking', 1100),
    ...FILES_TOOLS,
    ...chunks(FILES_ANSWER, 1600),
    event({ type: 'done', sessionId: 's1', headSha: SHA, model: 'auto' }, 2200),
  ],
  working: [...PREP, ...WORK_TOOLS],
  'worked': [...PREP, ...WORK_TOOLS, ...chunks(ANSWER, 1900), event({ type: 'done', sessionId: 's1', headSha: SHA, model: 'auto' }, 2600)],
  'error-timeout': [
    ...PREP,
    ...TOOLS.slice(0, 2),
    event({ type: 'error', code: 'timeout', message: 'Cursor timed out reading the repo. Retrying usually works.' }, 1700),
  ],
};
for (const s of AFTER_DONE) scripts[s] = scripts.done;
scripts['suggestion-mine'] = scripts.suggestion;
scripts['suggestion-prompt'] = scripts.suggestion;

const bumpVersion = (v: string) => v.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const NEXT_VERSION = bumpVersion(QUACK_VERSION);
// updates-* scenarios: what Chrome reports.
fakeRuntime.version = QUACK_VERSION;
fakeRuntime.unpacked = scenario === 'updates-unpacked';
if (['updates-available', 'updates-waiting'].includes(scenario)) fakeRuntime.check = { status: 'update_available', version: NEXT_VERSION };

class FakeClient {
  private companionVersion = scenario === 'outdated' || scenario === 'updates-old' ? '0.1.0' : QUACK_VERSION;
  private cancels = new Map<string, () => void>();
  private disconnect = new Set<(error: string, ids: string[]) => void>();
  private workspace: WorkspaceStatus =
    ['no-pr-setup', 'onboard', 'pick-empty', 'pick-blocked'].includes(scenario)
      ? {
          configured: false,
          gitAvailable: true,
          roots: [
            { path: '~/Documents/Projects', state: 'ok', repoCount: 14, hasPr: scenario === 'onboard', repos: ['api', 'design-tokens', 'mobile', 'mynah', 'web'] },
            { path: '~/code', state: 'ok', repoCount: 3, repos: ['dotfiles', 'scratch', 'tools'] },
            { path: '~/Developer', state: 'empty', repoCount: 0 },
          ],
          overrides: [],
          totalRepos: 17,
          canOpenPrivacySettings: true,
        }
      : scenario === 'onboard-none'
        ? { configured: false, gitAvailable: true, roots: [{ path: '~/Projects', state: 'missing', repoCount: 0 }], overrides: [], totalRepos: 0 }
      : scenario === 'settings-problem'
        ? {
            configured: true,
            gitAvailable: true,
            roots: [
              { path: '~/Documents/Projects', state: 'blocked', repoCount: 0 },
              { path: '~/old-code', state: 'missing', repoCount: 0 },
              { path: '~/code', state: 'ok', repoCount: 3 },
            ],
            overrides: [
              { repo: 'acme/legacy', path: '~/Archive/legacy', state: 'ok' },
              { repo: 'acme/tools', path: '~/tools', state: 'mismatch', detail: 'Origin is acme/tooling' },
            ],
            totalRepos: 4,
            canOpenPrivacySettings: true,
            housekeeping: { retentionDays: 7, maxWorktrees: 20 },
            worktreeRoot: '~/.quack/worktrees',
          }
      : scenario === 'no-pr-blocked'
        ? {
            configured: true,
            gitAvailable: true,
            roots: [
              { path: '~/Documents/Dev/Projects', state: 'blocked', repoCount: 0 },
              { path: '~/Projects', state: 'missing', repoCount: 0 },
            ],
            overrides: [],
            totalRepos: 0,
          }
        : ['pr-no-clone', 'cloning', 'clone-failed'].includes(scenario)
          ? {
              configured: true,
              gitAvailable: true,
              roots: [
                { path: '~/Documents/Projects', state: 'ok', repoCount: 2 },
                { path: '~/code', state: 'ok', repoCount: 3 },
              ],
              overrides: [],
              totalRepos: 5,
              prMatch: { repo: 'projetoparcas/mynah', found: false },
            }
          : {
              configured: true,
              gitAvailable: true,
              roots: [{ path: '~/Projects', state: 'ok', repoCount: 6 }],
              overrides: [{ repo: 'acme/legacy', path: '~/Archive/legacy', state: 'ok' }],
              totalRepos: 6,
              housekeeping: { retentionDays: 7, maxWorktrees: 20 },
              worktreeRoot: '~/.quack/worktrees',
              prMatch: { repo: 'projetoparcas/mynah', found: true, path: '~/Projects/mynah' },
            };

  send(message: ExtensionMessage, listener?: (m: CompanionMessage) => void) {
    if (['offline', 'no-pr-offline', 'home-offline'].includes(scenario)) {
      setTimeout(() => this.disconnect.forEach((l) => l('Specified native messaging host not found.', [message.requestId])), 10);
      return;
    }
    if (message.type === 'status') {
      const reply = (list: AgentStatus[], pending: AgentStatus['id'][]) =>
        listener?.({
          type: 'status',
          requestId: message.requestId,
          version: this.companionVersion,
          protocol: PROTOCOL_VERSION,
          capabilities: { workspace: true, pickFolder: true, clone: true },
          agents: list,
          pending,
        });
      setTimeout(() => reply([], ['cursor', 'claude-code']), 10);
      // "loading" stays on the companion's first, partial answer.
      if (scenario !== 'loading') setTimeout(() => reply(agents, []), 20);
    } else if (message.type === 'pick_folder') {
      const timer = setTimeout(
        () =>
          listener?.({
            type: 'folder_picked',
            requestId: message.requestId,
            path: '/Users/me/work',
            readable: scenario !== 'pick-blocked',
            ...(scenario !== 'pick-blocked' && {
              probe: { path: '~/work', kind: 'folder', state: scenario === 'pick-empty' ? 'empty' : 'ok', repoCount: scenario === 'pick-empty' ? 0 : 3, repos: ['a', 'b', 'c'] },
            }),
          }),
        params.get('pickDelay') ? Number(params.get('pickDelay')) : 400,
      );
      this.cancels.set(message.requestId, () => clearTimeout(timer));
    } else if (message.type === 'clone_repo') {
      const steps = scenario === 'cloning' ? [10, 42] : [10, 35, 62, 88, 100];
      const timers = steps.map((percent, i) =>
        setTimeout(() => listener?.({ type: 'clone_progress', requestId: message.requestId, phase: 'Receiving objects', percent }), 300 * (i + 1)),
      );
      if (scenario !== 'cloning') timers.push(
        setTimeout(() => {
          if (scenario === 'clone-failed') {
            listener?.({
              type: 'cloned',
              requestId: message.requestId,
              error: 'GitHub says this account can’t see the repo. If it’s private, sign in to git with an account that has access, then try again.',
              command: `git clone git@github.com:${message.pr.owner}/${message.pr.repo}.git ${message.into}/${message.pr.repo}`,
            });
            return;
          }
          this.workspace = { ...this.workspace, prMatch: { repo: 'projetoparcas/mynah', found: true, path: `${message.into}/${message.pr.repo}` } };
          listener?.({ type: 'cloned', requestId: message.requestId, path: `${message.into}/${message.pr.repo}` });
        }, 300 * (steps.length + 1)),
      );
      this.cancels.set(message.requestId, () => timers.forEach(clearTimeout));
    } else if (message.type === 'open_privacy_settings') {
      listener?.({ type: 'action_result', requestId: message.requestId, ok: true });
    } else if (message.type === 'workspace_check') {
      setTimeout(() => listener?.({ type: 'workspace', requestId: message.requestId, workspace: this.workspace }), 25);
    } else if (message.type === 'workspace_save') {
      if (message.scanRoots) {
        this.workspace = {
          ...this.workspace,
          configured: true,
          roots: message.scanRoots.map((p) => ({ path: p, state: 'ok', repoCount: 4 })),
          totalRepos: message.scanRoots.length * 4,
          ...(message.pr && { prMatch: { repo: `${message.pr.owner}/${message.pr.repo}`.toLowerCase(), found: true, path: `${message.scanRoots[0]}/${message.pr.repo}` } }),
        };
      } else if (message.addPath) {
        const added = message.addPath.trim().replace('/Users/me', '~');
        const known = this.workspace.roots.find((r) => r.path === added);
        const base = this.workspace.configured ? this.workspace.roots : [];
        const root = known ?? { path: added, state: 'ok' as const, repoCount: 3, repos: ['a', 'b', 'c'] };
        const roots = [...base.filter((r) => r.path !== added), root];
        this.workspace = {
          ...this.workspace,
          configured: true,
          roots,
          totalRepos: roots.reduce((n, r) => n + r.repoCount, 0),
          ...(message.pr && { prMatch: { repo: `${message.pr.owner}/${message.pr.repo}`.toLowerCase(), found: true, path: added } }),
        };
      }
      setTimeout(() => listener?.({ type: 'workspace', requestId: message.requestId, workspace: this.workspace, notice: 'Workspace updated and tested.' }), 25);
    } else if (message.type === 'checks') {
      const show = scenario === 'empty-ci' || scenario === 'explain-ci';
      listener?.({ type: 'checks', requestId: message.requestId, available: true, failing: show ? FAILING_CHECKS : [] });
    } else if (message.type === 'ask') {
      for (const step of scripts[scenario] ?? []) {
        setTimeout(() => {
          const m = step.msg(message.requestId);
          if (m !== 'disconnect') listener?.(m);
        }, step.at);
      }
    } else if (message.type === 'cancel') {
      this.cancels.get(message.requestId)?.();
      listener?.({ type: 'event', requestId: message.requestId, event: { type: 'error', code: 'cancelled', message: 'Stopped.' } });
    }
  }
  forget() {}
  onDisconnect(l: (error: string, ids: string[]) => void) {
    this.disconnect.add(l);
    return () => this.disconnect.delete(l);
  }
}

// overview-* scenarios, and what every other no-PR scenario shows.
const HOURS = 3_600_000;
const pr = (author: string, repo: string, number: number, title: string, hours: number): OverviewPr => ({
  owner: 'acme', repo, number, title, author, openedAt: Date.now() - (hours + 20) * HOURS, requestedAt: Date.now() - hours * HOURS - 60_000,
  approvedBy: [], changesRequestedBy: [], checksFailing: false, unresolved: 0,
});
const listed = (p: OverviewPr, over: Partial<OverviewPr> = {}): OverviewPr => ({ ...p, ...over });
const own = (p: OverviewPr, state: OwnOverviewPr['state'], over: Partial<OverviewPr> = {}): OwnOverviewPr => ({ ...listed(p, over), state });
const RABBIT = 'coderabbitai[bot]';
const data: OverviewData = {
  reviews: [
    listed(pr('joreed', 'search', 81, 'Add typo tolerance to search', 36 * 24), { unresolved: 1, stack: { position: 2, size: 2 } }),
    listed(pr('renovate[bot]', 'docs-site', 82, 'Update npm minor and patch', 30 * 24), { checksFailing: true }),
    listed(pr('liimai', 'web-app', 83, 'Update the date picker', 5), { approvedBy: [RABBIT] }),
    listed(pr('tomreed', 'mobile', 90, 'Cache the map tiles', 9 * 24), { since: { commits: 2, firstAt: Date.now() - 5 * HOURS - 60_000, verdict: 'approved' } }),
    listed(pr('anaruiz', 'api', 91, 'Split the billing service', 12 * 24), { since: { commits: 4, firstAt: Date.now() - 25 * HOURS, verdict: 'changes_requested' } }),
  ],
  mine: [
    own(pr('me', 'web-app', 84, 'Send invoices in the customer’s language', 8 * 24), 'ready', { approvedBy: ['noor', RABBIT], unresolved: 7, stack: { position: 1, size: 3 } }),
    own(pr('me', 'web-app', 86, 'Add a language picker to billing', 25), 'changes_requested', { changesRequestedBy: [RABBIT], unresolved: 3, stack: { position: 3, size: 3 } }),
    own(pr('me', 'docs-site', 88, 'Add dark mode to the code samples', 9 * 24), 'changes_requested', { changesRequestedBy: ['ana'], unresolved: 2 }),
    own(pr('me', 'web-app', 92, 'Speed up the orders table', 6 * 24), 'waiting', { unresolved: 2 }),
    own(pr('me', 'api', 93, 'Move emails to the new template', 26), 'waiting'),
    own(pr('me', 'web-app', 94, 'Remove the old settings page', 3), 'waiting'),
    own(pr('me', 'web-app', 85, 'Translate the invoice emails', 49), 'robot_approved', { approvedBy: ['copilot-pull-request-reviewer[bot]'], stack: { position: 2, size: 3 } }),
    own(pr('me', 'web-app', 87, 'Document the date picker', 9 * 24), 'draft'),
    own(pr('me', 'web-app', 89, 'Try the new map tiles', 9 * 24), 'draft'),
  ],
  more: false,
  ssoOrgs: [],
  owners: [
    { name: 'acme', open: 12 },
    { name: 'globex', open: 3 },
  ],
};
const full: PrListState = { checkedAt: Date.now(), dataAt: Date.now(), data };
const OVERVIEWS: Record<string, PrListState | undefined> = {
  'overview-loading': undefined,
  'overview-empty': { ...full, data: { ...data, reviews: [], mine: data.mine.slice(7) } },
  'overview-quiet': { ...full, data: { ...data, reviews: [], mine: data.mine.slice(6) } },
  'overview-no-reviews': { ...full, data: { ...data, reviews: [] } },
  'overview-no-prs': { ...full, data: { ...data, mine: data.mine.slice(7) } },
  'overview-offline': { checkedAt: Date.now(), problem: 'offline' },
  'overview-old': { checkedAt: Date.now(), problem: 'companion_old' },
  'overview-gh-missing': { checkedAt: Date.now(), problem: 'gh_missing' },
  'overview-gh-signed-out': { checkedAt: Date.now(), problem: 'gh_signed_out' },
  'overview-unreadable': { checkedAt: Date.now(), problem: 'unreadable' },
  'overview-stale': { ...full, problem: 'unreadable', dataAt: Date.now() - 12 * 60_000 },
  'overview-orgs': {
    ...full,
    data: {
      ...data,
      reviews: [...data.reviews, listed({ ...pr('zoe', 'site', 12, 'New landing page', 30), owner: 'globex' }, { approvedBy: [RABBIT] })],
      mine: [...data.mine, ...[1, 2, 3, 4, 5, 6].map((n) => own(pr('me', 'api', 100 + n, `Draft number ${n}`, 200), 'draft'))],
      more: true,
      ssoOrgs: ['initech'],
    },
  },
};
seedStorage({
  [PR_LIST_STATE_KEY]: scenario in OVERVIEWS ? OVERVIEWS[scenario] : scenario === 'no-pr-offline' ? OVERVIEWS['overview-offline'] : full,
  [KNOWN_ORGS_KEY]: ['acme', 'globex', 'initech'],
  [HIDDEN_ORGS_KEY]: ['initech'],
  ...(!scenario.startsWith('home') && { [PR_LIST_ON_KEY]: scenario !== 'settings-list-off' }),
  ...(scenario === 'home-dismissed' && { [PR_LIST_ON_KEY]: false }),
  'preview.busy': scenario === 'overview-loading',
  'quack.prefs': { agent: scenario === 'not-installed' ? 'claude-code' : 'cursor', models: { cursor: 'auto', 'claude-code': 'sonnet' } },
  'quack.recent': scenario === 'home-new' ? [] : [
    { owner: 'ProjetoParcas', repo: 'mynah', number: 14, title: 'Local release APK build with release optimizations', questions: 2, at: Date.now() - 3_600_000 },
    { owner: 'ProjetoParcas', repo: 'mynah', number: 11, title: 'Move settings page to the new form API', questions: 4, at: Date.now() - 26 * 3_600_000 },
    { owner: 'ProjetoParcas', repo: 'api', number: 213, title: 'Fix flaky retry test in upload queue', questions: 1, at: Date.now() - 4 * 86_400_000 },
  ],
});

const selection = { path: 'mobile/plugins/withReleaseOptimizations.js', startLine: 15, endLine: 30, side: 'new' as const };
const mock = 'src/billing/invoice.ts';
const commentBody = 'Should this also check the invoice isn’t already paid? Deleting a paid invoice breaks the ledger.';
const reply = { author: 'jo-dev', body: 'Good catch, will look.' };
/** What the buttons on GitHub's files and comments attach. */
const attached: Record<string, CodeSelection> = {
  'ask-file': { path: mock, side: 'new', wholeFile: true },
  'ask-deleted': { path: 'src/billing/legacy-delete.ts', side: 'old', wholeFile: true },
  'ask-comment': { path: mock, side: 'new', startLine: 41, endLine: 41, comment: { id: 'discussion_r1', author: 'mara-k', body: commentBody, replies: [reply] } },
  'ask-comment-long': {
    path: 'packages/server/src/billing/invoice-service.ts', side: 'new', startLine: 118, endLine: 164,
    comment: { id: 'discussion_r2', author: 'mara-k', body: `${commentBody} We hit this last spring with credit notes: the row was gone, the ledger entry stayed, and finance had to rebuild the month by hand.`, replies: Array(6).fill(reply) },
  },
  'ask-general': { comment: { id: 'issuecomment-1', author: 'lee-p', body: 'Can we ship this behind a flag for the first week?' } },
};
attached['ask-comment-draft'] = attached['ask-comment'];
const noSelection = ['empty', 'empty-ci', 'explain-ci', 'important-files', 'loading', 'pr-no-clone', 'cloning', 'clone-failed', 'onboard'].includes(scenario);
const page: PanelPage = {
  tabId: 1,
  onGitHub: true,
  pr:
    ['no-pr', 'no-pr-offline', 'no-pr-setup', 'no-pr-blocked', 'onboard-none', 'settings-problem', 'pick-empty', 'pick-blocked'].includes(scenario) || scenario.startsWith('overview-') || scenario.startsWith('home')
      ? null
      : {
          owner: 'ProjetoParcas',
          repo: 'mynah',
          number: 14,
          title: 'Local release APK build with release optimizations',
          baseRef: 'main',
          headRef: 'cursor/local-release-apk',
          headSha: SHA,
          latestSha: scenario === 'stale' ? NEWER_SHA : SHA,
          mine: scenario === 'suggestion-mine' || scenario === 'suggestion-prompt',
          commits: 3,
          files: 3,
          additions: 25,
          deletions: 3,
        },
  lastSelection: noSelection || attached[scenario] ? null : selection,
  theme: document.body.dataset.theme as 'light' | 'dark',
  attachRequest: { seq: scenario === 'selection' || attached[scenario] || (Boolean(scripts[scenario]) && scenario !== 'explain-ci' && scenario !== 'important-files') ? 1 : 0, selection: attached[scenario] ?? selection },
};

// The preview isn't focused when screenshotted, so the real clipboard would refuse.
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => console.log('copied', text.length) } });

createRoot(document.getElementById('root')!).render(<Panel page={page} client={new FakeClient() as unknown as CompanionClient} />);

// Drive the UI like a user would.
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function type(text: string, send: boolean) {
  const textarea = document.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  if (send) {
    await wait(20);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
}

(async () => {
  await wait(150);
  if (scenario === 'selection') await type('Does this duplicate anything we already have?', false);
  if (scenario === 'explain-ci' || scenario === 'important-files') {
    await wait(400);
    const label = scenario === 'explain-ci' ? 'Check CI' : 'Show me';
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label)?.click();
  } else if (scripts[scenario]) await type('Does this duplicate anything we already have?', true);
  const click = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim().startsWith(text))?.click();
  if (AFTER_DONE.includes(scenario)) await wait(2600);
  if (scenario === 'suggestion-prompt') {
    await wait(2600);
    click('Show prompt');
  }
  if (scenario === 'ask-comment-draft') click('Post as reply');
  if (scenario === 'draft' || scenario === 'posted') click('Post as review comment');
  if (scenario === 'posted') {
    await wait(50);
    click('Copy and open in GitHub');
  }
  if (scenario === 'switch') {
    document.querySelector<HTMLButtonElement>('[aria-label="Agent"]')?.click();
    await wait(50);
    click('Claude Code');
    await type('And are the tests covering it?', true);
  }
  if (scenario.startsWith('updates')) {
    await wait(100);
    document.querySelector<HTMLButtonElement>('[aria-label="Settings"]')?.click();
    await wait(300);
    document.querySelector('.updates')?.scrollIntoView();
  }
  if (scenario === 'settings' || scenario === 'settings-list-off' || scenario === 'settings-problem') {
    await wait(100);
    document.querySelector<HTMLButtonElement>('[aria-label="Settings"]')?.click();
  }
  if (scenario === 'pick-empty' || scenario === 'pick-blocked') {
    await wait(100);
    click('Choose another folder');
  }
  if (scenario === 'clone-failed' || scenario === 'cloning') {
    await wait(800);
    click('Clone ');
  }
  if (scenario === 'agent-menu') document.querySelector<HTMLButtonElement>('[aria-label="Agent"]')?.click();
  if (scenario === 'model-menu') document.querySelector<HTMLButtonElement>('[aria-label="Model"]')?.click();
})();
