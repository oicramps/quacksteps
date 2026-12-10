import { type MouseEvent, type ReactNode, useMemo, useState } from 'react';
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { highlight, languageFor } from './highlight';
import type { FileTarget } from '../lib/github';
import { CopyIcon, ExternalLink } from './icons';

/** Where file references in an answer link to: the PR's code on GitHub. */
export interface RepoLink {
  owner: string;
  repo: string;
  sha?: string;
  /** Scrolls the PR tab's diff to the file; `url` is the fallback when the diff can't show it. */
  reveal?: (target: FileTarget, url: string) => void;
}

// GitHub-flavored Markdown via react-markdown, which builds React elements and
// never renders raw HTML. The only HTML is highlight.js output for code, which
// escapes its input. Inline code that looks like a file reference
// ("src/a.ts:12") links to the file at the PR's commit.

const FILE_REF = /^([\w@.\-/]+\.[A-Za-z0-9]+)(?::(\d+)(?:[-–](\d+))?)?$/;

/** "src/a.ts:12-14" as a file and lines, or null when it doesn't look like a file reference. */
export function fileTarget(ref: string): FileTarget | null {
  const m = ref.trim().match(FILE_REF);
  if (!m || (!m[2] && !m[1].includes('/'))) return null;
  const [, path, start, end] = m;
  return { path: path.replace(/^\.?\//, ''), ...(start && { startLine: Number(start) }), ...(end && { endLine: Number(end) }) };
}

export function fileUrl(link: RepoLink, target: FileTarget): string | null {
  if (!link.sha) return null;
  const { path, startLine, endLine } = target;
  const lines = startLine ? `#L${startLine}${endLine ? `-L${endLine}` : ''}` : '';
  return `https://github.com/${link.owner}/${link.repo}/blob/${link.sha}/${path}${lines}`;
}

const NEW_TAB_CLICK = /Mac/.test(navigator.platform) ? '⌘-click' : 'Ctrl-click';

/** Plain clicks scroll the diff; modified and middle clicks keep the browser's new-tab behaviour. */
export function revealOnClick(link: RepoLink, target: FileTarget, url: string) {
  return (e: MouseEvent) => {
    if (!link.reveal || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    link.reveal(target, url);
  };
}

/** A file reference: the name scrolls the diff to it, the arrow opens it in a new tab. */
function FileRef({ link, target, url, children }: { link: RepoLink; target: FileTarget; url: string; children: ReactNode }) {
  return (
    <span className="file-ref-wrap">
      <a
        className="file-ref"
        href={url}
        target="_blank"
        rel="noreferrer"
        title={link.reveal ? `Show in the diff · ${NEW_TAB_CLICK} opens a new tab` : undefined}
        onClick={revealOnClick(link, target, url)}
      >
        {children}
      </a>
      {link.reveal && (
        <a className="file-ref-out" href={url} target="_blank" rel="noreferrer" title="Open in a new tab" aria-label={`Open ${target.path} in a new tab`}>
          <ExternalLink size={12} />
        </a>
      )}
    </span>
  );
}

function CodeBlock({ info, code }: { info: string; code: string }) {
  const [copied, setCopied] = useState(false);
  // "ts", "ts src/a.ts" or "src/a.ts": show the file and the language when given.
  const parts = info.split(/[\s:]+/).filter(Boolean);
  const file = parts.find((p) => p.includes('/') || (p.includes('.') && !p.startsWith('.')));
  const lang = parts.find((p) => p !== file);
  const label = [file, lang].filter(Boolean).join(' · ');
  const language = languageFor(lang, file);
  const html = useMemo(() => (language ? highlight(code, language) : null), [code, language]);
  return (
    <figure className="code-block">
      <figcaption>
        <span>{label || 'code'}</span>
        <button
          type="button"
          className="ghost small"
          onClick={() => {
            navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <CopyIcon size={14} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </figcaption>
      <pre>{html ? <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <code>{code}</code>}</pre>
    </figure>
  );
}

type HastNode = { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; data?: { meta?: unknown }; children?: HastNode[] };

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join('');

/** A fenced block arrives as <pre><code class="language-js"> plus the fence's remaining words as `meta`. */
function FencedCode({ node }: ExtraProps) {
  const code = (node?.children as HastNode[] | undefined)?.find((c) => c.tagName === 'code');
  if (!code) return null;
  const classes = Array.isArray(code.properties?.className) ? (code.properties.className as string[]) : [];
  const lang = classes.find((c) => c.startsWith('language-'))?.slice('language-'.length) ?? '';
  const meta = typeof code.data?.meta === 'string' ? code.data.meta : '';
  return <CodeBlock info={`${lang} ${meta}`.trim()} code={textOf(code).replace(/\n$/, '')} />;
}

function components(link: RepoLink): Components {
  return {
    pre: FencedCode,
    code: ({ children }) => {
      const text = String(children ?? '');
      const target = fileTarget(text);
      const url = target && fileUrl(link, target);
      return target && url ? (
        <FileRef link={link} target={target} url={url}>
          {text}
        </FileRef>
      ) : (
        <code>{children}</code>
      );
    },
    a: ({ href, children }) => (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ),
    // The panel only needs two heading sizes, and doesn't load remote images.
    h1: ({ children }) => <h3>{children}</h3>,
    h2: ({ children }) => <h3>{children}</h3>,
    h3: ({ children }) => <h4>{children}</h4>,
    h5: ({ children }) => <h4>{children}</h4>,
    h6: ({ children }) => <h4>{children}</h4>,
    img: ({ alt }) => <span>{alt}</span>,
    table: ({ children }) => (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    ),
  };
}

const PLUGINS = [remarkGfm];

export function Markdown({ text, link, streaming }: { text: string; link: RepoLink; streaming?: boolean }) {
  const mapped = useMemo(() => components(link), [link.owner, link.repo, link.sha, link.reveal]);
  return (
    <div className={`markdown${streaming ? ' streaming' : ''}`}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={mapped}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
