import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type RawOverview, buildOverview, hiddenBySso, problemOf, readOverview, requestedAt, sinceReview, splitResponse } from '../src/overview.ts';
import { validateMessage } from '../src/validate.ts';

type Raw = NonNullable<RawOverview['asked']['nodes'][number]>;
const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T12:00:00Z`;
const at = (n: number) => Date.parse(day(n));
const user = (login: string) => ({ __typename: 'User', login });
const bot = (login: string) => ({ __typename: 'Bot', login });
const web = { __typename: 'Team', combinedSlug: 'acme/web' };
const nodes = <T>(...n: T[]) => ({ nodes: n });
const said = (author: object, state: string) => ({ author, state });
const asked = (who: object, on: number) => ({ createdAt: day(on), requestedReviewer: who });
const pending = (...who: object[]) => nodes(...who.map((requestedReviewer) => ({ requestedReviewer })));

const pr = (number: number, over: Partial<Raw> = {}): Raw => ({
  number,
  title: `PR ${number}`,
  isDraft: false,
  createdAt: day(1),
  reviewDecision: null,
  repository: { name: 'app', owner: { login: 'acme' } },
  author: user('ben'),
  reviewRequests: nodes(),
  latestOpinionatedReviews: nodes(),
  reviewThreads: nodes(),
  timelineItems: nodes(),
  head: nodes({ commit: { statusCheckRollup: { state: 'SUCCESS' } } }),
  ...over,
});
const build = (lists: { asked?: Raw[]; mine?: Raw[]; seen?: Raw[] }) => {
  const list = (n: Raw[] = []) => ({ issueCount: n.length, nodes: n });
  return buildOverview({ asked: list(lists.asked), mine: list(lists.mine), seen: list(lists.seen) }, 'me');
};
const commit = (oid: string, on: number, login = 'ben', parents = 1) => ({ commit: { oid, committedDate: day(on), parents: { totalCount: parents }, author: { user: user(login) } } });
const commits = (...n: ReturnType<typeof commit>[]) => ({ totalCount: n.length, nodes: n });
const review = (state: string, on: number, oid: string, comments: { replyTo: unknown }[] = [], bodyText = '') => ({ state, submittedAt: day(on), bodyText, commit: { oid }, comments: nodes(...comments) });

test('review requests: only a person’s approval takes one off the list, and drafts wait', () => {
  const d = build({
    asked: [
      pr(1, { reviewDecision: 'APPROVED', latestOpinionatedReviews: nodes(said(user('noor'), 'APPROVED')) }),
      pr(2, { reviewDecision: 'APPROVED', latestOpinionatedReviews: nodes(said(bot('coderabbitai'), 'APPROVED')) }),
      pr(3, { reviewDecision: 'REVIEW_REQUIRED', latestOpinionatedReviews: nodes(said(user('noor'), 'APPROVED')) }), // Wants two.
      pr(4, { isDraft: true }),
      pr(5, { head: nodes({ commit: { statusCheckRollup: { state: 'FAILURE' } } }) }),
    ],
  });
  assert.deepEqual(d.reviews.map((p) => [p.number, p.approvedBy, p.checksFailing]), [
    [2, ['coderabbitai[bot]'], false],
    [3, ['noor'], false],
    [5, [], true],
  ]);
});

test('own PRs: what needs a move first, then waiting, then approved only by an AI, then drafts', () => {
  const ok = (...who: object[]) => nodes(...who.map((w) => said(w, 'APPROVED')));
  const d = build({
    mine: [
      pr(1, { isDraft: true }),
      pr(2, { latestOpinionatedReviews: ok(bot('some-new-ai')) }),
      pr(3, { latestOpinionatedReviews: ok(bot('some-new-ai')), reviewRequests: pending(web) }),
      pr(4),
      pr(5, { reviewDecision: 'APPROVED', latestOpinionatedReviews: ok(bot('coderabbitai'), user('noor')), createdAt: day(3) }),
      pr(6, { latestOpinionatedReviews: nodes(said(bot('coderabbitai'), 'CHANGES_REQUESTED')), createdAt: day(2) }),
      pr(7, { head: nodes({ commit: { statusCheckRollup: { state: 'ERROR' } } }), createdAt: day(4) }),
      // Asked again after the changes: the next move is theirs.
      pr(8, { reviewDecision: 'CHANGES_REQUESTED', latestOpinionatedReviews: nodes(said(user('noor'), 'CHANGES_REQUESTED')), reviewRequests: pending(user('noor')) }),
    ],
  });
  assert.deepEqual(d.mine.map((p) => [p.number, p.state]), [
    [6, 'changes_requested'],
    [5, 'ready'],
    [7, 'checks_failing'],
    [3, 'waiting'],
    [4, 'waiting'],
    [8, 'waiting'],
    [2, 'robot_approved'],
    [1, 'draft'],
  ]);
  assert.deepEqual(d.mine[1].approvedBy, ['noor', 'coderabbitai[bot]']); // People first.
});

test('threads, stacks and owners', () => {
  const d = build({ mine: [pr(1, { reviewThreads: nodes({ isResolved: false }, { isResolved: true }, { isResolved: false }), stack: { size: 3 }, stackEntry: { position: 1 } })], asked: [pr(2)] });
  assert.equal(d.mine[0].unresolved, 2);
  assert.deepEqual(d.mine[0].stack, { position: 1, size: 3 });
  assert.equal(d.reviews[0].stack, undefined);
  assert.deepEqual(d.owners, [{ name: 'acme', open: 2 }]);
});

test('requested: their own request, else the longest one still open, never a robot’s', () => {
  const events = nodes(asked(web, 5), asked(user('me'), 9), asked(bot('coderabbitai'), 2), asked(user('noor'), 7));
  assert.equal(requestedAt(pr(1, { reviewRequests: pending(web, user('me')), timelineItems: events }), 'me'), at(9));
  assert.equal(requestedAt(pr(1, { reviewRequests: pending(web, user('noor')), timelineItems: events }), 'me'), at(5));
  assert.equal(requestedAt(pr(1, { timelineItems: events }), 'me'), at(9)); // All answered: the last one.
  assert.equal(requestedAt(pr(1), 'me'), undefined);
  // Asked on a draft: it could not be reviewed until it was ready.
  assert.equal(requestedAt(pr(1, { reviewRequests: pending(web), timelineItems: nodes<object>(asked(web, 5), { readyAt: day(8) }) }), 'me'), at(8));
});

test('since a review: others’ commits after the reviewed one, not merges or your own', () => {
  const p = pr(1, {
    reviews: nodes(review('APPROVED', 10, 'b'), review('COMMENTED', 14, 'e', [{ replyTo: { id: 'x' } }])), // A reply is not a review.
    commits: commits(commit('a', 8), commit('b', 9), commit('c', 9), commit('d', 12), commit('m', 13, 'ben', 2), commit('e', 13, 'me')),
  });
  // `c` was made before the review and pushed after it, so it counts from the review.
  assert.deepEqual(sinceReview(p, 'me'), { commits: 2, firstAt: at(10), verdict: 'approved', range: ['b', 'e'] });
  assert.deepEqual(sinceReview({ ...p, reviews: nodes(review('APPROVED', 10, 'b'), review('COMMENTED', 14, 'e', [], 'Looks good')) }, 'me'), { commits: 0, verdict: 'approved' });
  assert.equal(sinceReview(pr(1), 'me'), undefined);
});

test('since a review: after a rebase the dates decide, and a long PR gives a minimum', () => {
  const rebased = pr(1, { reviews: nodes(review('CHANGES_REQUESTED', 10, 'gone')), commits: commits(commit('a', 9), commit('b', 12)) });
  assert.deepEqual(sinceReview(rebased, 'me'), { commits: 1, firstAt: at(12), verdict: 'changes_requested' });
  const long = { ...rebased, commits: { totalCount: 80, nodes: [commit('b', 12), commit('c', 13)] } };
  assert.deepEqual(sinceReview(long, 'me'), { commits: 2, atLeast: true, firstAt: at(12), verdict: 'changes_requested' });
});

test('changed PRs join the review requests, and asked again always shows', () => {
  const seen = { reviews: nodes(review('APPROVED', 10, 'a')), latestOpinionatedReviews: nodes(said(user('me'), 'APPROVED')), reviewDecision: 'APPROVED' as const };
  const d = build({
    asked: [pr(1, { createdAt: day(5) }), pr(4, { ...seen, commits: commits(commit('a', 9)), createdAt: day(2) })],
    seen: [pr(2, { ...seen, commits: commits(commit('a', 9), commit('b', 11)) }), pr(3, { ...seen, commits: commits(commit('a', 9)) })],
  });
  assert.deepEqual(d.reviews.map((p) => [p.number, p.since?.commits, p.approvedBy]), [
    [4, 0, []],
    [1, undefined, []],
    [2, 1, []],
  ]);
});

const reply = (stdout: string, code = 0, stderr = '') => ({ code, stdout, stderr });

test('reads with two gh requests, and hidden organisations are left out of every search', async () => {
  const calls: string[][] = [];
  const empty = { issueCount: 0, nodes: [] };
  const result = await readOverview(['globex'], async (args) => {
    calls.push(args);
    return args[0] === 'user' ? reply('me\n') : reply(`HTTP/2.0 200 OK\r\nX-Test: 1\r\n\r\n${JSON.stringify({ data: { asked: empty, mine: empty, seen: empty } })}`);
  });
  assert.deepEqual(result, { data: { reviews: [], mine: [], more: false, owners: [], ssoOrgs: [] } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].filter((a) => /^(asked|mine|seen)=.* -user:globex /.test(a)).length, 3);
});

test('keeps what it can when one part fails, and names organisations behind single sign-on', async () => {
  const list = { issueCount: 1, nodes: [null, pr(1)] };
  const body = JSON.stringify({ data: { asked: list, mine: list, seen: list }, errors: [{ message: 'Not visible' }] });
  const result = await readOverview([], async ([first]) =>
    first === 'user' ? reply('me') : first === 'organizations/42' ? reply('initech\n') : reply(`HTTP/2.0 200 OK\nX-Github-Sso: partial-results; organizations=42\n\n${body}`, 1, 'gh: Not visible'));
  assert.ok('data' in result);
  assert.deepEqual([result.data.reviews.length, result.data.ssoOrgs], [1, ['initech']]);
});

test('tells signed out from GitHub not answering', async () => {
  assert.equal(problemOf(reply('', 4, 'To get started with GitHub CLI, please run:  gh auth login')), 'gh_signed_out');
  assert.equal(problemOf(reply('', 1, 'gh: Bad credentials (HTTP 401)')), 'gh_signed_out');
  assert.equal(problemOf(reply('', 1, 'error connecting to api.github.com')), 'unreadable');
  assert.deepEqual(await readOverview([], async ([first]) => (first === 'user' ? reply('me') : reply('HTTP/2.0 502 Bad Gateway\n\n<html>', 1, 'HTTP 502'))), { problem: 'unreadable' });
  assert.deepEqual(splitResponse('{"a":1}'), { headers: '', body: '{"a":1}' });
  assert.deepEqual(hiddenBySso('X-Other: 1'), []);
});

test('only plain account names can join the search', () => {
  const send = (hiddenOrgs: unknown) => validateMessage({ type: 'overview', requestId: 'req-12345678', hiddenOrgs });
  assert.deepEqual(send(['acme', 'big-co']), { type: 'overview', requestId: 'req-12345678', hiddenOrgs: ['acme', 'big-co'] });
  for (const bad of ['a b', '-acme', 'x repo:secret/y', 5]) assert.throws(() => send([bad]));
});
