export type AgentId = 'cursor' | 'claude-code';

export type AgentState = 'ready' | 'not_logged_in' | 'not_installed';

/** `thinking`: the agent is running and working on the answer, before any output. */
export type ProgressStep = 'finding_repo' | 'fetching_pr' | 'preparing_worktree' | 'fetching_ci' | 'starting_agent' | 'thinking';

/**
 * Set on an ask started from a button rather than typed: `explain_ci` explains failing
 * checks, `important_files` ranks the files a reviewer should read first.
 */
export type AskTask = 'explain_ci' | 'important_files';

export const ASK_TASKS: readonly AskTask[] = ['explain_ci', 'important_files'];

export type ErrorCode =
  | 'bad_request'
  | 'repo_not_found'
  | 'fetch_failed'
  | 'agent_not_installed'
  | 'agent_not_logged_in'
  | 'timeout'
  | 'cancelled'
  | 'agent_failed'
  | 'version_mismatch';

export interface FixStep {
  text: string;
  command?: string;
}

export interface AgentStatus {
  id: AgentId;
  label: string;
  state: AgentState;
  version?: string;
  /** Empty string means "let the tool pick its default model". */
  models: string[];
  fixSteps: FixStep[];
}

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
  /** Set when the page shows a specific commit; otherwise the companion resolves it. */
  headSha?: string;
  baseRef?: string;
  title?: string;
}

export interface CodeSelection {
  path?: string;
  /** GitHub's file anchor (SHA-256 of the path), used when the page doesn't expose the path. */
  fileAnchor?: string;
  /** 'old' when the lines refer to the base version (a deleted or changed line's left side). */
  side?: 'old' | 'new';
  startLine?: number;
  endLine?: number;
  /** The selected text, so the agent sees the code even when line numbers can't be read. */
  text?: string;
  /** Asks about the file as a whole. `side: 'old'` marks a file this PR deletes. */
  wholeFile?: boolean;
  /** Asks about a comment on the PR. The path and lines, when set, are where it was left. */
  comment?: ReviewComment;
}

export interface CommentText {
  author: string;
  body: string;
}

export interface ReviewComment extends CommentText {
  /** The comment's anchor on GitHub ("discussion_r123", "issuecomment-123"), to open it again. */
  id?: string;
  /** Later comments in the same thread, oldest first. */
  replies?: CommentText[];
}

// Extension -> companion

export interface StatusRequest {
  type: 'status';
  requestId: string;
}

export interface AskRequest {
  type: 'ask';
  requestId: string;
  agent: AgentId;
  model: string;
  pr: PrRef;
  selections: CodeSelection[];
  question: string;
  sessionId: string | null;
  /** Earlier turns of the thread, sent when it continues on a new agent session (e.g. after switching agents). */
  history?: HistoryTurn[];
  task?: AskTask;
}

export interface HistoryTurn {
  question: string;
  answer: string;
}

export interface CancelRequest {
  type: 'cancel';
  requestId: string;
}

/** A check that is failing on the pull request. `link` opens the job on GitHub. */
export interface CheckRun {
  name: string;
  workflow: string;
  link: string;
  runId?: string;
  jobId?: string;
}

export interface ChecksRequest {
  type: 'checks';
  requestId: string;
  pr: PrRef;
}

/** The thread is over: the companion can stop the agent process kept open for it. No reply. */
export interface CloseSessionRequest {
  type: 'close_session';
  requestId: string;
  agent: AgentId;
  sessionId: string;
}

export interface WorkspacePrTarget {
  owner: string;
  repo: string;
}

export interface WorkspaceCheckRequest {
  type: 'workspace_check';
  requestId: string;
  pr?: WorkspacePrTarget;
}

export interface WorkspaceSaveRequest {
  type: 'workspace_save';
  requestId: string;
  /** Replace configured scanRoots when provided. */
  scanRoots?: string[];
  /** Add a single folder of repos or an individual git clone path. */
  addPath?: string;
  /** Remove or set repoPaths entries (null removes the key). */
  repoPaths?: Record<string, string | null>;
  pr?: WorkspacePrTarget;
  /** Review-copy limits, saved into config.json. */
  housekeeping?: Partial<Housekeeping>;
}

export interface Housekeeping {
  retentionDays: number;
  maxWorktrees: number;
}

/** Clones the PR's repo into one of the configured code folders. Replies with clone_progress, then cloned. */
export interface CloneRepoRequest {
  type: 'clone_repo';
  requestId: string;
  pr: WorkspacePrTarget;
  /** One of the configured scanRoots, as reported in WorkspaceStatus.roots. */
  into: string;
}

/** Opens System Settings at Privacy & Security → Files and Folders (macOS only). */
export interface OpenPrivacySettingsRequest {
  type: 'open_privacy_settings';
  requestId: string;
}

/** Opens a native folder dialog on the user's machine. One at a time. */
export interface PickFolderRequest {
  type: 'pick_folder';
  requestId: string;
  /** Names the repo in the dialog's prompt when the panel is on a PR. */
  pr?: WorkspacePrTarget;
}

/** What needs the signed-in person's attention, across all their repos. Read with `gh`. */
export interface OverviewRequest {
  type: 'overview';
  requestId: string;
  /** Organisations and accounts to leave out. */
  hiddenOrgs?: string[];
}

export type ExtensionMessage =
  | OverviewRequest
  | PickFolderRequest
  | CloneRepoRequest
  | OpenPrivacySettingsRequest
  | StatusRequest
  | AskRequest
  | CancelRequest
  | CloseSessionRequest
  | ChecksRequest
  | WorkspaceCheckRequest
  | WorkspaceSaveRequest;

// Companion -> extension

export type AgentEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; summary: string }
  | { type: 'done'; sessionId: string | null; headSha: string; model: string }
  | { type: 'error'; code: ErrorCode; message: string; fixSteps?: FixStep[] };

export type RootState = 'ok' | 'empty' | 'missing' | 'blocked';

export interface RootCheck {
  path: string;
  state: RootState;
  repoCount: number;
  /** Folder names of a few repos inside, sorted. */
  repos?: string[];
  /** True when the open PR's clone lives in this folder. */
  hasPr?: boolean;
}

export interface RepoOverrideCheck {
  repo: string;
  path: string;
  state: 'ok' | 'missing' | 'blocked' | 'not_git' | 'mismatch';
  detail?: string;
}

export interface WorkspaceStatus {
  /** True when ~/.quack/config.json exists on disk. */
  configured: boolean;
  /** False when the companion could not run `git --version`. */
  gitAvailable: boolean;
  roots: RootCheck[];
  overrides: RepoOverrideCheck[];
  /** Total accessible git repositories across scanRoots and valid repoPaths. */
  totalRepos: number;
  /** True when the companion can open System Settings at Files and Folders. */
  canOpenPrivacySettings?: boolean;
  housekeeping?: Housekeeping;
  /** Where review copies (worktrees) live. */
  worktreeRoot?: string;
  /** Present when checked for an open PR. */
  prMatch?: {
    repo: string;
    found: boolean;
    path?: string;
    detail?: string;
  };
}

export interface StatusResponse {
  type: 'status';
  requestId: string;
  version: string;
  /** PROTOCOL_VERSION of this companion. Missing on companions from before it existed. */
  protocol?: number;
  /** Feature flags advertised by the companion. */
  capabilities?: { workspace?: boolean; pickFolder?: boolean; clone?: boolean };
  /** The agents checked so far. */
  agents: AgentStatus[];
  /** Agents still being checked. A further status message follows until this is empty or absent. */
  pending?: AgentId[];
}

export interface WorkspaceResponse {
  type: 'workspace';
  requestId: string;
  workspace: WorkspaceStatus;
  /** Validation or permission error when saving a new path, if any. */
  error?: string;
  /** Human-readable note when a path was added/verified. */
  notice?: string;
}

export interface FolderPickedResponse {
  type: 'folder_picked';
  requestId: string;
  /** Absolute path the user chose; null when they cancelled. */
  path: string | null;
  /** Whether the companion could list the folder right after it was chosen. */
  readable?: boolean;
  /** What the companion sees in the chosen folder: a single clone, or a folder of repos. */
  probe?: FolderProbe;
  error?: string;
}

export interface FolderProbe {
  /** Home-relative display path. */
  path: string;
  kind: 'clone' | 'folder';
  state: RootState;
  repoCount: number;
  repos?: string[];
  /** For a clone: its github.com origin as owner/repo. */
  origin?: string;
}

export interface CloneProgressResponse {
  type: 'clone_progress';
  requestId: string;
  /** e.g. "Receiving objects". */
  phase: string;
  percent?: number;
}

export interface ClonedResponse {
  type: 'cloned';
  requestId: string;
  /** Home-relative path of the new clone. Absent on failure. */
  path?: string;
  error?: string;
  /** The command to run by hand when cloning failed. */
  command?: string;
}

export interface ActionResultResponse {
  type: 'action_result';
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface ChecksResponse {
  type: 'checks';
  requestId: string;
  failing: CheckRun[];
  /** False when gh is missing or not logged in. The panel then hides the CI row. */
  available: boolean;
}

/** What changed on a PR after this person last reviewed it. */
export interface SinceReview {
  /** Commits by others made after the review, without merges of another branch. 0 when only asked again. */
  commits: number;
  /** The review is further back than the commits that were read, so there may be more. */
  atLeast?: boolean;
  /** When the first of them was made. */
  firstAt?: number;
  /** This person's own verdict, if they gave one. */
  verdict?: 'approved' | 'changes_requested';
  /** The commit they reviewed and the newest one, to open only what is new. */
  range?: [string, string];
}

/** Times are milliseconds since 1970. A robot's login ends in `[bot]`, as on GitHub's pages. */
export interface OverviewPr {
  owner: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  openedAt: number;
  /** When the review was asked for. Absent when nobody was asked. */
  requestedAt?: number;
  /** Logins, people first. Without this person's own; that is in `since`. */
  approvedBy: string[];
  changesRequestedBy: string[];
  checksFailing: boolean;
  /** Review threads nobody resolved yet. */
  unresolved: number;
  stack?: { position: number; size: number };
  /** Set when this person already reviewed it. */
  since?: SinceReview;
}

export interface OwnOverviewPr extends OverviewPr {
  /** The first three need a move from the author, and `waiting` may need a ping. The last two are shown quietly and not counted. */
  state: 'changes_requested' | 'checks_failing' | 'ready' | 'waiting' | 'robot_approved' | 'draft';
}

export interface OverviewData {
  /**
   * Waiting for this person's review, longest first, then the ones that changed after their review.
   * Requests another person already approved are left out.
   */
  reviews: OverviewPr[];
  /** Their own PRs: the ones that need a move, then waiting for a review, then robot-approved ones, then drafts. */
  mine: OwnOverviewPr[];
  /** GitHub had more PRs than were read, so the counts are a minimum. */
  more: boolean;
  /** Organisations whose PRs GitHub hides until `gh` passes their single sign-on. */
  ssoOrgs: string[];
  /** Every owner in this result, with how many open PRs it has here, including the ones not listed. */
  owners: { name: string; open: number }[];
}

export type OverviewProblem = 'gh_missing' | 'gh_signed_out' | 'unreadable';

export interface OverviewResponse {
  type: 'overview';
  requestId: string;
  /** Exactly one of these is set. */
  data?: OverviewData;
  problem?: OverviewProblem;
}

export interface ProgressMessage {
  type: 'progress';
  requestId: string;
  step: ProgressStep;
  detail?: string;
}

export interface EventMessage {
  type: 'event';
  requestId: string;
  event: AgentEvent;
}

export type CompanionMessage =
  | FolderPickedResponse
  | CloneProgressResponse
  | ClonedResponse
  | ActionResultResponse
  | OverviewResponse
  | StatusResponse | ProgressMessage | EventMessage | ChecksResponse | WorkspaceResponse;

export const PROGRESS_LABELS: Record<ProgressStep, string> = {
  finding_repo: 'Finding local clone',
  fetching_pr: 'Fetching PR',
  preparing_worktree: 'Preparing worktree',
  fetching_ci: 'Fetching CI logs',
  starting_agent: 'Starting agent',
  thinking: 'Thinking',
};
