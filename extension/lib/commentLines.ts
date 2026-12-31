import type { CodeSelection } from '@quacksteps/shared';

export type Lines = Pick<CodeSelection, 'side' | 'startLine' | 'endLine'>;

/** "Comment on line R41", "Comment on lines L15 to R30", or classic GitHub's "+15 to +30". */
export function parseLines(text: string): Lines | null {
  const range = text.match(/([LR+-])(\d+)\s+to\s+([LR+-])(\d+)/);
  const one = range ? null : text.match(/\bline\s+([LR+-])(\d+)/);
  if (!range && !one) return null;
  const old = (letter: string) => letter === 'L' || letter === '-';
  if (one) return { side: old(one[1]) ? 'old' : 'new', startLine: Number(one[2]), endLine: Number(one[2]) };
  const [, startSide, start, endSide, end] = range!;
  const side = old(endSide) ? 'old' : 'new';
  // Lines counted on two different sides don't make one range.
  const from = old(startSide) === old(endSide) ? Number(start) : Number(end);
  return { side, startLine: Math.min(from, Number(end)), endLine: Math.max(from, Number(end)) };
}
