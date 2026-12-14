/** A file the suggested change touches, as the agent names it inside a `quack-change` block. */
export interface ChangeFile {
  path: string;
  startLine?: number;
  endLine?: number;
}

/** A change the answer proposes, with a prompt that any coding agent can apply. */
export interface SuggestedChange {
  files: ChangeFile[];
  prompt: string;
}

export interface ChangeSplit {
  /** The answer without the block. The whole answer when there is no valid block. */
  prose: string;
  /** Null when the answer has no valid block. */
  change: SuggestedChange | null;
  /** A `quack-change` fence has opened but not closed yet (the answer is still streaming). */
  pending: boolean;
}

const OPEN = /```quack-change\b[^\n]*\n/;
const MAX_FILES = 20;
const MAX_PROMPT = 4000;

const lineOf = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);

function fileOf(value: unknown): ChangeFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as { path?: unknown; startLine?: unknown; endLine?: unknown };
  if (typeof file.path !== 'string') return null;
  const path = file.path.trim().replace(/^@/, '');
  if (!path || path.length > 500 || path.includes('\n')) return null;
  const startLine = lineOf(file.startLine);
  const endLine = startLine !== undefined ? lineOf(file.endLine) : undefined;
  return {
    path,
    ...(startLine !== undefined && { startLine }),
    ...(endLine !== undefined && endLine > startLine! && { endLine }),
  };
}

function changeOf(value: unknown): SuggestedChange | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { files?: unknown; prompt?: unknown };
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return null;
  const files = Array.isArray(raw.files) ? raw.files.flatMap((f) => fileOf(f) ?? []).slice(0, MAX_FILES) : [];
  return { files, prompt: raw.prompt.trim().slice(0, MAX_PROMPT) };
}

/** Splits a `quack-change` block off an answer. Invalid JSON leaves the answer as it is. */
export function parseSuggestedChange(text: string): ChangeSplit {
  const open = OPEN.exec(text);
  if (!open) return { prose: text, change: null, pending: false };
  const rest = text.slice(open.index + open[0].length);
  const close = rest.indexOf('```');
  if (close < 0) return { prose: text.slice(0, open.index).trimEnd(), change: null, pending: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rest.slice(0, close));
  } catch {
    return { prose: text, change: null, pending: false };
  }
  const change = changeOf(parsed);
  if (!change) return { prose: text, change: null, pending: false };
  const prose = `${text.slice(0, open.index)}${rest.slice(close + 3)}`.trim();
  return { prose, change, pending: false };
}

/** The answer without its `quack-change` block, for copying, comments and history. */
export function answerProse(text: string): string {
  const split = parseSuggestedChange(text);
  return split.change || split.pending ? split.prose : text;
}
