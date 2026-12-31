// What needs the signed-in person's attention. The companion reads it from
// GitHub with `gh`; this keeps the answer and says how to show it.
import type { CompanionMessage, OverviewData, OverviewPr, OverviewProblem, OwnOverviewPr } from '@quacksteps/shared';

export type PrListProblem = OverviewProblem | 'offline' | 'companion_old';

/** Kept in storage.session: in memory only, gone when the browser closes. */
export interface PrListState {
  checkedAt: number;
  problem?: PrListProblem;
  /** Still set beside `unreadable` when an earlier result is recent enough to show. */
  data?: OverviewData;
  /** When `data` was read. */
  dataAt?: number;
}

export const PR_LIST_STATE_KEY = 'quack.prListState';
/** In storage.local: true once someone turns the PR list on, false once they turn it off or say no thanks. */
export const PR_LIST_ON_KEY = 'quack.prList';
/** In storage.local: owners left out of the overview, and every owner seen so far, to choose from in Settings. */
export const HIDDEN_ORGS_KEY = 'quack.hiddenOrgs';
export const KNOWN_ORGS_KEY = 'quack.knownOrgs';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LATE_DAYS = 3;
const KEEP_OLD_DATA_MS = HOUR;
/** Drafts shown in the list; the rest are only counted. */
export const MAX_DRAFTS = 5;

/** What the tiles count from: the first commit after this person's review, or when the review was asked for, or when the PR was opened. */
export const countsFrom = (pr: OverviewPr) => pr.since?.firstAt ?? pr.requestedAt ?? pr.openedAt;

/** Late once that is more than 3 full days ago, matching the number on its tiles. */
export const isLate = (pr: OverviewPr, now = Date.now()) => Math.floor((now - countsFrom(pr)) / DAY) > LATE_DAYS;

export const needsMove = (pr: OwnOverviewPr) => pr.state !== 'robot_approved' && pr.state !== 'draft';
const needing = (d: OverviewData): OverviewPr[] => [...d.reviews, ...d.mine.filter(needsMove)];
export const attentionCount = (d: OverviewData, owner?: string) => needing(d).filter((p) => !owner || p.owner === owner).length;
export const lateCount = (d: OverviewData, now = Date.now()) => needing(d).filter((p) => isLate(p, now)).length;

/** Largest first. Days run to 99, the most two tiles can show, and then it's weeks. */
const AGE_UNITS = [
  { unit: 'week', from: 100 * DAY, length: 7 * DAY },
  { unit: 'day', from: DAY, length: DAY },
  { unit: 'hour', from: HOUR, length: HOUR },
  { unit: 'minute', from: 0, length: MINUTE },
];

/** Three characters for the split-flap tiles ("05H"), and the same in words ("5 hours"). */
export function ageOf(since: number, now = Date.now()): { tiles: string; words: string } {
  const age = Math.max(0, now - since);
  const { unit, length } = AGE_UNITS.find(({ from }) => age >= from)!;
  const count = Math.min(99, Math.floor(age / length));
  return {
    tiles: `${count}${unit[0].toUpperCase()}`.padStart(3, '0'),
    words: new Intl.NumberFormat('en', { style: 'unit', unit, unitDisplay: 'long' }).format(count),
  };
}

export const isRobot = (login: string) => /\[bot\]$/i.test(login) || /^copilot\b/i.test(login);

/** Nicer names for common ones. Any other robot goes by its GitHub name. */
const ROBOT_NAMES: Record<string, string> = {
  coderabbitai: 'CodeRabbit',
  copilot: 'Copilot',
  'copilot-pull-request-reviewer': 'Copilot',
  claude: 'Claude',
  cursor: 'Cursor',
  'greptile-apps': 'Greptile',
};
export function displayName(login: string): string {
  const base = login.replace(/\[bot\]$/i, '');
  return isRobot(login) ? (ROBOT_NAMES[base.toLowerCase()] ?? base) : login;
}

type Answer = Pick<PrListState, 'problem' | 'data'>;

/** `ask` rejects when Chrome can't start the companion. One from before the overview answers with an error instead. */
async function read(ask: () => Promise<CompanionMessage>): Promise<Answer> {
  let reply: CompanionMessage;
  try {
    reply = await ask();
  } catch {
    return { problem: 'offline' };
  }
  if (reply?.type !== 'overview') return { problem: 'companion_old' };
  return reply.data ? { data: reply.data } : { problem: reply.problem ?? 'unreadable' };
}

/** One refresh. When GitHub doesn't answer, a recent earlier result is kept, marked as not refreshed. */
export async function nextState(ask: () => Promise<CompanionMessage>, previous: PrListState | undefined, now = Date.now()): Promise<PrListState> {
  const { data, problem } = await read(ask);
  if (data) return { checkedAt: now, data, dataAt: now };
  const keep = problem === 'unreadable' && previous?.data && now - (previous.dataAt ?? 0) < KEEP_OLD_DATA_MS;
  return { checkedAt: now, problem, ...(keep && { data: previous.data, dataAt: previous.dataAt }) };
}
