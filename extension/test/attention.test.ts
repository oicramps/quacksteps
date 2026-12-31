import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CompanionMessage, OverviewData, OverviewPr } from '@quacksteps/shared';
import { ageOf, countsFrom, displayName, isLate, isRobot, nextState } from '../lib/attention.ts';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const DAY = 86_400_000;
const pr = (over: Partial<OverviewPr> = {}): OverviewPr => ({
  owner: 'a', repo: 'b', number: 1, title: '', author: '', openedAt: NOW - DAY, approvedBy: [], changesRequestedBy: [], checksFailing: false, unresolved: 0, ...over,
});
const data: OverviewData = { reviews: [pr()], mine: [], more: false, ssoOrgs: [], owners: [] };
const answer = (over: object) => async () => ({ type: 'overview', requestId: 'r', ...over }) as CompanionMessage;

test('any AI reviewer counts as a robot', () => {
  for (const login of ['coderabbitai[bot]', 'some-new-reviewer[bot]', 'Copilot']) assert.equal(isRobot(login), true);
  for (const login of ['noor', 'robotina', 'abbott']) assert.equal(isRobot(login), false);
  assert.equal(displayName('some-new-reviewer[bot]'), 'some-new-reviewer');
});

test('ages fit three tiles, and late agrees with them', () => {
  const at = (ms: number) => ageOf(NOW - ms, NOW).tiles;
  assert.equal(at(12 * 60_000), '12M');
  assert.equal(at(5 * 3_600_000), '05H');
  assert.equal(at(4 * DAY), '04D');
  assert.equal(at(140 * DAY), '20W');
  assert.equal(at(3000 * DAY), '99W');
  assert.equal(ageOf(NOW - DAY, NOW).words, '1 day');
  const opened = (ms: number) => pr({ openedAt: NOW - ms });
  assert.equal(isLate(opened(3.9 * DAY), NOW), false);
  assert.equal(isLate(opened(4 * DAY), NOW), true);
});

test('tiles count from the new commit, then the request, then the opening', () => {
  const asked = pr({ openedAt: NOW - 90 * DAY, requestedAt: NOW - 2 * DAY });
  assert.equal(countsFrom(asked), NOW - 2 * DAY);
  assert.equal(isLate(asked, NOW), false);
  assert.equal(countsFrom({ ...asked, since: { commits: 1, firstAt: NOW - DAY } }), NOW - DAY);
  assert.equal(countsFrom({ ...asked, since: { commits: 0 } }), NOW - 2 * DAY); // Asked again.
});

test('tells apart what has to be set up', async () => {
  const problem = async (ask: () => Promise<CompanionMessage>) => (await nextState(ask, { checkedAt: 0, data, dataAt: NOW }, NOW)).problem;
  assert.equal(await problem(async () => { throw new Error('Specified native messaging host not found.'); }), 'offline');
  // What a companion from before the overview says to a message it doesn't know.
  assert.equal(await problem(async () => ({ type: 'event', requestId: 'r', event: { type: 'error', code: 'bad_request', message: 'unknown type' } })), 'companion_old');
  assert.equal(await problem(answer({ problem: 'gh_missing' })), 'gh_missing');
  assert.equal(await problem(answer({ problem: 'gh_signed_out' })), 'gh_signed_out');
});

test('keeps a recent result only when GitHub itself does not answer', async () => {
  const previous = { checkedAt: 0, data, dataAt: NOW - 10 * 60_000 };
  const failing = answer({ problem: 'unreadable' });
  assert.deepEqual(await nextState(failing, previous, NOW), { checkedAt: NOW, problem: 'unreadable', data, dataAt: previous.dataAt });
  assert.equal((await nextState(failing, { ...previous, dataAt: NOW - 2 * 3_600_000 }, NOW)).data, undefined);
  assert.equal((await nextState(answer({ problem: 'gh_signed_out' }), previous, NOW)).data, undefined);
  assert.deepEqual(await nextState(answer({ data }), undefined, NOW), { checkedAt: NOW, data, dataAt: NOW });
});
