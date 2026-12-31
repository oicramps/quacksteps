// Quacksteps's UI inside GitHub's page: a floating "Ask Quacksteps" button above the
// selected diff lines, and a small one on each file and comment. They live in shadow
// roots so GitHub's styles don't reach them.
import logo from '../assets/brand/quacksteps-logo-on-dark.svg?raw';
import type { AskTarget } from './askTargets';

const SHORTCUT = /Mac/.test(navigator.platform) ? '⌘⇧K' : 'Ctrl+Shift+K';

const ICON = `<span class="badge">${logo.replace(/\s(role|aria-label)="[^"]*"/g, '').replace('<svg', '<svg aria-hidden="true" width="15" height="10"')}</span>`;

// The logo sits on an ink circle because the footprint would vanish into a yellow fill. Same in light and dark.
const STYLE = `
  :host { all: initial; }
  button {
    display: flex; align-items: center; gap: 8px; box-sizing: border-box;
    height: 30px; margin: 0; padding: 0 6px 0 4px; border: 1px solid #d4a72c; border-radius: 6px;
    font: 700 12px/20px -apple-system, system-ui, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
    color: #1c222e; background: #f2c94c; cursor: pointer; white-space: nowrap;
    box-shadow: 0 4px 8px rgb(0 0 0 / 20%);
  }
  button:hover { filter: brightness(1.04); }
  button:focus-visible { outline: none; box-shadow: 0 4px 8px rgb(0 0 0 / 20%), 0 0 0 2px #0099e5; }
  .badge {
    display: flex; align-items: center; justify-content: center; flex: none;
    width: 24px; height: 24px; border-radius: 999px; background: #1c222e;
  }
  .badge svg { display: block; }
  kbd {
    display: block; height: 18px; padding: 0 5px; border: 0; border-radius: 4px;
    font: 700 11px/18px -apple-system, system-ui, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
    color: inherit; background: rgb(28 34 46 / 12%);
  }
`;

export interface FloatingAnchor {
  /** What the button belongs to, in viewport coordinates. */
  top: number;
  bottom: number;
  right: number;
  /** The diff table around it. GitHub's sticky headers cover its rows as they scroll. */
  within?: Element | null;
}

export interface FloatingButton {
  /** Just above the anchor, or at its first uncovered part when GitHub's headers hide its top. */
  showAbove(anchor: FloatingAnchor, lines?: string): void;
  hide(): void;
  /** False once another copy of Quacksteps, such as a dev build, has taken over this page. */
  active(): boolean;
  remove(): void;
}

const FLOATING_TAG = 'quack-ask';
const MARGIN = 8;

export function createFloatingButton(onAsk: () => void): FloatingButton {
  const host = document.createElement(FLOATING_TAG);
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${STYLE}</style><button type="button" title="Ask Quacksteps about the selected lines (${SHORTCUT})">${ICON}<span>Ask Quacksteps</span><kbd>${SHORTCUT}</kbd></button>`;
  const button = root.querySelector('button')!;
  // Keep the diff's text selection when the button is pressed.
  host.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onAsk();
  });
  host.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 2147483646; display: none;';
  // documentElement rather than body: GitHub swaps <body> when it navigates.
  document.documentElement.append(host);
  // With two copies installed, the last one to load keeps the page, so buttons never double up.
  const dropOthers = () => {
    for (const el of document.querySelectorAll(FLOATING_TAG)) if (el !== host) el.remove();
  };
  dropOthers();

  /** Whether the page shows something other than the diff at this point, such as a sticky header. */
  const covered = (within: Element, x: number, y: number) => {
    const el = document.elementsFromPoint(x, y).find((e) => e !== host);
    return !!el && !within.contains(el);
  };

  return {
    showAbove({ top, bottom, right, within }, lines) {
      if (!host.isConnected) return;
      dropOthers();
      button.title = lines ? `Ask Quacksteps about ${lines} (${SHORTCUT})` : `Ask Quacksteps (${SHORTCUT})`;
      host.style.display = 'block';
      const { width, height } = host.getBoundingClientRect();
      const x = Math.max(MARGIN, Math.min(right - width, window.innerWidth - width - MARGIN));
      let y = top - height - 4;
      // Slides down along the anchor, out from under anything that covers it.
      if (within) {
        y = Math.max(y, 0);
        while (y <= bottom - height && covered(within, x + width / 2, y)) y += 4;
      }
      const offAnchor = !!within && y > top && y > bottom - height;
      if (offAnchor || y + height < 0 || y > window.innerHeight) {
        host.style.display = 'none';
        return;
      }
      host.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    },
    hide() {
      host.style.display = 'none';
    },
    active: () => host.isConnected,
    remove() {
      host.remove();
    },
  };
}

const BADGE_STYLE = `
  :host { all: initial; position: relative; display: inline-block; flex: none; width: 26px; height: 26px; margin: 0 8px; vertical-align: middle; }
  /* Opens to the left over its neighbours, so nothing in GitHub's row moves. */
  button {
    position: absolute; top: 0; right: 0; z-index: 1; display: flex; align-items: center; box-sizing: border-box;
    height: 26px; margin: 0; padding: 2px; border: 1px solid #1c222e; border-radius: 999px;
    font: 700 12px/20px -apple-system, system-ui, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif;
    color: #1c222e; background: #1c222e; cursor: pointer; white-space: nowrap;
    transition: background-color 120ms ease-out;
  }
  .badge { display: flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px; border-radius: 999px; background: #1c222e; }
  .badge svg { display: block; width: 16px; height: auto; }
  .label { max-width: 0; overflow: hidden; transition: max-width 160ms ease-out, padding 160ms ease-out; }
  button:hover, button:focus-visible { border-color: #d4a72c; background: #f2c94c; }
  button:hover .label, button:focus-visible .label { max-width: 120px; padding: 0 6px; }
  button:focus-visible { outline: 2px solid #0099e5; outline-offset: 2px; }
  :host([data-theme='dark']) button:not(:hover, :focus-visible) { border-color: rgb(255 255 255 / 25%); }
  @media (prefers-reduced-motion: reduce) { button, .label { transition: none; } }
`;

const BADGE_TAG = 'quack-ask-badge';

/** The logo that opens into "Ask Quacksteps" when it is pointed at or focused. */
function createBadge(kind: 'file' | 'comment', onAsk: () => void): HTMLElement {
  const host = document.createElement(BADGE_TAG);
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${BADGE_STYLE}</style><button type="button" aria-label="Ask Quacksteps about this ${kind}">${ICON}<span class="label" aria-hidden="true">Ask Quacksteps</span></button>`;
  // Keep a text selection in the diff, and GitHub's own row handlers out of it.
  host.addEventListener('mousedown', (e) => e.preventDefault());
  root.querySelector('button')!.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onAsk();
  });
  return host;
}

export interface AskBadges {
  /** Adds missing buttons and removes those whose file or comment no longer gets one. */
  sync(targets: AskTarget[], theme: 'light' | 'dark'): void;
  remove(): void;
}

export function createAskBadges(onAsk: (target: AskTarget) => void): AskBadges {
  let badges = new Map<Element, { host: HTMLElement; target: AskTarget }>();
  return {
    sync(targets, theme) {
      const next: typeof badges = new Map();
      for (const target of targets) {
        const known = badges.get(target.owner);
        const entry = known ?? { host: createBadge(target.kind, () => onAsk(entry.target)), target };
        entry.target = target;
        if (entry.host.dataset.theme !== theme) entry.host.dataset.theme = theme;
        if (!target.owner.contains(entry.host)) target.place(entry.host);
        next.set(target.owner, entry);
      }
      badges = next;
      const live = new Set<Element>([...next.values()].map((b) => b.host));
      // Also clears copies GitHub restores with a cached page, which no longer work.
      for (const el of document.querySelectorAll(BADGE_TAG)) if (!live.has(el)) el.remove();
    },
    remove() {
      for (const { host } of badges.values()) host.remove();
      badges.clear();
    },
  };
}
