import type { CodeSelection, PrRef } from '@quacksteps/shared';
import type { PrStats } from './page';

export const isGitHub = (url: string | undefined) => !!url && /^https:\/\/github\.com(\/|$)/.test(url);

/** Reads owner, repo, PR number and, when the URL pins one, the viewed head commit. */
export function parsePrUrl(url: string): PrRef | null {
  const { pathname } = new URL(url);
  const m = pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/([^/]+)(?:\/([0-9a-f]{7,40})(?:\.\.([0-9a-f]{7,40}))?)?)?/);
  if (!m) return null;
  const [, owner, repo, number, , sha1, sha2] = m;
  return { owner, repo, number: Number(number), headSha: sha2 ?? sha1 };
}

export function readPrTitle(): string | undefined {
  const el = document.querySelector('.js-issue-title, [data-testid="issue-title"], bdi.markdown-title');
  const fromDom = el?.textContent?.trim();
  if (fromDom) return fromDom;
  // "Title by author · Pull Request #14 · owner/repo · GitHub"
  const fromTitle = document.title.split(' · Pull Request #')[0]?.replace(/ by [^ ]+$/, '').trim();
  return fromTitle || undefined;
}

/** The PR author's login, from the page title ("Title by author · Pull Request #14 · …") or the header. */
export function readPrAuthor(): string | undefined {
  const fromTitle = document.title.split(' · Pull Request #')[0]?.match(/ by ([A-Za-z0-9-]+(?:\[bot\])?)$/)?.[1];
  const fromDom = document.querySelector('.gh-header-meta .author, [data-testid="author-link"]')?.textContent?.trim();
  const login = fromTitle ?? fromDom;
  return login && /^[A-Za-z0-9-]+(\[bot\])?$/.test(login) ? login : undefined;
}

/** The signed-in GitHub user, from the meta tag GitHub puts on every page. */
export function readViewerLogin(): string | undefined {
  const login = document.querySelector<HTMLMetaElement>('meta[name="user-login"]')?.content.trim();
  return login || undefined;
}

export function readBaseRef(): string | undefined {
  return readRef('.base-ref, [class*="BaseRef"] a, .commit-ref.base-ref');
}

export function readHeadRef(): string | undefined {
  return readRef('.head-ref, [class*="HeadRef"] a, .commit-ref.head-ref');
}

function readRef(selector: string): string | undefined {
  const text = document.querySelector(selector)?.textContent?.trim().replace(/^[^:]+:/, '');
  return text && /^[A-Za-z0-9._\/-]+$/.test(text) ? text : undefined;
}

const toCount = (text: string | null | undefined) => {
  const n = Number(text?.replace(/[^\d]/g, ''));
  return text && /\d/.test(text) && Number.isFinite(n) ? n : undefined;
};

/** Reads the tab counter after a PR tab link ("Commits 3"), in either of GitHub's page UIs. */
function tabCount(counterId: string, tab: 'commits' | 'files' | 'changes'): number | undefined {
  const counter = document.getElementById(counterId);
  if (counter) return toCount(counter.getAttribute('title') ?? counter.textContent);
  for (const link of document.querySelectorAll<HTMLAnchorElement>(`a[href*="/pull/"][href$="/${tab}"]`)) {
    const label = link.querySelector('[data-component="CounterLabel"], .Counter');
    const n = toCount(label?.getAttribute('title') ?? label?.textContent);
    if (n !== undefined) return n;
  }
  return undefined;
}

export function readPrStats(): PrStats {
  const diffstat = document.getElementById('diffstat');
  return {
    commits: tabCount('commits_tab_counter', 'commits'),
    files: tabCount('files_tab_counter', 'files') ?? tabCount('files_tab_counter', 'changes'),
    additions: toCount(diffstat?.querySelector('.color-fg-success, .fgColor-success')?.textContent),
    deletions: toCount(diffstat?.querySelector('.color-fg-danger, .fgColor-danger')?.textContent),
  };
}

/**
 * The PR's latest head commit, from the JSON GitHub embeds in the page
 * ("headSha" in the React UI, "head_sha"/data attributes in the classic one).
 * Falls back to the commit pinned in the URL.
 */
export function readHeadSha(): string | undefined {
  for (const el of document.querySelectorAll('script[type="application/json"], react-app script, [data-target="react-app.embeddedData"]')) {
    const m = el.textContent?.match(/"headSha"\s*:\s*"([0-9a-f]{40})"/);
    if (m) return m[1];
  }
  const attr = document.querySelector('[data-head-sha], input[name="head_sha"], input[name="commit_id"]');
  const value = attr?.getAttribute('data-head-sha') ?? (attr as HTMLInputElement | null)?.value;
  if (value && /^[0-9a-f]{40}$/.test(value)) return value;
  return parsePrUrl(location.href)?.headSha;
}

export function prKey(pr: Pick<PrRef, 'owner' | 'repo' | 'number'>): string {
  return `${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase();
}

// GitHub serves both classic table diffs and React diffs; selectors below cover both DOM structures.

const PATH_ATTRS = ['data-tagsearch-path', 'data-path', 'data-file-path'];

function elementOf(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

/** Walks up the DOM from `el` to resolve the repository-relative file path for a diff block. */
export function filePathFor(el: Element | null): string | undefined {
  for (let cur = el, depth = 0; cur && depth < 30; cur = cur.parentElement, depth++) {
    for (const attr of PATH_ATTRS) {
      const v = cur.getAttribute(attr);
      if (v) return v;
    }
    if (cur.id.startsWith('diff-') || cur.classList.contains('file') || cur.getAttribute('data-testid') === 'diff-file') {
      const tagged = cur.querySelector(PATH_ATTRS.map((a) => `[${a}]`).join(','));
      for (const attr of PATH_ATTRS) {
        const v = tagged?.getAttribute(attr);
        if (v) return v;
      }
      const link = cur.querySelector('.file-info a[title], .file-header a[title], h3 a[title]');
      const title = link?.getAttribute('title');
      if (title) return title;
      const headerLink = cur.querySelector('h3 a[href^="#diff-"], a[href^="#diff-"] code');
      const text = headerLink?.textContent?.replace(/[\u200e\u200f]/g, '').trim();
      if (text && /^[^\s]+\.[^\s]+$|\//.test(text)) return text;
    }
  }
  return undefined;
}

/** Extracts the diff line number from the row containing `el`, preferring the new (right) side. */
export function lineNumberFor(el: Element | null): number | undefined {
  const row = el?.closest('tr, [role="row"]');
  if (!row) return undefined;
  const numbers: { n: number; side: string | null }[] = [];
  for (const cell of row.querySelectorAll('[data-line-number]')) {
    const n = Number(cell.getAttribute('data-line-number'));
    if (Number.isInteger(n) && n > 0) numbers.push({ n, side: cell.getAttribute('data-diff-side') });
  }
  const right = numbers.find((x) => x.side === 'right');
  if (right) return right.n;
  if (numbers.length) return numbers[numbers.length - 1].n;
  // Anchors like "diff-<hash>R12" (new file side) or "...L12" (old side).
  let left: number | undefined;
  for (const cell of row.querySelectorAll('[id], [data-line-anchor]')) {
    const m = (cell.getAttribute('data-line-anchor') ?? cell.id).match(/([LR])(\d+)$/);
    if (m?.[1] === 'R') return Number(m[2]);
    if (m) left ??= Number(m[2]);
  }
  if (left) return left;
  // Last resort: the last cell that holds only a number.
  const numericCells = [...row.children].map((c) => c.textContent?.trim() ?? '').filter((t) => /^\d+$/.test(t));
  return numericCells.length ? Number(numericCells[numericCells.length - 1]) : undefined;
}

/** The current text selection, if it is inside a diff. */
export function readDiffSelection(): CodeSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const range = sel.getRangeAt(0);
  const startEl = elementOf(range.startContainer);
  const endEl = elementOf(range.endContainer);
  const fields = 'textarea, input, [contenteditable="true"]';
  if (startEl?.closest(fields) || document.activeElement?.matches(fields)) return null;
  const path = filePathFor(startEl) ?? filePathFor(endEl);
  let startLine = lineNumberFor(startEl);
  let endLine = lineNumberFor(endEl) ?? startLine;
  // Ignore selections in GitHub's header and navigation; keep anything else on the PR page.
  if (!path && startLine === undefined && startEl?.closest('header, nav, [role="navigation"], [role="banner"]')) {
    return null;
  }
  if (startLine !== undefined && endLine !== undefined && endLine < startLine) [startLine, endLine] = [endLine, startLine];
  return { path, startLine, endLine, text: text.slice(0, 20_000) };
}

/**
 * Lines picked by clicking line numbers, which GitHub records in the URL as
 * "#diff-<sha256 of path>R45-R52" (R = new file, L = old file).
 */
export function readHashSelection(hash = location.hash): CodeSelection | null {
  const m = hash.match(/^#diff-([0-9a-f]{64})([LR])(\d+)(?:-([LR])(\d+))?$/);
  if (!m) return null;
  const [, fileAnchor, side, start, , end] = m;
  return lineSelection(fileAnchor, side, Number(start), end ? Number(end) : Number(start));
}

function lineSelection(fileAnchor: string, side: string, start: number, end: number): CodeSelection {
  const fileEl = document.getElementById(`diff-${fileAnchor}`);
  const path = fileEl ? filePathFor(fileEl) ?? filePathFor(fileEl.querySelector('[data-file-path], [data-path], a[href^="#diff-"]')) : undefined;
  const [startLine, endLine] = end < start ? [end, start] : [start, end];
  return { path, fileAnchor, side: side === 'L' ? 'old' : 'new', startLine, endLine };
}

/** The file anchor of the diff file containing `el`, from its "diff-<sha256>" id. */
export function fileAnchorFor(el: Element): string | undefined {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const m = cur.id.match(/^diff-([0-9a-f]{64})$/);
    if (m) return m[1];
  }
  return undefined;
}

/** "Add a comment on lines R15 to R30" / "Add a comment on line L7", the title of GitHub's inline comment box. */
const COMMENT_TITLE = /Add a comment on lines? ([LR])(\d+)(?: to ([LR])(\d+))?/;

/**
 * GitHub's inline comment box around `textarea`: the smallest ancestor that
 * also holds the "Add a comment on lines …" title.
 */
export function commentBoxFor(textarea: HTMLTextAreaElement): Element | null {
  for (let el = textarea.parentElement, depth = 0; el && depth < 12; el = el.parentElement, depth++) {
    const text = el.textContent ?? '';
    if (text.length > 5000) return null;
    if (COMMENT_TITLE.test(text)) return el;
  }
  return null;
}

export function readCommentBoxSelection(box: Element): CodeSelection | null {
  const m = box.textContent?.match(COMMENT_TITLE);
  const fileAnchor = fileAnchorFor(box) ?? readHashSelection()?.fileAnchor;
  if (!m || !fileAnchor) return null;
  const [, side, start, , end] = m;
  return lineSelection(fileAnchor, side, Number(start), end ? Number(end) : Number(start));
}

/** The element showing one of a selection's line numbers, used to place the in-page button. */
export function lineElementFor(s: CodeSelection, line: number): Element | null {
  if (!s.fileAnchor) return null;
  const letter = s.side === 'old' ? 'L' : 'R';
  const id = `diff-${s.fileAnchor}${letter}${line}`;
  const direct = document.getElementById(id) ?? document.querySelector(`[data-line-anchor="${id}"]`);
  if (direct) return direct;
  const fileEl = document.getElementById(`diff-${s.fileAnchor}`);
  if (!fileEl) return null;
  const n = String(line);
  const sideAttr = s.side === 'old' ? 'left' : 'right';
  const numbered = [...fileEl.querySelectorAll(`[data-line-number="${n}"]`)];
  const exact = numbered.find((el) => el.getAttribute('data-diff-side') === sideAttr);
  if (exact) return exact;
  // Line-number cells that show only the number: the old side comes first, the new side last.
  const cells = numbered.length
    ? numbered
    : [...fileEl.querySelectorAll('td, [role="gridcell"], [role="cell"], span, div')].filter(
        (el) =>
          el.childElementCount === 0 &&
          el.textContent?.trim() === n &&
          el.closest('tr, [role="row"]') &&
          el.getClientRects().length > 0 &&
          !el.closest('code, pre, [class*="diff-text"], [class*="blob-code"]'),
      );
  if (!cells.length) return null;
  const byX = cells.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  return s.side === 'old' ? byX[0] : byX[byX.length - 1];
}

/**
 * Brings a comment on screen and opens its reply box. General comments have
 * none on GitHub, so those get the conversation's box. A comment that isn't on
 * this page is opened in the Conversation tab.
 */
function openThread(id: string): boolean {
  const el = document.getElementById(id) ?? document.getElementById(id.replace(/^discussion_/, ''));
  if (!el) {
    const pr = parsePrUrl(location.href);
    if (!pr || !/^[a-z_]+-?r?\d+$/.test(id) || !/\/pull\/\d+\/./.test(location.pathname)) return false;
    location.assign(`/${pr.owner}/${pr.repo}/pull/${pr.number}#${id}`);
    return true;
  }
  if (!id.startsWith('discussion_')) return false;
  const thread = el.closest('.review-thread-component, .js-resolvable-timeline-thread-container, [data-testid="review-thread"]') ?? el;
  el.scrollIntoView({ block: 'center' });
  const reply =
    thread.querySelector<HTMLElement>('.review-thread-reply-button') ??
    [...thread.querySelectorAll('button')].find((b) => /^(Write a reply|Reply)/.test(b.textContent?.trim() ?? ''));
  reply?.click();
  return true;
}

/**
 * Puts GitHub's comment box for `s` on screen: highlights the lines through
 * the URL hash, then clicks that line's "add comment" button when the diff
 * has one. Without lines, focuses the conversation's comment box.
 * Returns whether a comment box was found.
 */
export function openCommentFor(s: CodeSelection | null): boolean {
  if (s?.comment?.id && openThread(s.comment.id)) return true;
  if (!s?.fileAnchor || !s.startLine) {
    const box = document.querySelector<HTMLTextAreaElement>('#new_comment_field, textarea[name="comment[body]"], [data-testid="markdown-editor-input"]');
    box?.scrollIntoView({ block: 'center' });
    box?.focus();
    return !!box;
  }
  const letter = s.side === 'old' ? 'L' : 'R';
  const end = s.endLine && s.endLine !== s.startLine ? `-${letter}${s.endLine}` : '';
  location.hash = `diff-${s.fileAnchor}${letter}${s.startLine}${end}`;
  const line = lineElementFor(s, s.endLine ?? s.startLine);
  const row = line?.closest('tr, [role="row"]') ?? line;
  row?.scrollIntoView({ block: 'center' });
  const button = row?.querySelector<HTMLElement>(
    'button.js-add-line-comment, button.add-line-comment, button[aria-label*="comment" i], [data-testid*="add-comment" i]',
  );
  button?.click();
  return !!button;
}

/** A file (and optionally lines on its new side) that an answer points at. */
export interface FileTarget {
  path: string;
  startLine?: number;
  endLine?: number;
}

/**
 * `scrolled`: the file is on screen now. `navigating`: the tab is loading Files changed
 * and GitHub will scroll there. `not-in-diff`: this PR doesn't change that file.
 */
export type RevealResult = 'scrolled' | 'navigating' | 'not-in-diff';

/** GitHub anchors each file in a PR diff as "diff-" + the SHA-256 of its path. */
export async function diffAnchorFor(path: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path.replace(/^\.?\//, '')));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const onFilesTab = () => /\/pull\/\d+\/(files|changes)(\/|$)/.test(location.pathname);

/** A short yellow glow, so the eye lands on what just scrolled into view. */
function flash(el: Element, kind: 'file' | 'row') {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('animate' in el)) return;
  const frames =
    kind === 'row'
      ? [{ backgroundColor: 'rgb(255 204 51 / 45%)' }, { backgroundColor: 'rgb(255 204 51 / 0%)' }]
      : [{ boxShadow: '0 0 0 3px rgb(255 204 51 / 90%)' }, { boxShadow: '0 0 0 3px rgb(255 204 51 / 0%)' }];
  (el as HTMLElement).animate(frames, { duration: 1600, easing: 'ease-out' });
}

function scrollToElement(el: HTMLElement, block: ScrollLogicalPosition) {
  // Clears GitHub's sticky PR header and file header.
  if (block === 'start') el.style.scrollMarginTop = '120px';
  el.scrollIntoView({ block, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/**
 * Brings a file of this PR's diff on screen without opening a new tab. On the
 * Conversation or Commits tab, loads Files changed at that file instead.
 */
export async function revealFile(target: FileTarget): Promise<RevealResult> {
  const pr = parsePrUrl(location.href);
  if (!pr) return 'not-in-diff';
  const anchor = await diffAnchorFor(target.path);
  if (!onFilesTab()) {
    location.assign(`/${pr.owner}/${pr.repo}/pull/${pr.number}/files#diff-${anchor}`);
    return 'navigating';
  }
  const file = document.getElementById(`diff-${anchor}`);
  if (file) {
    const line = target.startLine ? lineElementFor({ fileAnchor: anchor, side: 'new' }, target.startLine) : null;
    const row = line?.closest<HTMLElement>('tr, [role="row"]') ?? null;
    // A line inside a folded (viewed) file isn't laid out; the file header is.
    if (row && row.getClientRects().length) {
      scrollToElement(row, 'center');
      const last = Math.min(target.endLine ?? target.startLine!, target.startLine! + 40);
      for (let n = target.startLine!; n <= last; n++) {
        const r = n === target.startLine ? row : lineElementFor({ fileAnchor: anchor, side: 'new' }, n)?.closest('tr, [role="row"]');
        if (r) flash(r, 'row');
      }
    } else {
      scrollToElement(file, 'start');
      flash(file, 'file');
    }
    return 'scrolled';
  }
  // Big diffs render files lazily; the file tree links to every one of them.
  const treeLink = document.querySelector<HTMLElement>(`a[href$="#diff-${anchor}"]`);
  if (treeLink) {
    treeLink.click();
    return 'scrolled';
  }
  return 'not-in-diff';
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export function selectionLabel(s: CodeSelection): string {
  if (s.comment) {
    const lines = selectionChip({ ...s, comment: undefined }).lines;
    return [s.comment.author || 'Comment', s.path ? baseName(s.path) : s.fileAnchor ? '' : 'Conversation', lines].filter(Boolean).join(' · ');
  }
  if (s.wholeFile) return `${s.path ?? 'This file'} · ${s.side === 'old' ? 'deleted file' : 'whole file'}`;
  const lines = s.startLine ? ` · L${s.startLine}${s.endLine && s.endLine !== s.startLine ? `–${s.endLine}` : ''}` : '';
  const name = s.path ?? (s.fileAnchor ? 'Selected lines' : 'Selected code');
  return `${name}${lines}${s.side === 'old' ? ' (old)' : ''}`;
}

/** Folder (muted), file name, and the line-range pill for a composer chip. */
export function selectionChip(s: CodeSelection): { dir: string; name: string; lines: string } {
  const full = s.path ?? (s.wholeFile ? 'This file' : s.fileAnchor ? 'Selected lines' : 'Selected code');
  const slash = full.lastIndexOf('/');
  const range = s.startLine ? `L${s.startLine}${s.endLine && s.endLine !== s.startLine ? `–${s.endLine}` : ''}` : '';
  return {
    dir: slash >= 0 ? full.slice(0, slash + 1) : '',
    name: slash >= 0 ? full.slice(slash + 1) : full,
    lines: s.wholeFile ? (s.side === 'old' ? 'Deleted file' : 'Whole file') : range ? `${range}${s.side === 'old' ? ' old' : ''}` : '',
  };
}

export function githubTheme(): 'light' | 'dark' {
  const html = document.documentElement;
  const mode = html.getAttribute('data-color-mode');
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
