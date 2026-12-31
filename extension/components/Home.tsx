import { type ReactNode, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { PR_LIST_ON_KEY } from '../lib/prList';
import { QuackstepsLogo } from './brand';

const SHORTCUT = /Mac/.test(navigator.platform) ? '⌘⇧K' : 'Ctrl+Shift+K';

/** Whether the home screen lists the PRs that need attention. Off until someone turns it on. */
export function usePrListSwitch() {
  /** Undefined until storage answers, null when they never chose. */
  const [choice, setChoice] = useState<boolean | null>();
  useEffect(() => {
    browser.storage.local.get(PR_LIST_ON_KEY).then((r) => setChoice((r[PR_LIST_ON_KEY] as boolean | undefined) ?? null));
    const onChange = (changes: Record<string, { newValue?: unknown }>) => {
      if (PR_LIST_ON_KEY in changes) setChoice((changes[PR_LIST_ON_KEY].newValue as boolean | undefined) ?? null);
    };
    browser.storage.local.onChanged.addListener(onChange);
    return () => browser.storage.local.onChanged.removeListener(onChange);
  }, []);
  return {
    loaded: choice !== undefined,
    on: choice === true,
    /** They turned it on or off, or said no thanks, so they are not asked again. */
    chosen: typeof choice === 'boolean',
    set: (on: boolean) => {
      setChoice(on);
      browser.storage.local.set({ [PR_LIST_ON_KEY]: on });
    },
  };
}

export const PR_LIST_DETAIL = (
  <>
    Lists the reviews waiting for you and where your own PRs stand. Needs <code>gh</code>, GitHub’s command-line tool, installed and signed in on your computer.
  </>
);

/** The home screen without the PR list: how to ask, then the offer to turn the list on. */
export function HomeIntro({ onFindPr, recent, invite }: { onFindPr: () => void; recent: ReactNode; invite: { onTurnOn: () => void; onDismiss: () => void } | null }) {
  return (
    <div className="home">
      <section className="home-ask">
        <div>
          <h1 className="display">Open a PR and ask about it</h1>
          <p>Your agent reads the whole repo, not just the diff. Select lines first to ask about those.</p>
        </div>
        <AskPicture />
        <button type="button" className="primary block" onClick={onFindPr}>
          Find a PR on GitHub
        </button>
      </section>
      {recent}
      {invite && (
        <section className="home-invite" aria-labelledby="invite-h">
          <span className="ov-tiles" aria-hidden="true">
            <span>0</span>
            <span>5</span>
            <span>H</span>
          </span>
          <div>
            <h2 id="invite-h">See which PRs need you</h2>
            <p>{PR_LIST_DETAIL}</p>
            <div className="row">
              <button type="button" className="secondary" onClick={invite.onTurnOn}>
                Turn on
              </button>
              <button type="button" className="ghost" onClick={invite.onDismiss}>
                No thanks
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

const LINES = [
  { n: 38, code: 'async function deleteInvoice(id) {' },
  { n: 39, code: '  const inv = await find(id)', selected: true },
  { n: 40, code: '  return softDelete(inv)', selected: true },
  { n: 41, code: '}' },
];

/** Selected lines, the button that appears on them, and a question. The text beside it says the same. */
function AskPicture() {
  return (
    <div className="ask-picture" aria-hidden="true">
      <div className="ask-picture-diff">
        <span>src/billing/invoices.ts</span>
        {LINES.map(({ n, code, selected }) => (
          <span key={n} className={selected ? 'selected' : undefined}>
            <i>{n}</i>
            {code}
          </span>
        ))}
      </div>
      <span className="ask-picture-button">
        <span className="ask-badge">
          <QuackstepsLogo size={10} onDark />
        </span>
        Ask Quacksteps
        <kbd>{SHORTCUT}</kbd>
      </span>
      <span className="ask-picture-question">Does anything still need a deleted invoice?</span>
    </div>
  );
}

/** The same instruction, condensed, above the PR list. */
export function AskTip() {
  return (
    <section className="ask-tip">
      <span className="ask-tip-art" aria-hidden="true">
        <span>
          <i style={{ width: '70%' }} />
          <i className="selected" style={{ width: '84%' }} />
          <i className="selected" style={{ width: '58%' }} />
          <i style={{ width: '30%' }} />
        </span>
        <span className="ask-badge">
          <QuackstepsLogo size={13} onDark />
        </span>
      </span>
      <div>
        <h2>Open a PR and ask about it</h2>
        <p>
          Or select lines and press <kbd>{SHORTCUT}</kbd>
        </p>
      </div>
    </section>
  );
}
