import { type ReactNode, useMemo } from 'react';
import { ChevronRight, FileIcon, ImageIcon, Search, Terminal } from './icons';
import { type RepoLink, fileUrl, revealOnClick } from './Markdown';
import {
  type Step,
  type StepGroup,
  type StepKind,
  countParts,
  countSteps,
  groupLabel,
  groupSteps,
  liveLabel,
  parseStep,
  shortName,
  splitPath,
} from './trailSteps';

/** Older groups beyond this fold into "N earlier steps" while the agent works. */
const MAX_LIVE_GROUPS = 8;

function KindIcon({ kind }: { kind: StepKind }) {
  switch (kind) {
    case 'read':
      return <FileIcon size={13} />;
    case 'image':
      return <ImageIcon size={13} />;
    case 'search':
    case 'list':
      return <Search size={13} />;
    default:
      return <Terminal size={13} />;
  }
}

/** The logo's foot, for the trail's "still walking" mark. */
export function Footprints() {
  const foot = (
    <path d="M18 21.4Q16.6 21.4 16 20L10.6 8.8Q9.9 6.6 12 6.8Q15.3 10.6 16.8 4.2Q18 1.8 19.2 4.2Q20.7 10.6 24 6.8Q26.1 6.6 25.4 8.8L20 20Q19.4 21.4 18 21.4Z" />
  );
  return (
    <span className="footprints" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <svg key={i} width="13" height="15" viewBox="9 1 18 21">
          {foot}
        </svg>
      ))}
    </span>
  );
}

function Target({ step }: { step: Step }) {
  if (step.kind === 'read' || step.kind === 'image') {
    const { dir, name } = splitPath(step.target);
    return (
      <span className="trail-target mono">
        <b>{shortName(name)}</b> {dir && <span className="trail-dir">{dir}</span>}
      </span>
    );
  }
  if (step.kind === 'run') {
    return (
      <code className="trail-cmd">
        <span className="trail-prompt">$</span> {step.target}
      </code>
    );
  }
  if (step.kind === 'other') return <span className="trail-target">{step.target}</span>;
  return <code className="trail-target mono">{step.target}</code>;
}

function GroupBody({ group }: { group: StepGroup }) {
  if (group.steps.length === 1) return <Target step={group.steps[0]} />;
  return (
    <span className="trail-chips">
      {group.steps.map((s, i) => (
        <span key={i} className="trail-chip mono" title={s.target}>
          {shortName(splitPath(s.target).name, 28)}
        </span>
      ))}
    </span>
  );
}

function TrailRow({ kind, label, live, children }: { kind: StepKind; label: ReactNode; live?: boolean; children: ReactNode }) {
  return (
    <li className={`trail-step${live ? ' live' : ''}`}>
      <span className="trail-mark" aria-hidden="true">
        <KindIcon kind={kind} />
      </span>
      {label && <span className="trail-label">{label}</span>}
      {children}
    </li>
  );
}

function groupHead(g: StepGroup): ReactNode {
  const label = groupLabel(g);
  if (g.steps.length > 1 && g.dir) {
    return (
      <>
        {label} in <span className="mono">{g.dir}</span>
      </>
    );
  }
  return label;
}

/**
 * The agent's steps so far, as a trail of footprints. The last step is "live"
 * until the answer starts streaming.
 */
export function LiveTrail({ activity, live }: { activity: string[]; live: boolean }) {
  const steps = useMemo(() => activity.map(parseStep), [activity]);
  const counts = countParts(countSteps(steps));
  const current = live ? steps.at(-1) : undefined;
  const groups = groupSteps(current ? steps.slice(0, -1) : steps);
  const hidden = Math.max(0, groups.length - MAX_LIVE_GROUPS);
  const shown = groups.slice(hidden);
  const hiddenSteps = groups.slice(0, hidden).reduce((n, g) => n + g.steps.length, 0);
  return (
    <section className="trail" aria-label="What the agent has done so far">
      {counts.length > 0 && (
        <div className="trail-counts" aria-hidden="true">
          {counts.map((c) => {
            const [n, ...rest] = c.split(' ');
            return (
              <span key={c} className="trail-count">
                <b>{n}</b> {rest.join(' ')}
              </span>
            );
          })}
        </div>
      )}
      <ol className="trail-steps" aria-live="polite">
        {hiddenSteps > 0 && (
          <li className="trail-earlier muted small">
            {hiddenSteps} earlier {hiddenSteps === 1 ? 'step' : 'steps'}
          </li>
        )}
        {shown.map((g, i) => (
          <TrailRow key={hidden + i} kind={g.kind} label={groupHead(g)}>
            <GroupBody group={g} />
          </TrailRow>
        ))}
        {current && (
          <TrailRow key="live" kind={current.kind} label={liveLabel(current.kind)} live>
            <Target step={current} />
          </TrailRow>
        )}
      </ol>
    </section>
  );
}

const RECAP_ORDER: { kinds: StepKind[]; label: string }[] = [
  { kinds: ['read'], label: 'Read' },
  { kinds: ['image'], label: 'Images' },
  { kinds: ['search', 'list'], label: 'Searched' },
  { kinds: ['run'], label: 'Ran' },
  { kinds: ['other'], label: 'Other' },
];

function FileChip({ path, link }: { path: string; link: RepoLink }) {
  const target = { path };
  const url = fileUrl(link, target);
  const name = shortName(splitPath(path).name, 28);
  if (!url) return <span className="trail-chip mono">{name}</span>;
  return (
    <a className="trail-chip mono" href={url} target="_blank" rel="noreferrer" title={path} onClick={revealOnClick(link, target, url)}>
      {name}
    </a>
  );
}

/** After the answer: one line of counts that opens into the steps, grouped by kind. */
export function TrailRecap({
  activity,
  open,
  onToggle,
  stopped,
  link,
}: {
  activity: string[];
  open: boolean;
  onToggle: () => void;
  stopped: boolean;
  link: RepoLink;
}) {
  const steps = useMemo(() => activity.map(parseStep), [activity]);
  const parts = countParts(countSteps(steps));
  return (
    <section className={`trail-recap${open ? ' open' : ''}`}>
      <button type="button" className="trail-recap-toggle" aria-expanded={open} onClick={onToggle}>
        <Footprints />
        <span className="trail-recap-text">
          Paddled through{' '}
          {parts.map((p, i) => (
            <span key={p}>
              {i > 0 && (i === parts.length - 1 ? ' and ' : ', ')}
              <b>{p}</b>
            </span>
          ))}
          {stopped ? ' before it stopped' : ''}
        </span>
        <ChevronRight size={14} className="trail-recap-chevron" />
      </button>
      {open && (
        <dl className="trail-recap-list">
          {RECAP_ORDER.map(({ kinds, label }) => {
            const items = steps.filter((s) => kinds.includes(s.kind));
            if (!items.length) return null;
            const files = kinds.includes('read') || kinds.includes('image');
            return (
              <div key={label} className="trail-recap-row">
                <dt>{label}</dt>
                <dd>
                  {files ? (
                    <span className="trail-chips">
                      {[...new Set(items.map((s) => s.target))].map((p) => (
                        <FileChip key={p} path={p} link={link} />
                      ))}
                    </span>
                  ) : (
                    <span className="mono trail-recap-plain">{items.map((s) => s.target).join(' · ')}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}
