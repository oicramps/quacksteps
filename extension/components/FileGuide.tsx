import type { FileTarget } from '../lib/github';
import { ExternalLink } from './icons';
import { type RepoLink, Markdown, fileTarget, fileUrl, revealOnClick } from './Markdown';

export interface GuideItem {
  target: FileTarget;
  why: string;
}

// "1. `src/auth/permissions.ts:42` — Adds the permission every route checks."
const ITEM = /^\s*\d+[.)]\s+`([^`]+)`\s*(?:[—–:]|-{1,2})\s*(.+?)\s*$/;

/** The ranked files in an "important files" answer, and any other lines the agent wrote around them. */
export function parseFileGuide(text: string): { items: GuideItem[]; prose: string } {
  const items: GuideItem[] = [];
  const prose: string[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(ITEM);
    const target = m && fileTarget(m[1]);
    if (target) items.push({ target, why: m![2] });
    else prose.push(line);
  }
  return { items, prose: prose.join('\n').trim() };
}

function split(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? { dir: '', name: path } : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

const linesOf = ({ startLine, endLine }: FileTarget) => (startLine ? `L${startLine}${endLine && endLine !== startLine ? `–${endLine}` : ''}` : '');

/** Renders the answer to "Which files should I read first?" as a ranked list; falls back to Markdown. */
export function FileGuide({ text, link, streaming }: { text: string; link: RepoLink; streaming?: boolean }) {
  const { items, prose } = parseFileGuide(text);
  if (!items.length) return <Markdown text={text} link={link} streaming={streaming} />;
  return (
    <div className="file-guide">
      {prose && <Markdown text={prose} link={link} />}
      <ol className="file-guide-list">
        {items.map(({ target, why }, i) => {
          const url = fileUrl(link, target) ?? undefined;
          const { dir, name } = split(target.path);
          const lines = linesOf(target);
          return (
            <li key={`${target.path}-${i}`} className="file-guide-item">
              <a
                className="file-guide-main"
                href={url}
                target="_blank"
                rel="noreferrer"
                onClick={url ? revealOnClick(link, target, url) : undefined}
              >
                <span className="file-guide-rank" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="file-guide-body">
                  <span className="file-guide-file">
                    <b>{name}</b>
                    {lines && <span className="file-guide-lines">{lines}</span>}
                  </span>
                  {dir && <span className="file-guide-dir">{dir}</span>}
                  <span className="file-guide-why">
                    <Markdown text={why} link={{ ...link, reveal: undefined }} />
                  </span>
                </span>
              </a>
              {url && link.reveal && (
                <a className="file-guide-out" href={url} target="_blank" rel="noreferrer" title="Open in a new tab" aria-label={`Open ${target.path} in a new tab`}>
                  <ExternalLink size={14} />
                </a>
              )}
            </li>
          );
        })}
      </ol>
      {!streaming && link.reveal && <p className="muted small file-guide-hint">Click a file to jump to it in the diff.</p>}
    </div>
  );
}
