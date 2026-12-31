import type { CodeSelection } from '@quacksteps/shared';
import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createAskBadges, createFloatingButton } from '../lib/askButton';
import { findAskTargets } from '../lib/askTargets';
import {
  commentBoxFor,
  githubTheme,
  lineElementFor,
  lineNumberFor,
  openCommentFor,
  parsePrUrl,
  readBaseRef,
  readHeadRef,
  readCommentBoxSelection,
  readDiffSelection,
  readHashSelection,
  readHeadSha,
  readPrStats,
  readPrAuthor,
  readPrTitle,
  readViewerLogin,
  revealFile,
} from '../lib/github';
import type { RuntimeMessage, TabRequest } from '../lib/messages';
import type { PageContext } from '../lib/page';

/** Merges `fresh` into `known`, preserving previous values when a field is `undefined`. */
function keepKnown<T extends object>(fresh: T, known: T): T {
  const out = { ...known } as Record<string, unknown>;
  for (const [k, v] of Object.entries(fresh)) if (v !== undefined) out[k] = v;
  return out as T;
}

// Tracks PR metadata, diff selections, and theme on github.com and renders the
// "Ask Quacksteps" buttons (above picked lines, on files and on comments) in closed Shadow DOM roots.
export default defineContentScript({
  // All of github.com, because GitHub navigates to PRs without a page load.
  matches: ['https://github.com/*'],

  main(ctx) {
    let context: PageContext = { pr: null, lastSelection: null, theme: githubTheme() };
    let lastSent = '';

    const publish = () => {
      const json = JSON.stringify(context);
      if (json === lastSent) return;
      lastSent = json;
      // Fails harmlessly when the side panel is closed.
      browser.runtime.sendMessage({ kind: 'page-context', context } satisfies RuntimeMessage).catch(() => {});
    };

    const askAbout = (selection: CodeSelection | null) => {
      if (!selection) return;
      context = { ...context, lastSelection: selection };
      publish();
      browser.runtime.sendMessage({ kind: 'ask-selection', selection } satisfies RuntimeMessage).catch(() => {});
    };

    // Lines picked with the line numbers live in the URL hash. One already there
    // when the page loaded is ignored: GitHub doesn't highlight it again.
    let loadedHash: string | null = location.hash;
    const pickedLines = () => {
      if (location.hash === loadedHash) return null;
      loadedHash = null;
      return readHashSelection();
    };

    const readContext = () => {
      const pr = parsePrUrl(location.href);
      const prChanged = pr?.number !== context.pr?.number || pr?.repo !== context.pr?.repo || pr?.owner !== context.pr?.owner;
      // GitHub re-renders parts of the page as lines are picked, so a read can
      // briefly miss the title or counts; keep what this PR already showed.
      const author = readPrAuthor();
      const viewer = readViewerLogin();
      const mine = author && viewer ? author.toLowerCase() === viewer.toLowerCase() : undefined;
      const fresh = pr && { ...pr, title: readPrTitle(), baseRef: readBaseRef(), headRef: readHeadRef(), latestSha: readHeadSha(), mine, ...readPrStats() };
      context = {
        pr: fresh && context.pr && !prChanged ? keepKnown(fresh, context.pr) : fresh,
        lastSelection: (pr && pickedLines()) || (prChanged ? null : context.lastSelection),
        theme: githubTheme(),
      };
      publish();
      schedulePlace();
    };

    // Floating button, placed above (in order of preference) a text selection
    // in the diff, GitHub's open comment box, or the first of the lines picked
    // with the line numbers (kept in the URL hash).
    let textSelection: CodeSelection | null = null;
    let commentBoxes: Element[] = [];

    const sameLines = (a: CodeSelection | null, b: CodeSelection | null) =>
      !!a && !!b && a.fileAnchor === b.fileAnchor && a.side === b.side && a.startLine === b.startLine && a.endLine === b.endLine;

    const visible = (el: Element) => el.isConnected && el.getClientRects().length > 0;

    const openCommentBox = (hash: CodeSelection | null): Element | undefined => {
      const open = commentBoxes.filter(visible);
      return open.find((box) => sameLines(readCommentBoxSelection(box), hash)) ?? open[open.length - 1];
    };

    const hasTextSelection = () => {
      const sel = window.getSelection();
      return !!(textSelection && (textSelection.path || textSelection.startLine) && sel && !sel.isCollapsed && sel.rangeCount);
    };

    // Rows clicked or dragged across in the diff, by line number, so the button
    // can sit on the first selected line whatever markup GitHub uses.
    let clickedRows = new Map<number, Element>();
    const rememberRow = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      const row = target?.closest('tr, [role="row"]');
      const line = row && lineNumberFor(row);
      if (row && line) clickedRows.set(line, row);
      if (clickedRows.size > 20) clickedRows = new Map([...clickedRows].slice(-10));
    };
    ctx.addEventListener(document, 'pointerdown', rememberRow, { capture: true });
    ctx.addEventListener(document, 'pointerup', rememberRow, { capture: true });

    const lineRow = (s: CodeSelection, n: number): Element | null => {
      const line = lineElementFor(s, n);
      if (line) return line.closest('tr, [role="row"]') ?? line;
      // Clicked rows are known by number only, so another file's row must not win.
      const clicked = clickedRows.get(n);
      return clicked?.isConnected ? clicked : null;
    };

    const tableOf = (el: Element | null | undefined) => el?.closest('table, [role="grid"], [role="table"]');

    const linesLabel = (s: CodeSelection | null) =>
      s?.startLine ? `L${s.startLine}${s.endLine && s.endLine !== s.startLine ? `–${s.endLine}` : ''}` : undefined;

    const place = () => {
      if (!context.pr) return floating.hide();
      if (hasTextSelection()) {
        const range = window.getSelection()!.getRangeAt(0);
        const first = range.getClientRects()[0];
        const { right, bottom } = range.getBoundingClientRect();
        const within = tableOf(range.startContainer.parentElement);
        if (first) return floating.showAbove({ top: first.top, bottom, right, within }, linesLabel(textSelection));
      }
      const hash = pickedLines();
      const box = openCommentBox(hash);
      if (box) {
        const r = box.getBoundingClientRect();
        // Never over the comment being written: hidden once the box's top is.
        return floating.showAbove({ top: r.top, bottom: r.top, right: r.right, within: tableOf(box) }, linesLabel(readCommentBoxSelection(box) ?? hash));
      }
      const last = hash?.startLine ? lineRow(hash, hash.endLine ?? hash.startLine) : null;
      const row = (hash?.startLine && lineRow(hash, hash.startLine)) || last;
      if (row) {
        const r = row.getBoundingClientRect();
        const bottom = Math.max(r.bottom, last?.getBoundingClientRect().bottom ?? 0);
        return floating.showAbove({ top: r.top, bottom, right: r.right - 16, within: tableOf(row) }, linesLabel(hash));
      }
      floating.hide();
    };

    const floating = createFloatingButton(() => {
      const hash = pickedLines();
      const box = openCommentBox(hash);
      askAbout(hasTextSelection() ? readDiffSelection() : (box && readCommentBoxSelection(box)) ?? hash);
      floating.hide();
    });
    ctx.onInvalidated(() => floating.remove());

    // The logo on each file and comment. What it attaches is a one-off: it isn't
    // kept as the page's selection, which stands for lines picked in the diff.
    const badges = createAskBadges((target) => {
      const selection = target.read();
      if (!selection) return;
      browser.runtime.sendMessage({ kind: 'ask-selection', selection } satisfies RuntimeMessage).catch(() => {});
    });
    ctx.onInvalidated(() => badges.remove());
    const syncBadges = () => {
      if (floating.active()) badges.sync(context.pr ? findAskTargets() : [], context.theme);
      else badges.remove();
    };

    let placeFrame = 0;
    const schedulePlace = () => {
      cancelAnimationFrame(placeFrame);
      placeFrame = requestAnimationFrame(place);
    };

    const findCommentBoxes = () => {
      commentBoxes = context.pr
        ? [...document.querySelectorAll('textarea')].map(commentBoxFor).filter((box): box is Element => !!box)
        : [];
    };

    let scanTimer: number | undefined;
    const pageObserver = new MutationObserver(() => {
      if (scanTimer !== undefined) return;
      scanTimer = ctx.setTimeout(() => {
        scanTimer = undefined;
        findCommentBoxes();
        syncBadges();
        schedulePlace();
      }, 200);
    });
    pageObserver.observe(document.documentElement, { childList: true, subtree: true });
    ctx.onInvalidated(() => pageObserver.disconnect());

    readContext();
    syncBadges();
    ctx.addEventListener(window, 'hashchange', readContext);
    ctx.addEventListener(window, 'wxt:locationchange', () => {
      readContext();
      // GitHub fills the title in after navigating.
      ctx.setTimeout(() => {
        readContext();
        syncBadges();
      }, 800);
    });
    ctx.addEventListener(document, 'keydown', (e) => {
      if (e.key !== 'Escape' || !location.hash) return;
      loadedHash = location.hash;
      schedulePlace();
    });
    ctx.addEventListener(window, 'scroll', schedulePlace, { capture: true, passive: true });
    ctx.addEventListener(window, 'resize', schedulePlace);

    let selectionTimer: number | undefined;
    ctx.addEventListener(document, 'selectionchange', () => {
      clearTimeout(selectionTimer);
      selectionTimer = ctx.setTimeout(() => {
        textSelection = context.pr ? readDiffSelection() : null;
        if (textSelection) {
          context = { ...context, lastSelection: textSelection };
          publish();
        }
        schedulePlace();
      }, 150);
    });

    const themeObserver = new MutationObserver(() => {
      readContext();
      syncBadges();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode', 'data-dark-theme'] });
    ctx.onInvalidated(() => themeObserver.disconnect());

    const onMessage = (msg: TabRequest, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if (msg?.kind === 'get-context') {
        readContext();
        sendResponse(context);
      } else if (msg?.kind === 'get-selection') {
        sendResponse(readDiffSelection() ?? pickedLines() ?? context.lastSelection);
      } else if (msg?.kind === 'open-comment') {
        // The hash this sets is ours, not a pick by the user.
        sendResponse(openCommentFor(msg.selection));
        loadedHash = location.hash;
      } else if (msg?.kind === 'reveal-file') {
        revealFile(msg).then(sendResponse, () => sendResponse('not-in-diff'));
        // Answered asynchronously.
        return true;
      }
      return false;
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(onMessage));
  },
});
