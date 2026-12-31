import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { INSTALL_COMMAND, type OverviewPr, type OwnOverviewPr } from '@quacksteps/shared';
import {
  PR_LIST_STATE_KEY,
  type PrListProblem,
  type PrListState,
  HIDDEN_ORGS_KEY,
  KNOWN_ORGS_KEY,
  MAX_DRAFTS,
  ageOf,
  attentionCount,
  countsFrom,
  displayName,
  isLate,
  isRobot,
  lateCount,
  needsMove,
} from '../lib/prList';
import type { RuntimeMessage } from '../lib/messages';
import { CommandBlock } from './FixSteps';
import { AskTip, PR_LIST_DETAIL, usePrListSwitch } from './Home';
import { ChevronDown, Commit, Retry, Robot, Stack } from './icons';

const REVIEW_REQUESTS_URL = 'https://github.com/pulls/review-requested';
const IS_MAC = /Mac/.test(navigator.platform);
const pulls = (q: string) => `https://github.com/pulls?${new URLSearchParams({ q: `is:open is:pr archived:false ${q}` })}`;

/** Looked at again this often while something still has to be set up, so the screen goes away by itself. */
const SETUP_RETRY_MS = 5000;

/** The background asks the companion and stores the result; every open panel shows the same one. */
export function usePrListState(active: boolean) {
  const [state, setState] = useState<PrListState | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = (force: boolean) => {
    setBusy(true);
    browser.runtime
      .sendMessage({ kind: 'refresh-pr-list', force } satisfies RuntimeMessage)
      .catch(() => {})
      .then(() => setBusy(false));
  };

  useEffect(() => {
    if (!active) return;
    const read = () => browser.storage.session.get(PR_LIST_STATE_KEY).then((r) => setState((r[PR_LIST_STATE_KEY] as PrListState | undefined) ?? null));
    read();
    browser.storage.session.onChanged.addListener(read);
    refresh(false);
    // Nothing reads GitHub in the background, so look again on coming back to the panel.
    const onVisible = () => document.visibilityState === 'visible' && refresh(false);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      browser.storage.session.onChanged.removeListener(read);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active]);

  const settingUp = active && !!state?.problem && state.problem !== 'unreadable';
  useEffect(() => {
    if (!settingUp) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') browser.runtime.sendMessage({ kind: 'refresh-pr-list', force: true } satisfies RuntimeMessage).catch(() => {});
    }, SETUP_RETRY_MS);
    return () => clearInterval(timer);
  }, [settingUp]);

  return { state, busy, refresh: () => refresh(true) };
}

/** One screen that answers "what needs my attention?". */
export function Overview({
  listState: { state, busy, refresh },
  onOpen,
  onTurnOff,
  recent,
}: {
  listState: ReturnType<typeof usePrListState>;
  onOpen: (url: string) => void;
  onTurnOff: () => void;
  /** Shown only when there is room: nothing needs attention, or GitHub can't be read. */
  recent: ReactNode;
}) {
  const now = Date.now();
  const data = state?.data;

  if (!data) {
    if (!state?.problem) {
      return (
        <div className="overview" aria-busy="true">
          <AskTip />
          <Top title="Checking…" detail="Reading your pull requests on GitHub." />
          <ul className="ov-rows ov-loading" aria-hidden="true">
            {[210, 170, 230].map((w) => (
              <li key={w} className="ov-row">
                <span className="ov-text">
                  <i style={{ width: w }} />
                  <i style={{ width: w * 0.65 }} />
                </span>
                <Tiles text="–––" />
              </li>
            ))}
          </ul>
        </div>
      );
    }
    if (state.problem !== 'unreadable') return <SetUp problem={state.problem} busy={busy} onRetry={refresh} onTurnOff={onTurnOff} recent={recent} />;
    return (
      <div className="overview">
        <Top title="Couldn’t read GitHub" detail="Its own list of review requests still works." />
        <div className="ov-actions">
          <a className="button primary block" target="_blank" rel="noreferrer" href={REVIEW_REQUESTS_URL}>
            Open my review requests
          </a>
          <button type="button" className="secondary block" disabled={busy} onClick={refresh}>
            {busy ? 'Trying…' : 'Try again'}
          </button>
        </div>
        {recent}
      </div>
    );
  }

  const count = attentionCount(data);
  const late = lateCount(data, now);
  const drafts = data.mine.filter((pr) => pr.state === 'draft');
  const mine = data.mine.filter((pr) => pr.state !== 'draft');
  const nothing = !data.reviews.length && !mine.length;
  const stale = state.problem && `Couldn’t refresh. Last read ${now - (state.dataAt ?? 0) < 60_000 ? 'just now' : `${ageOf(state.dataAt ?? 0, now).words} ago`}.`;
  return (
    <div className="overview" aria-busy={busy}>
      <AskTip />
      {nothing ? (
        <section className="ov-done">
          <Refresh busy={busy} onRefresh={refresh} />
          <DoneArt />
          <div role="status">
            <h1 className="display">You’re all caught up</h1>
            <p>{stale || 'No reviews waiting for you, and none of your PRs are in review.'}</p>
          </div>
        </section>
      ) : (
        <Top
          title={count ? `${count}${data.more ? '+' : ''} ${count === 1 && !data.more ? 'PR needs' : 'PRs need'} your attention` : 'You’re all caught up'}
          detail={
            stale ||
            (late ? (
              <>
                <b>
                  {late} {late === 1 ? 'is' : 'are'} late.
                </b>{' '}
                Waiting for more than 3 days.
              </>
            ) : count ? (
              'Nothing is late.'
            ) : (
              'Nothing needs your attention.'
            ))
          }
          busy={busy}
          onRefresh={refresh}
        />
      )}
      {data.ssoOrgs.length > 0 && (
        <p className="ov-sso">
          PRs from{' '}
          {data.ssoOrgs.join(', ')} are hidden. Run <code>gh auth refresh</code> in a terminal and pass its single sign-on.
        </p>
      )}
      {!nothing && (
        <>
          <section className="ov-group">
            <GroupTitle title="Waiting for your review" count={data.reviews.length} />
            {data.reviews.length > 0 ? (
              <ul className="ov-rows">
                {data.reviews.map((pr) => (
                  <Row key={keyOf(pr)} pr={pr} now={now} onOpen={onOpen} author={displayName(pr.author)} />
                ))}
              </ul>
            ) : (
              <NoneHere title="No reviews waiting" detail="New requests show up here." />
            )}
          </section>
          <section className="ov-group">
            <GroupTitle title="Your PRs" count={mine.filter(needsMove).length} />
            {mine.length > 0 ? (
              <ul className="ov-rows">
                {mine.map((pr) => (
                  <Row key={keyOf(pr)} pr={pr} now={now} onOpen={onOpen} quiet={!needsMove(pr)} />
                ))}
              </ul>
            ) : (
              <NoneHere title="None of your PRs are in review" detail="They show up here once they’re out of draft." />
            )}
          </section>
        </>
      )}
      {drafts.length > 0 && (
        <details className="ov-group ov-drafts">
          <summary>
            <GroupTitle title="Drafts" count={drafts.length} quiet />
            <ChevronDown size={16} />
          </summary>
          <ul className="ov-rows">
            {drafts.slice(0, MAX_DRAFTS).map((pr) => (
              <Row key={keyOf(pr)} pr={pr} now={now} onOpen={onOpen} draft />
            ))}
            {drafts.length > MAX_DRAFTS && <More href={pulls('author:@me draft:true')}>{drafts.length - MAX_DRAFTS} more drafts</More>}
          </ul>
        </details>
      )}
    </div>
  );
}

const SIGN_IN = (
  <>
    <CommandBlock command="gh auth login" />
    <p>It asks a few questions and opens GitHub in your browser.</p>
  </>
);

/** Something has to be installed or signed in before the PRs can be read. Quacksteps never installs it for you. */
function SetUp({
  problem,
  busy,
  onRetry,
  onTurnOff,
  recent,
}: {
  problem: Exclude<PrListProblem, 'unreadable'>;
  busy: boolean;
  onRetry: () => void;
  onTurnOff: () => void;
  recent: ReactNode;
}) {
  const screens: Record<typeof problem, { title: string; detail: ReactNode; steps: ReactNode }> = {
    offline: {
      title: 'Connect to see your PRs',
      detail: 'Quacksteps gets them through its companion, which isn’t running on this computer.',
      steps: (
        <>
          <h2>1. Run this in a terminal</h2>
          <CommandBlock command={INSTALL_COMMAND} />
          <p>Safe to run again if you’ve installed it before.</p>
          <h2>2. Restart your browser</h2>
          <p>After that, the companion starts on its own.</p>
        </>
      ),
    },
    companion_old: {
      title: 'Update to see your PRs',
      detail: 'The companion on this computer is from an earlier version of Quacksteps.',
      steps: (
        <>
          <h2>Run this in a terminal</h2>
          <CommandBlock command={INSTALL_COMMAND} />
        </>
      ),
    },
    gh_missing: {
      title: 'One more thing to install',
      detail: (
        <>
          Your PRs come from <code>gh</code>, GitHub’s own command-line tool. You can already ask about code without it.
        </>
      ),
      steps: (
        <>
          <h2>1. Install it</h2>
          {IS_MAC && <CommandBlock command="brew install gh" />}
          <p>
            {IS_MAC && 'No Homebrew? '}
            <a href={IS_MAC ? 'https://cli.github.com' : 'https://github.com/cli/cli#installation'} target="_blank" rel="noreferrer">
              {IS_MAC ? 'See other ways to install' : 'See how to install it'}
            </a>
          </p>
          <h2>2. Sign in to GitHub</h2>
          {SIGN_IN}
        </>
      ),
    },
    gh_signed_out: {
      title: 'Sign in to see your PRs',
      detail: (
        <>
          <code>gh</code>, GitHub’s command-line tool, isn’t signed in yet.
        </>
      ),
      steps: (
        <>
          <h2>Run this in a terminal</h2>
          {SIGN_IN}
        </>
      ),
    },
  };
  const { title, detail, steps } = screens[problem];
  return (
    <div className="overview">
      <Top title={title} detail={detail} />
      <div className="ov-setup">{steps}</div>
      <div className="ov-actions">
        <button type="button" className="primary block" disabled={busy} onClick={onRetry}>
          {busy ? 'Checking…' : 'Check again'}
        </button>
        <p>Also checks on its own every few seconds.</p>
        <button type="button" className="link ov-off" onClick={onTurnOff}>
          Turn this list off
        </button>
      </div>
      {recent}
    </div>
  );
}

const keyOf = (pr: OverviewPr) => `${pr.owner}/${pr.repo}#${pr.number}`;

function Top({ title, detail, busy, onRefresh }: { title: string; detail: ReactNode; busy?: boolean; onRefresh?: () => void }) {
  return (
    <section className="ov-top">
      <div role="status">
        <h1 className="display">{title}</h1>
        <p>{detail}</p>
      </div>
      {onRefresh && <Refresh busy={busy} onRefresh={onRefresh} />}
    </section>
  );
}

function Refresh({ busy, onRefresh }: { busy?: boolean; onRefresh: () => void }) {
  return (
    <button type="button" className={`ghost ov-refresh${busy ? ' busy' : ''}`} aria-label="Check GitHub again" title="Check GitHub again" disabled={busy} onClick={onRefresh}>
      <Retry size={16} />
    </button>
  );
}

/** The yellow count is how many need attention. A quiet one needs nothing. */
function GroupTitle({ title, count, quiet }: { title: string; count: number; quiet?: boolean }) {
  return (
    <h2 className="ov-title">
      {title} {count > 0 && <span className={quiet ? 'quiet' : undefined}>{count}</span>}
    </h2>
  );
}

/** One list is empty while the other isn't. */
function NoneHere({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="ov-none">
      <svg width="36" height="36" viewBox="0 0 36 36" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="4" width="32" height="12" rx="4" fill="#ffcc33" />
        <rect x="2" y="20" width="32" height="12" rx="4" fill="#ff980f" />
        <path d="M6.5 10.2l2 2 3.5-4M6.5 26.2l2 2 3.5-4" stroke="#1c222e" strokeWidth="2" />
        <path d="M17 10h11M17 26h8" stroke="#1c222e" strokeOpacity=".45" strokeWidth="3" />
      </svg>
      <div>
        <b>{title}</b>
        <span>{detail}</span>
      </div>
    </div>
  );
}

/** Both lists are empty: three ticked cards. */
function DoneArt() {
  const cards = [
    { y: 12, fill: '#ffcc33', line: 58 },
    { y: 48, fill: '#ff980f', line: 42 },
    { y: 84, fill: '#ffcc33', line: 50 },
  ];
  return (
    <svg width="200" height="124" viewBox="0 0 200 124" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="30" cy="34" r="4" fill="#ffcc33" />
      <circle cx="178" cy="92" r="4.5" fill="#ffcc33" />
      <circle cx="170" cy="28" r="3" fill="#0099e5" />
      <circle cx="24" cy="96" r="3" fill="#0099e5" />
      <path d="M34 8l5 7M166 6l-4 8M188 58h-8M12 64h8" stroke="#ff980f" strokeWidth="3" />
      {cards.map(({ y, fill, line }) => (
        <g key={y}>
          <rect x="46" y={y} width="108" height="28" rx="7" fill={fill} />
          <circle cx="62" cy={y + 14} r="7" fill="#1c222e" />
          <path d={`M58.8 ${y + 14.2}l2.3 2.3 4.2-4.6`} stroke="#ffcc33" strokeWidth="2" />
          <path d={`M78 ${y + 14}h${line}`} stroke="#1c222e" strokeOpacity=".45" strokeWidth="5" />
        </g>
      ))}
    </svg>
  );
}

function PrLink({ pr, onOpen, children, ...rest }: { pr: OverviewPr; onOpen: (url: string) => void; children: ReactNode; className?: string; 'aria-label'?: string }) {
  // After a review, only what is new since then.
  const url = `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}${pr.since?.range ? `/files/${pr.since.range.join('..')}` : ''}`;
  // A plain click opens the PR in this panel's own tab, so the panel follows it.
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(url);
  };
  return (
    <a href={url} target="_blank" rel="noreferrer" onClick={open} {...rest}>
      {children}
    </a>
  );
}

function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <a className="ov-more" href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    </li>
  );
}

interface Tag {
  text: string;
  tone?: 'good' | 'robot' | 'warn' | 'bad' | 'new';
  icon?: ReactNode;
  /** Read out instead of the text, where the text alone isn't clear. */
  spoken?: string;
}

/** Who said what, then what is still open. A robot icon marks every AI reviewer, whichever one it is. */
function tagsOf(pr: OverviewPr & { state?: OwnOverviewPr['state'] }): Tag[] {
  const by = (logins: string[], text: string, tone: Tag['tone'], robotTone: Tag['tone']) =>
    logins.map((login): Tag => {
      const robot = isRobot(login);
      const words = `${text} by ${displayName(login)}`;
      return { text: words, tone: robot ? robotTone : tone, ...(robot && { icon: <Robot size={13} />, spoken: `${words}, an AI reviewer` }) };
    });
  const tags = [...by(pr.changesRequestedBy, 'Changes requested', 'warn', 'warn'), ...by(pr.approvedBy, 'Approved', 'good', 'robot')];
  if (pr.since) {
    const { commits, atLeast, verdict } = pr.since;
    const text = commits ? `${commits}${atLeast ? '+' : ''} new ${commits === 1 && !atLeast ? 'commit' : 'commits'}` : 'Asked again';
    const yours: Tag[] = verdict ? [verdict === 'approved' ? { text: 'Approved by you', tone: 'good' } : { text: 'Changes requested by you', tone: 'warn' }] : [];
    tags.unshift({ text, tone: 'new', spoken: commits ? `${text} since your review` : 'Asked for your review again', ...(commits && { icon: <Commit size={13} /> }) }, ...yours);
  }
  if (pr.state === 'waiting') tags.push({ text: 'Waiting for review' });
  if (pr.checksFailing) tags.push({ text: 'Checks failing', tone: 'bad' });
  if (pr.unresolved) tags.push({ text: `${pr.unresolved} unresolved`, spoken: `${pr.unresolved} unresolved ${pr.unresolved === 1 ? 'thread' : 'threads'}` });
  if (pr.stack) tags.push({ text: `${pr.stack.position}/${pr.stack.size}`, icon: <Stack size={13} />, spoken: `Number ${pr.stack.position} in a stack of ${pr.stack.size}` });
  return tags;
}

function Row({
  pr,
  now,
  onOpen,
  author,
  quiet,
  draft,
}: {
  pr: OverviewPr;
  now: number;
  onOpen: (url: string) => void;
  /** Left out on the person's own PRs. */
  author?: string;
  /** Listed, but not one of the PRs that need attention. */
  quiet?: boolean;
  /** Listed under Drafts: no tiles, since its age says nothing about waiting. */
  draft?: boolean;
}) {
  const age = ageOf(countsFrom(pr), now);
  const when = `${pr.since?.firstAt ? 'Changed' : pr.requestedAt ? 'Review requested' : 'Opened'} ${age.words} ago`;
  const late = !quiet && !draft && isLate(pr, now);
  const where = `${pr.owner}/${pr.repo}${author ? ` · ${author}` : ''}`;
  const tags = tagsOf(pr);
  const spoken = [pr.title, where, ...tags.map((t) => t.spoken ?? t.text), draft ? 'Draft' : `${when}${late ? ', late' : ''}`];
  return (
    <li>
      <PrLink pr={pr} onOpen={onOpen} className="ov-row" aria-label={spoken.join('. ')}>
        <span className="ov-text">
          <b title={pr.title}>{pr.title}</b>
          <span>{where}</span>
        </span>
        {!draft && <Tiles text={age.tiles} late={late} title={when} />}
        {tags.length > 0 && (
          <span className="ov-tags">
            {tags.map((t) => (
              <span key={t.text} className={t.tone} title={t.spoken}>
                {t.icon}
                {t.text}
              </span>
            ))}
          </span>
        )}
      </PrLink>
    </li>
  );
}

function Tiles({ text, late, title }: { text: string; late?: boolean; title?: string }) {
  return (
    <span className={`ov-tiles${late ? ' late' : ''}`} aria-hidden="true" title={title}>
      {[...text].map((c, i) => (
        <span key={i}>{c}</span>
      ))}
    </span>
  );
}

/** Whether the home screen lists PRs, and whose. New organisations are included until they are switched off. */
export function HomeSettings() {
  const list = usePrListSwitch();
  const [known, setKnown] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [state, setState] = useState<PrListState | null>(null);
  useEffect(() => {
    const read = () => {
      browser.storage.local.get(KNOWN_ORGS_KEY).then((r) => setKnown((r[KNOWN_ORGS_KEY] as string[] | undefined) ?? []));
      browser.storage.session.get(PR_LIST_STATE_KEY).then((r) => setState((r[PR_LIST_STATE_KEY] as PrListState | undefined) ?? null));
    };
    read();
    browser.storage.local.get(HIDDEN_ORGS_KEY).then((r) => setHidden((r[HIDDEN_ORGS_KEY] as string[] | undefined) ?? []));
    // Switching one on reads GitHub again, and its numbers follow.
    browser.storage.session.onChanged.addListener(read);
    return () => browser.storage.session.onChanged.removeListener(read);
  }, []);
  const toggle = (org: string) => {
    const next = hidden.includes(org) ? hidden.filter((o) => o !== org) : [...hidden, org];
    setHidden(next);
    browser.storage.local.set({ [HIDDEN_ORGS_KEY]: next });
  };
  if (!list.loaded) return null;

  const data = state?.data;
  const detail = (org: string) => {
    if (hidden.includes(org)) return 'Not on your home screen';
    if (data?.ssoOrgs.includes(org)) return 'Hidden until gh passes single sign-on';
    if (!data) return 'On your home screen';
    const open = data.owners.find((o) => o.name === org)?.open ?? 0;
    const need = attentionCount(data, org);
    if (!open) return 'No open PRs';
    return `${open} open ${open === 1 ? 'PR' : 'PRs'}, ${need ? `${need} ${need === 1 ? 'needs' : 'need'} you` : 'none need you'}`;
  };
  return (
    <section className="settings-section" aria-labelledby="set-orgs">
      <h2 id="set-orgs">On your home screen</h2>
      <div className="org-list home-switch">
        <span className="org-name">
          <b id="set-list">PRs that need you</b>
          <span>
            {list.on ? (
              <>
                Read through <code>gh</code> each time you open your home screen.
              </>
            ) : (
              PR_LIST_DETAIL
            )}
          </span>
        </span>
        <button type="button" role="switch" className="switch" aria-checked={list.on} aria-labelledby="set-list" onClick={() => list.set(!list.on)} />
      </div>
      {/* With one organisation there is nothing to choose. */}
      {list.on && known.length > 1 && (
        <>
          <h3>From these organisations</h3>
          <ul className="org-list">
            {known.map((org) => {
              const on = !hidden.includes(org);
              return (
                <li key={org} className={on ? '' : 'off'}>
                  <span className="org-initial" style={{ background: ORG_COLORS[hash(org) % ORG_COLORS.length] }} aria-hidden="true">
                    {org[0].toUpperCase()}
                  </span>
                  <span className="org-name">
                    <b>{org}</b>
                    <span>{detail(org)}</span>
                  </span>
                  <button type="button" role="switch" className="switch" aria-checked={on} aria-label={`Show ${org} on the home screen`} onClick={() => toggle(org)} />
                </li>
              );
            })}
          </ul>
          {known.every((o) => hidden.includes(o)) && <p className="workspace-msg err">Everything is off, so your list stays empty.</p>}
        </>
      )}
    </section>
  );
}

const ORG_COLORS = ['#2f6fde', '#0f8577', '#7a4fd6', '#b3452c', '#8a6100'];
const hash = (s: string) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
