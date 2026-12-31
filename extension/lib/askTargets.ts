// Finds the files and comments on a PR page that get their own Ask Quacksteps
// button, in GitHub's classic pages and in the new React ones. Everything is
// read from what GitHub has already put on the page.
import type { CodeSelection, CommentText } from '@quacksteps/shared';
import { type Lines, parseLines } from './commentLines';
import { fileAnchorFor, filePathFor } from './github';

export interface AskTarget {
  kind: 'file' | 'comment';
  /** The file or thread element, which gets one button at most. */
  owner: Element;
  /** Puts the button in GitHub's own row of actions. */
  place: (button: HTMLElement) => void;
  /** Reads the target when the button is clicked, so late edits and replies are included. */
  read: () => CodeSelection | null;
}

const MAX_REPLIES = 50;
const BODY = '.comment-body, .markdown-body';
const GENERAL_ID = /^(issuecomment|pullrequestreview)-\d+$/;
const THREADS = '.js-resolvable-timeline-thread-container, .review-thread-component, [data-marker-id]:has([data-testid="review-thread"])';

const leafText = (root: Element, text: string, outside?: string) =>
  [...root.querySelectorAll('span, div')].some(
    (el) => !el.childElementCount && el.textContent?.trim() === text && !(outside && el.closest(outside)),
  );

/* Files */

function fileTargets(): AskTarget[] {
  const targets: AskTarget[] = [];
  for (const header of document.querySelectorAll('.file-header[data-path], .file-header[data-anchor]')) {
    const actions = header.querySelector('.file-actions > .d-flex') ?? header.querySelector('.file-actions');
    if (!actions) continue;
    const file = header.closest('[id^="diff-"]') ?? header;
    targets.push({ kind: 'file', owner: header, place: (b) => actions.prepend(b), read: () => readFile(file, header) });
  }
  for (const link of document.querySelectorAll('h3 a[href^="#diff-"]')) {
    const heading = link.closest('h3')!;
    const header = heading.closest('[class*="diff-file-header"]') ?? heading.parentElement?.parentElement;
    const actions = header?.lastElementChild;
    if (!header || !actions || actions.contains(heading) || header.closest('.file-header')) continue;
    const file = header.closest('[id^="diff-"]') ?? header.closest('[role="region"]') ?? header;
    // After the "+3 −1" counts, before Viewed and the menu.
    targets.push({ kind: 'file', owner: header, place: (b) => actions.insertBefore(b, actions.children[1] ?? null), read: () => readFile(file, header) });
  }
  return targets;
}

function readFile(file: Element, header: Element): CodeSelection | null {
  const fileAnchor = anchorIn(header) ?? fileAnchorFor(file);
  const path = header.getAttribute('data-path') ?? filePathFor(header);
  if (!path && !fileAnchor) return null;
  return { path, fileAnchor, side: isDeleted(file, header) ? 'old' : 'new', wholeFile: true };
}

function anchorIn(header: Element): string | undefined {
  const value = header.getAttribute('data-anchor') ?? header.querySelector('a[href^="#diff-"]')?.getAttribute('href');
  return value?.match(/^#?diff-([0-9a-f]{64})/)?.[1];
}

/** Only labels the chip: the companion checks with git whether the file is gone. */
function isDeleted(file: Element, header: Element): boolean {
  const flag = header.getAttribute('data-file-deleted');
  if (flag) return flag === 'true';
  const anchors = [...file.querySelectorAll('[data-line-anchor]')].map((el) => el.getAttribute('data-line-anchor') ?? '');
  return anchors.some((a) => /L\d+$/.test(a)) && !anchors.some((a) => /R\d+$/.test(a));
}

/* Comments */

const bodyOf = (comment: Element) => comment.querySelector<HTMLElement>(BODY);

function threadComments(thread: Element): Element[] {
  const marked = [...thread.querySelectorAll('[data-marker-navigation-comment-id]')];
  const comments = marked.length ? marked : [...thread.querySelectorAll('.timeline-comment-group')];
  return comments.filter(bodyOf);
}

function commentTargets(): AskTarget[] {
  const targets: AskTarget[] = [];
  const threads = [...document.querySelectorAll(THREADS)].filter((t) => !t.parentElement?.closest(THREADS));
  for (const thread of threads) {
    const comments = threadComments(thread);
    if (!comments.length || isResolved(thread)) continue;
    const place = placeInThread(thread, comments[0]);
    if (place) targets.push({ kind: 'comment', owner: thread, place, read: () => readThread(thread) });
  }
  for (const comment of document.querySelectorAll('[id^="issuecomment-"], [id^="pullrequestreview-"]')) {
    if (!GENERAL_ID.test(comment.id) || comment.closest(THREADS)) continue;
    const body = bodyOf(comment);
    // A review without a summary only wraps its threads, and a wrapper can repeat the comment's id.
    if (!body?.textContent?.trim() || body.closest(THREADS) || body.closest(`[id="${comment.id}"]`) !== comment) continue;
    const place = placeInComment(comment, body);
    if (place) targets.push({ kind: 'comment', owner: comment, place, read: () => readGeneral(comment) });
  }
  return targets;
}

function isResolved(thread: Element): boolean {
  const flag = thread.getAttribute('data-resolved');
  return flag ? flag === 'true' : leafText(thread, 'Resolved', '[data-testid="review-thread"]');
}

function placeInThread(thread: Element, first: Element): AskTarget['place'] | null {
  // New pages: the thread's own header, left of Resolve.
  const list = thread.querySelector('[data-testid="review-thread"]');
  if (list) {
    const header = [...thread.querySelectorAll('h2')].find((h) => !list.contains(h))?.parentElement ?? list.parentElement?.firstElementChild;
    if (header && !header.contains(list)) return (b) => header.insertBefore(b, header.lastElementChild);
  }
  return placeInComment(first, bodyOf(first)!);
}

function placeInComment(comment: Element, body: Element): AskTarget['place'] | null {
  const actions = comment.querySelector('.timeline-comment-actions');
  if (actions) return (b) => actions.prepend(b);
  // New pages: left of the comment's menu button, the last one before its text.
  const menu = [...comment.querySelectorAll('button[aria-haspopup]')].findLast(
    (el) => el.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING && !body.contains(el),
  );
  return menu ? (b) => menu.before(b) : null;
}

/** The first link before the text that is named after an account; avatars have no text. */
function authorOf(comment: Element, body: Element): string {
  const known = comment.querySelector('a.author, [data-testid="author-link"]');
  const link =
    known && !body.contains(known)
      ? known
      : [...comment.querySelectorAll('a[href]')].find(
          (a) => !body.contains(a) && a.textContent?.trim() && /^(https:\/\/github\.com)?\/(apps\/)?[A-Za-z0-9-]+(\[bot\])?$/.test(a.getAttribute('href')!),
        );
  return link?.textContent?.trim() ?? '';
}

function textOf(comment: Element, max: number): CommentText | null {
  const body = bodyOf(comment);
  const text = body?.innerText.trim();
  return body && text ? { author: authorOf(comment, body), body: text.slice(0, max) } : null;
}

function readThread(thread: Element): CodeSelection | null {
  const elements = threadComments(thread);
  const [first, ...replies] = elements.map((c, i) => textOf(c, i ? 4000 : 10_000)).filter((c): c is CommentText => !!c);
  if (!first) return null;
  const number = elements[0].id.match(/r(\d+)$/)?.[1];
  return {
    ...readPlace(thread),
    comment: { ...first, ...(number && { id: `discussion_r${number}` }), replies: replies.slice(-MAX_REPLIES) },
  };
}

function readGeneral(comment: Element): CodeSelection | null {
  const text = textOf(comment, 10_000);
  return text && { comment: { ...text, id: comment.id, replies: [] } };
}

/** The file and lines a thread was left on. An outdated thread's lines no longer match the code, so only the file is kept. */
function readPlace(thread: Element): CodeSelection {
  const link = thread.querySelector('a.text-mono, summary a[href*="#diff-"]');
  const inFile = thread.closest('[id^="diff-"]') ?? thread.closest('[role="region"]');
  const path = link?.textContent?.trim() || (inFile ? filePathFor(thread) : undefined);
  const fileAnchor = link?.getAttribute('href')?.match(/#diff-([0-9a-f]{64})/)?.[1] ?? fileAnchorFor(thread) ?? (inFile ? anchorIn(inFile) : undefined);
  const place: CodeSelection = { ...(path && { path }), ...(fileAnchor && { fileAnchor }) };
  if (leafText(thread, 'Outdated', BODY)) return place;
  const heading = [...thread.querySelectorAll('h2')].find((h) => !h.closest(BODY))?.textContent;
  const start = thread.querySelector('.js-multi-line-preview-start')?.textContent;
  const end = thread.querySelector('.js-multi-line-preview-end')?.textContent;
  return { ...place, ...(parseLines(heading ?? '') ?? parseLines(`${start} to ${end}`) ?? lastLineBefore(thread)) };
}

/** Classic pages: a thread sits under its line in the diff, or carries a preview that ends with it. */
function lastLineBefore(thread: Element): Lines | null {
  const numbered = (row: Element) => !!row.querySelector('[data-line-number]');
  const preview = [...thread.querySelectorAll('.blob-wrapper tr')].filter(numbered).at(-1);
  if (preview) return lineOf(preview, false);
  let row = thread.closest('tr')?.previousElementSibling;
  while (row && !numbered(row)) row = row.previousElementSibling;
  if (!row) return null;
  // In a split diff, a thread on the left half is on the old version.
  const cells = [...row.children];
  const middle = row.getBoundingClientRect().left + row.getBoundingClientRect().width / 2;
  const split = cells.length > 3;
  return lineOf(row, split && thread.getBoundingClientRect().left < middle && !!cells[0].getAttribute('data-line-number'));
}

function lineOf(row: Element, left: boolean): Lines | null {
  const cells = [...row.querySelectorAll('[data-line-number]')];
  const cell = left ? cells[0] : cells.at(-1);
  const line = Number(cell?.getAttribute('data-line-number'));
  if (!cell || !Number.isInteger(line) || line < 1) return null;
  const old = left || cell.classList.contains('blob-num-deletion');
  return { side: old ? 'old' : 'new', startLine: line, endLine: line };
}

export const findAskTargets = (): AskTarget[] => [...fileTargets(), ...commentTargets()];
