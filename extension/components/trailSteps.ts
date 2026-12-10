/**
 * Turns the agent's one-line activity summaries ("Read src/a.ts",
 * "Searched repo for foo", "Ran git log") into steps for the footstep trail,
 * grouping consecutive reads of the same folder.
 */

export type StepKind = 'read' | 'image' | 'search' | 'list' | 'run' | 'other';

export interface Step {
  kind: StepKind;
  /** The path, pattern or command; for `other`, the whole line. */
  target: string;
}

export interface StepGroup {
  kind: StepKind;
  /** For reads: the folder all of them are in ('' for the repository root). */
  dir?: string;
  steps: Step[];
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

export function parseStep(line: string): Step {
  let m: RegExpMatchArray | null;
  if ((m = line.match(/^Read (.+)$/))) return { kind: IMAGE.test(m[1]) ? 'image' : 'read', target: m[1] };
  if ((m = line.match(/^Searched (?:repo|codebase) for (.+)$/))) return { kind: 'search', target: m[1] };
  if ((m = line.match(/^Listed (?:files matching )?(.+)$/))) return { kind: 'list', target: m[1] };
  if ((m = line.match(/^Ran (.+)$/))) return { kind: 'run', target: m[1] };
  return { kind: 'other', target: line };
}

export function splitPath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? { dir: '', name: path } : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** Keeps the end of a long file name, where names usually differ (…grid-3-snap.png). */
export function shortName(name: string, max = 34): string {
  return name.length > max ? `…${name.slice(-(max - 1))}` : name;
}

const isFile = (kind: StepKind) => kind === 'read' || kind === 'image';

/** Consecutive reads of the same kind in the same folder become one group. */
export function groupSteps(steps: Step[]): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    const last = groups.at(-1);
    const dir = isFile(step.kind) ? splitPath(step.target).dir : undefined;
    if (last && isFile(step.kind) && last.kind === step.kind && last.dir === dir) last.steps.push(step);
    else groups.push({ kind: step.kind, dir, steps: [step] });
  }
  return groups;
}

export interface StepCounts {
  files: number;
  searches: number;
  commands: number;
  other: number;
}

export function countSteps(steps: Step[]): StepCounts {
  const n = (...kinds: StepKind[]) => steps.filter((s) => kinds.includes(s.kind)).length;
  return { files: n('read', 'image'), searches: n('search', 'list'), commands: n('run'), other: n('other') };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "8 files, 2 searches, 1 command": only the kinds that happened. */
export function countParts(c: StepCounts): string[] {
  return [
    c.files && plural(c.files, 'file', 'files'),
    c.searches && plural(c.searches, 'search', 'searches'),
    c.commands && plural(c.commands, 'command', 'commands'),
    c.other && plural(c.other, 'other step', 'other steps'),
  ].filter((p): p is string => !!p);
}

/** Past-tense label for a finished group. */
export function groupLabel(g: StepGroup): string {
  const n = g.steps.length;
  switch (g.kind) {
    case 'read':
      return n === 1 ? 'Read' : `Read ${n} files`;
    case 'image':
      return n === 1 ? 'Looked at' : `Looked at ${n} images`;
    case 'search':
      return 'Searched';
    case 'list':
      return 'Listed';
    case 'run':
      return 'Ran';
    case 'other':
      return '';
  }
}

/** Present-tense label for the step the agent is on now. */
export function liveLabel(kind: StepKind): string {
  switch (kind) {
    case 'read':
      return 'Reading now';
    case 'image':
      return 'Looking at now';
    case 'search':
      return 'Searching';
    case 'list':
      return 'Listing';
    case 'run':
      return 'Running';
    case 'other':
      return 'Working on';
  }
}
