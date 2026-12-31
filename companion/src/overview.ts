// What needs the signed-in person's attention, across all their repos: two
// read-only requests to GitHub's API through the `gh` they already signed in.
import type { OverviewData, OverviewPr, OverviewProblem, OwnOverviewPr, SinceReview } from '@quacksteps/shared';
import { findBinary, run, type RunResult } from './exec.ts';
import { log } from './log.ts';

const TIMEOUT_MS = 20_000;
/** PRs read per list. GitHub caps a page at 100, and more makes the request slow. */
const MAX_PRS = 50;
const MAX_COMMITS = 50;

export const OVERVIEW_QUERY = `
query Overview($me: String!, $asked: String!, $mine: String!, $seen: String!) {
  asked: search(query: $asked, type: ISSUE, first: ${MAX_PRS}) { issueCount nodes { ...Pr ...Seen } }
  mine: search(query: $mine, type: ISSUE, first: ${MAX_PRS}) { issueCount nodes { ...Pr } }
  seen: search(query: $seen, type: ISSUE, first: ${MAX_PRS}) { nodes { ...Pr ...Seen } }
}
fragment Who on RequestedReviewer { __typename ... on User { login } ... on Mannequin { login } ... on Bot { login } ... on Team { combinedSlug } }
fragment Pr on PullRequest {
  number title isDraft createdAt reviewDecision
  repository { name owner { login } }
  author { __typename login }
  reviewRequests(first: 30) { nodes { requestedReviewer { ...Who } } }
  latestOpinionatedReviews(first: 30) { nodes { state author { __typename login } } }
  reviewThreads(first: 100) { nodes { isResolved } }
  stack { size }
  stackEntry { position }
  timelineItems(last: 50, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) {
    nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { ...Who } } ... on ReadyForReviewEvent { readyAt: createdAt } }
  }
  head: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}
fragment Seen on PullRequest {
  reviews(last: 30, author: $me) { nodes { state submittedAt bodyText commit { oid } comments(first: 20) { nodes { replyTo { id } } } } }
  commits(last: ${MAX_COMMITS}) { totalCount nodes { commit { oid committedDate parents { totalCount } author { user { login } } } } }
}`;

type Nodes<T> = { nodes: (T | null)[] } | null | undefined;
interface Actor {
  __typename?: string;
  login?: string;
  combinedSlug?: string;
}
interface RawPr {
  number: number;
  title: string;
  isDraft: boolean;
  createdAt: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  repository: { name: string; owner: { login: string } };
  author: Actor | null;
  reviewRequests: Nodes<{ requestedReviewer: Actor | null }>;
  latestOpinionatedReviews: Nodes<{ state: string; author: Actor | null }>;
  reviewThreads: Nodes<{ isResolved: boolean }>;
  stack?: { size: number } | null;
  stackEntry?: { position: number } | null;
  timelineItems: Nodes<{ createdAt?: string; requestedReviewer?: Actor | null; readyAt?: string }>;
  head: Nodes<{ commit: { statusCheckRollup: { state: string } | null } }>;
  reviews?: Nodes<{ state: string; submittedAt: string | null; bodyText: string; commit: { oid: string } | null; comments: Nodes<{ replyTo: unknown }> }>;
  commits?: { totalCount: number; nodes: ({ commit: { oid: string; committedDate: string; parents: { totalCount: number }; author: { user: Actor | null } | null } } | null)[] };
}
export interface RawOverview {
  asked: { issueCount: number; nodes: (RawPr | null)[] };
  mine: { issueCount: number; nodes: (RawPr | null)[] };
  seen: { nodes: (RawPr | null)[] };
}

const list = <T>(c: Nodes<T>): T[] => (c?.nodes ?? []).filter((n): n is T => n !== null);
/** The API leaves `[bot]` off a robot's login; GitHub's pages have it. Deleted accounts are "ghost", as on GitHub. */
const loginOf = (a: Actor | null | undefined): string => (a?.login ? (a.__typename === 'Bot' && !a.login.endsWith('[bot]') ? `${a.login}[bot]` : a.login) : 'ghost');
/** Copilot reviews from an account GitHub doesn't always mark as a bot. */
const isRobot = (login: string) => /\[bot\]$/i.test(login) || /^copilot\b/i.test(login);
const keyOf = (a: Actor) => (a.combinedSlug ? `team ${a.combinedSlug}` : loginOf(a)).toLowerCase();
const idOf = (p: RawPr) => `${p.repository.owner.login}/${p.repository.name}#${p.number}`.toLowerCase();

/** Asked, and hasn't answered yet. Robots are left out. */
const pendingOf = (pr: RawPr) =>
  list(pr.reviewRequests)
    .flatMap((r) => r.requestedReviewer ?? [])
    .filter((r) => r.combinedSlug || !isRobot(loginOf(r)))
    .map(keyOf);

/**
 * When the review was asked for: this person's own request, or else the longest
 * outstanding one, or else the last one that was answered. A request made on a
 * draft counts from when the PR was ready.
 */
export function requestedAt(pr: RawPr, me?: string): number | undefined {
  const lastAsked = new Map<string, number>();
  let ready = 0;
  for (const e of list(pr.timelineItems)) {
    if (e.readyAt) ready = Math.max(ready, Date.parse(e.readyAt));
    else if (e.createdAt && e.requestedReviewer && !isRobot(e.requestedReviewer.login ? loginOf(e.requestedReviewer) : '')) lastAsked.set(keyOf(e.requestedReviewer), Date.parse(e.createdAt));
  }
  const times = pendingOf(pr).flatMap((k) => lastAsked.get(k) ?? []);
  const own = me && pendingOf(pr).includes(me.toLowerCase()) ? lastAsked.get(me.toLowerCase()) : undefined;
  const at = own ?? (times.length ? Math.min(...times) : lastAsked.size ? Math.max(...lastAsked.values()) : undefined);
  return at && Math.max(at, ready);
}

/** What happened after this person's last review. Undefined when they never reviewed it: a reply inside a thread is not a review. */
export function sinceReview(pr: RawPr, me: string): SinceReview | undefined {
  const reviews = list(pr.reviews).filter((r) => {
    if (!r.submittedAt) return false; // Not sent yet.
    const comments = list(r.comments);
    return r.state !== 'COMMENTED' || r.bodyText.trim() || !comments.length || comments.some((c) => !c.replyTo);
  });
  const last = reviews.at(-1);
  if (!last) return undefined;
  const reviewedAt = Date.parse(last.submittedAt!);
  const verdict = reviews.map((r) => r.state).filter((s) => s !== 'COMMENTED').at(-1);
  const commits = (pr.commits?.nodes ?? []).flatMap((n) => n?.commit ?? []);
  const seen = commits.findIndex((c) => c.oid === last.commit?.oid);
  // The reviewed commit is gone after a rebase, or further back than what was read. Then only the dates are left to go by.
  const after = seen >= 0 ? commits.slice(seen + 1) : commits.filter((c) => Date.parse(c.committedDate) > reviewedAt);
  const fresh = after.filter((c) => c.parents.totalCount < 2 && c.author?.user?.login?.toLowerCase() !== me.toLowerCase());
  const atLeast = seen < 0 && after.length === commits.length && (pr.commits?.totalCount ?? 0) > commits.length;
  return {
    commits: fresh.length,
    ...(atLeast && { atLeast }),
    // A commit can be made before the review and pushed after it.
    ...(fresh.length && { firstAt: Math.max(reviewedAt, Date.parse(fresh[0].committedDate)) }),
    ...(verdict === 'APPROVED' && { verdict: 'approved' as const }),
    ...(verdict === 'CHANGES_REQUESTED' && { verdict: 'changes_requested' as const }),
    ...(fresh.length && seen >= 0 && { range: [commits[seen].oid, commits[commits.length - 1].oid] as [string, string] }),
  };
}

function listed(pr: RawPr, me: string): OverviewPr {
  const pending = new Set(pendingOf(pr));
  // Someone asked again has yet to answer, so what they said before no longer stands.
  const said = (state: string) =>
    [...new Set(list(pr.latestOpinionatedReviews).filter((r) => r.state === state).map((r) => loginOf(r.author)))]
      .filter((l) => !pending.has(l.toLowerCase()) && l.toLowerCase() !== me.toLowerCase())
      .sort((a, b) => Number(isRobot(a)) - Number(isRobot(b)));
  const at = requestedAt(pr, me);
  const state = list(pr.head)[0]?.commit.statusCheckRollup?.state;
  return {
    owner: pr.repository.owner.login,
    repo: pr.repository.name,
    number: pr.number,
    title: pr.title,
    author: loginOf(pr.author),
    openedAt: Date.parse(pr.createdAt),
    ...(at && { requestedAt: at }),
    approvedBy: said('APPROVED'),
    changesRequestedBy: said('CHANGES_REQUESTED'),
    checksFailing: state === 'FAILURE' || state === 'ERROR',
    unresolved: list(pr.reviewThreads).filter((t) => !t.isResolved).length,
    ...(pr.stack && pr.stackEntry && pr.stack.size > 1 && { stack: { position: pr.stackEntry.position, size: pr.stack.size } }),
  };
}

function ownState(raw: RawPr, pr: OverviewPr): OwnOverviewPr['state'] {
  if (raw.isDraft) return 'draft';
  if (pr.changesRequestedBy.length && raw.reviewDecision !== 'APPROVED') return 'changes_requested';
  if (pr.checksFailing) return 'checks_failing';
  // Some repos want more than one approval.
  if (pr.approvedBy.some((l) => !isRobot(l)) && raw.reviewDecision !== 'REVIEW_REQUIRED' && raw.reviewDecision !== 'CHANGES_REQUESTED') return 'ready';
  return pr.approvedBy.length && !pendingOf(raw).length && raw.reviewDecision !== 'REVIEW_REQUIRED' ? 'robot_approved' : 'waiting';
}

const STATE_ORDER: OwnOverviewPr['state'][] = ['changes_requested', 'waiting', 'robot_approved', 'draft'];
/** The states that need a move share the first place, so those stay longest first together. */
const rank = (s: OwnOverviewPr['state']) => Math.max(0, STATE_ORDER.indexOf(s));
const waitingSince = (p: OverviewPr) => p.since?.firstAt ?? p.requestedAt ?? p.openedAt;

export function buildOverview(raw: RawOverview, me: string): Omit<OverviewData, 'ssoOrgs'> {
  const isPr = (p: RawPr | null): p is RawPr => Boolean(p?.repository);
  const [asked, mine, seen] = [raw.asked.nodes.filter(isPr), raw.mine.nodes.filter(isPr), raw.seen.nodes.filter(isPr)];
  const byAge = (a: OverviewPr, b: OverviewPr) => waitingSince(a) - waitingSince(b);

  const requests = asked.flatMap((p) => {
    if (p.isDraft) return []; // Not ready for a review yet.
    const pr = listed(p, me);
    const since = sinceReview(p, me);
    // Asked again after their own review: that always needs them.
    if (since) return [{ ...pr, since }];
    const done = pr.approvedBy.some((l) => !isRobot(l)) && (p.reviewDecision === 'APPROVED' || p.reviewDecision === null);
    return done ? [] : [pr];
  });
  // After a review GitHub drops the request, so PRs that changed since come from a list of their own.
  const askedIds = new Set(asked.map(idOf));
  const changedRaw = seen.filter((p) => !p.isDraft && !askedIds.has(idOf(p)) && sinceReview(p, me)?.commits);
  const changed = changedRaw.map((p): OverviewPr => ({ ...listed(p, me), since: sinceReview(p, me) }));
  const own = mine.map((p): OwnOverviewPr => {
    const pr = listed(p, me);
    return { ...pr, state: ownState(p, pr) };
  });

  const open = new Map<string, number>();
  for (const p of new Map([...asked, ...mine, ...changedRaw].map((p) => [idOf(p), p])).values()) open.set(p.repository.owner.login, (open.get(p.repository.owner.login) ?? 0) + 1);
  return {
    reviews: [...requests.sort(byAge), ...changed.sort(byAge)],
    mine: own.sort((a, b) => rank(a.state) - rank(b.state) || byAge(a, b)),
    more: raw.asked.issueCount > MAX_PRS || raw.mine.issueCount > MAX_PRS,
    owners: [...open].map(([name, n]) => ({ name, open: n })),
  };
}

/** `gh api --include` prints the headers, an empty line, then the body. */
export function splitResponse(stdout: string): { headers: string; body: string } {
  const at = stdout.search(/\r?\n\r?\n/);
  return at < 0 ? { headers: '', body: stdout } : { headers: stdout.slice(0, at), body: stdout.slice(at).trim() };
}

/** Ids of the organisations whose results GitHub left out until `gh` passes their single sign-on. */
export const hiddenBySso = (headers: string): string[] => headers.match(/^x-github-sso:\s*partial-results;\s*organizations=([\d,]+)/im)?.[1].split(',').filter(Boolean) ?? [];

export const problemOf = (res: Pick<RunResult, 'stdout' | 'stderr'>): OverviewProblem => (/gh auth login|HTTP 401/i.test(`${res.stderr}\n${res.stdout.slice(0, 2000)}`) ? 'gh_signed_out' : 'unreadable');

type Gh = (args: string[]) => Promise<RunResult>;

export async function readOverview(hiddenOrgs: string[] = [], gh?: Gh): Promise<{ data: OverviewData } | { problem: OverviewProblem }> {
  if (!gh) {
    const bin = findBinary(['gh']);
    if (!bin) return { problem: 'gh_missing' };
    gh = (args) => run(bin, ['api', '--hostname', 'github.com', ...args], { timeoutMs: TIMEOUT_MS });
  }
  const failed = (res: RunResult) => {
    log('gh api failed:', (res.stderr || res.stdout).trim().split('\n')[0]);
    return { problem: problemOf(res) };
  };
  const user = await gh(['user', '--jq', '.login']);
  const me = user.stdout.trim();
  if (user.code !== 0 || !/^[A-Za-z0-9_-]+$/.test(me)) return failed(user);

  // `-user:` leaves out organisations as well as personal accounts.
  const find = (filter: string, sort: string) => `is:pr is:open archived:false ${filter}${hiddenOrgs.map((o) => ` -user:${o}`).join('')} sort:${sort}`;
  const res = await gh([
    'graphql', '--include',
    '--raw-field', `query=${OVERVIEW_QUERY}`,
    '--raw-field', `me=${me}`,
    '--raw-field', `asked=${find('review-requested:@me', 'created-asc')}`,
    '--raw-field', `mine=${find('author:@me', 'created-asc')}`,
    '--raw-field', `seen=${find('reviewed-by:@me -author:@me draft:false', 'updated-desc')}`,
  ]);
  const { headers, body } = splitResponse(res.stdout);
  let raw: Partial<RawOverview> | undefined;
  try {
    raw = (JSON.parse(body) as { data?: Partial<RawOverview> }).data;
  } catch {
    // Not an answer; handled below.
  }
  // `gh` reports failure when any part is missing, for example one repo this account can't see. The rest is still good.
  if (!raw?.asked?.nodes || !raw.mine?.nodes || !raw.seen?.nodes) return failed(res);
  const names = await Promise.all(hiddenBySso(headers).slice(0, 5).map((id) => gh!([`organizations/${id}`, '--jq', '.login'])));
  const ssoOrgs = names.filter((n) => n.code === 0).map((n) => n.stdout.trim()).filter((n) => n && !hiddenOrgs.includes(n));
  return { data: { ...buildOverview(raw as RawOverview, me), ssoOrgs } };
}
