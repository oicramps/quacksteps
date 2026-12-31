import { useEffect, useId, useState } from 'react';
import type { ChangeFile, SuggestedChange } from '@quacksteps/shared';
import { Check, CopyIcon, FileIcon, Pen } from './icons';
import { type RepoLink, fileUrl, revealOnClick } from './Markdown';

const split = (path: string) => {
  const i = path.lastIndexOf('/');
  return { dir: i >= 0 ? path.slice(0, i + 1) : '', name: path.slice(i + 1) };
};
const linesOf = ({ startLine, endLine }: ChangeFile) => (startLine ? `L${startLine}${endLine ? `–${endLine}` : ''}` : '');

/**
 * The change an answer proposes: the files it touches and a prompt to paste
 * into any coding agent. Shown only on the reviewer's own PR, where "Copy prompt" leads.
 */
export function SuggestedChangeCard({ change, link, primary }: { change: SuggestedChange; link: RepoLink; primary: boolean }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = () => navigator.clipboard.writeText(change.prompt).then(() => setCopied(true), () => {});
  const count = change.files.length;

  return (
    <section className="change" aria-labelledby={`${id}-h`}>
      <div className="change-head">
        <span className="change-badge" aria-hidden="true">
          <Pen size={12} />
        </span>
        <h3 id={`${id}-h`}>Suggested change</h3>
        {count > 0 && <span className="muted small change-count">{count === 1 ? '1 file' : `${count} files`}</span>}
      </div>
      {count > 0 && (
        <ul className="change-files">
          {change.files.map((file, i) => {
            const url = fileUrl(link, file) ?? undefined;
            const { dir, name } = split(file.path);
            const lines = linesOf(file);
            return (
              <li key={`${file.path}-${i}`}>
                <FileIcon size={14} />
                <a
                  className="change-path"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  title={file.path}
                  onClick={url ? revealOnClick(link, file, url) : undefined}
                >
                  {dir && <span className="change-dir">{dir}</span>}
                  {name}
                </a>
                {lines && <span className="change-lines">{lines}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {open && (
        <div className="change-prompt" id={`${id}-p`}>
          <span className="change-prompt-label">Prompt for AI agents</span>
          <pre>{change.prompt}</pre>
        </div>
      )}
      <div className="change-actions">
        <button type="button" className={primary ? 'primary' : 'secondary'} onClick={copy}>
          {copied ? <Check size={14} /> : <CopyIcon size={14} />}
          {copied ? 'Copied' : 'Copy prompt'}
        </button>
        <button type="button" className="ghost change-toggle" aria-expanded={open} aria-controls={`${id}-p`} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide prompt' : 'Show prompt'}
        </button>
      </div>
    </section>
  );
}
