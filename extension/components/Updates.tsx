import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { COMPANION_REPO, INSTALL_COMMAND, QUACK_VERSION, isOlderVersion } from '@quacksteps/shared';
import { CommandBlock } from './FixSteps';
import { Spinner } from './icons';

const CHECKED_KEY = 'quack.updates.checkedAt';
/** The panel checks by itself at most this often. */
const AUTO_CHECK_MS = 24 * 3_600_000;

export type ExtensionUpdate =
  | { state: 'unknown' }
  | { state: 'checking' }
  | { state: 'current' }
  /** Chrome refuses checks made too close together. */
  | { state: 'throttled' }
  | { state: 'available'; version: string }
  /** Restart asked for while an answer is running; it happens when the answer ends. */
  | { state: 'waiting'; version: string }
  /** Loaded with "Load unpacked": Chrome never updates it. */
  | { state: 'unpacked' }
  | { state: 'failed'; error: string };

export interface Updates {
  extension: ExtensionUpdate;
  /** The companion is older than this extension; it updates with the install command. */
  companionOutdated: boolean;
  checkedAt: number | null;
  check: () => void;
  restartExtension: () => void;
  cancelRestart: () => void;
}

/** True when the panel was loaded from a folder rather than a store. */
function isUnpacked(): boolean {
  try {
    return !browser.runtime.getManifest().update_url;
  } catch {
    return true;
  }
}

/**
 * Checks the Chrome Web Store (through Chrome) for a new extension and restarts it when asked.
 * The companion isn't checked online: it only has to keep up with this extension.
 * `busy` is true while an answer or a clone is running: the restart waits for it.
 */
export function useUpdates({ companionVersion, busy }: { companionVersion?: string; busy: boolean }): Updates {
  const [extension, setExtension] = useState<ExtensionUpdate>({ state: 'unknown' });
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const companionOutdated = Boolean(companionVersion && isOlderVersion(companionVersion, QUACK_VERSION));

  const check = useCallback(async () => {
    const now = Date.now();
    setCheckedAt(now);
    browser.storage.local.set({ [CHECKED_KEY]: now });
    if (isUnpacked()) return setExtension({ state: 'unpacked' });
    setExtension({ state: 'checking' });
    try {
      const { status, version } = await browser.runtime.requestUpdateCheck();
      if (status === 'update_available' && version) setExtension({ state: 'available', version });
      else if (status === 'throttled') setExtension({ state: 'throttled' });
      else setExtension({ state: 'current' });
    } catch (err) {
      setExtension({ state: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  // Check once a day by itself.
  useEffect(() => {
    let cancelled = false;
    browser.storage.local.get(CHECKED_KEY).then((r) => {
      const last = r[CHECKED_KEY] as number | undefined;
      if (cancelled) return;
      if (!last || Date.now() - last > AUTO_CHECK_MS) void check();
      else {
        setCheckedAt(last);
        if (isUnpacked()) setExtension({ state: 'unpacked' });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [check]);

  const restartExtension = useCallback(() => {
    if (extension.state !== 'available') return;
    if (busy) setExtension({ state: 'waiting', version: extension.version });
    else browser.runtime.reload();
  }, [extension, busy]);

  const cancelRestart = useCallback(() => {
    if (extension.state === 'waiting') setExtension({ state: 'available', version: extension.version });
  }, [extension]);

  useEffect(() => {
    if (extension.state === 'waiting' && !busy) browser.runtime.reload();
  }, [extension.state, busy]);

  return { extension, companionOutdated, checkedAt, check: () => void check(), restartExtension, cancelRestart };
}

/** True when either part has something for the user to do. */
export function hasUpdate(u: Updates): boolean {
  return u.extension.state === 'available' || u.companionOutdated;
}

function checkedLabel(at: number | null): string {
  if (!at) return 'Not checked yet';
  const mins = Math.round((Date.now() - at) / 60_000);
  if (mins < 1) return 'Checked just now';
  if (mins < 60) return `Checked ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Checked ${hours} h ago`;
  return `Checked ${Math.round(hours / 24)} d ago`;
}

const releaseUrl = (version: string) => `https://github.com/${COMPANION_REPO}/releases/tag/v${version}`;

type Tone = 'ok' | 'warn' | 'idle' | 'err';

function Pill({ tone, children }: { tone: Tone; children: string }) {
  return (
    <span className={`update-pill ${tone}`}>
      <span className={`dot ${tone}`} aria-hidden="true" />
      {children}
    </span>
  );
}

function ExtensionIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.5 2.5h3v2a1.25 1.25 0 0 0 2.5 0v-.5h1.5v3.5h-1a1.25 1.25 0 0 0 0 2.5h1v3.5h-3.5v-1a1.25 1.25 0 0 0-2.5 0v1H3V10h1a1.25 1.25 0 0 0 0-2.5H3V4h3.5z" />
    </svg>
  );
}

function ComputerIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="3" width="11" height="7.5" rx="1.25" />
      <path d="M1 13h14" />
    </svg>
  );
}

const ON_THIS_COMPUTER = /Mac/.test(navigator.platform) ? 'on this Mac' : 'on this computer';

/** Settings → Updates. */
export function UpdatesSection({ updates, companionVersion }: { updates: Updates; companionVersion: string }) {
  const { extension: ext } = updates;
  const checking = ext.state === 'checking';
  const newest = ext.state === 'available' || ext.state === 'waiting' ? ext.version : null;
  const caption = checking ? 'Asking the Chrome Web Store…' : checkedLabel(updates.checkedAt);

  return (
    <section className="settings-section updates" aria-labelledby="set-updates">
      <div className="updates-head">
        <div className="updates-title">
          <h2 id="set-updates">Updates</h2>
          <p className="muted small">
            {caption}
            {newest && !checking && (
              <>
                {' · '}
                <a href={releaseUrl(newest)} target="_blank" rel="noreferrer">
                  What’s new in v{newest}
                </a>
              </>
            )}
          </p>
        </div>
        <button type="button" className="updates-check" disabled={checking} onClick={updates.check}>
          {checking && <Spinner size={12} />}
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>

      <ul className="updates-list" aria-label="Versions">
        <CompanionRow outdated={updates.companionOutdated} version={companionVersion} />
        <ExtensionRow update={ext} onRestart={updates.restartExtension} onCancel={updates.cancelRestart} />
      </ul>
    </section>
  );
}

function Row({
  icon,
  name,
  sub,
  action,
  children,
}: {
  icon: ReactNode;
  name: string;
  sub: string;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="update-row">
      <div className="update-row-main">
        <span className="update-icon">{icon}</span>
        <span className="update-text">
          <strong>{name}</strong>
          <span className="muted" title={sub}>
            {sub}
          </span>
        </span>
        {action}
      </div>
      {children}
    </li>
  );
}

function CompanionRow({ outdated, version }: { outdated: boolean; version: string }) {
  if (!outdated) {
    return <Row icon={<ComputerIcon />} name="Companion" sub={`v${version} · ${ON_THIS_COMPUTER}`} action={<Pill tone="ok">Up to date</Pill>} />;
  }
  return (
    <Row icon={<ComputerIcon />} name="Companion" sub={`v${version} → v${QUACK_VERSION}`} action={<Pill tone="warn">Out of date</Pill>}>
      <p className="update-note muted">Run this in a terminal, then reopen the panel:</p>
      <div className="update-command">
        <CommandBlock command={INSTALL_COMMAND} />
      </div>
    </Row>
  );
}

function ExtensionRow({
  update,
  onRestart,
  onCancel,
}: {
  update: ExtensionUpdate;
  onRestart: () => void;
  onCancel: () => void;
}) {
  const store = `v${QUACK_VERSION} · from the Chrome Web Store`;
  switch (update.state) {
    case 'unknown':
      return <Row icon={<ExtensionIcon />} name="Extension" sub={store} action={null} />;
    case 'checking':
      return <Row icon={<ExtensionIcon />} name="Extension" sub={store} action={<Pill tone="idle">Checking</Pill>} />;
    case 'current':
      return <Row icon={<ExtensionIcon />} name="Extension" sub={store} action={<Pill tone="ok">Up to date</Pill>} />;
    case 'throttled':
      return (
        <Row icon={<ExtensionIcon />} name="Extension" sub={store} action={<Pill tone="idle">Checked recently</Pill>}>
          <p className="update-note muted">Chrome only checks every few minutes. Try again shortly.</p>
        </Row>
      );
    case 'available':
      return (
        <Row
          icon={<ExtensionIcon />}
          name="Extension"
          sub={`v${QUACK_VERSION} → v${update.version}`}
          action={
            <button type="button" className="update-action" onClick={onRestart}>
              Restart to update
            </button>
          }
        >
          <p className="update-note muted">Closes this panel and clears its answers. Open it again from the toolbar.</p>
        </Row>
      );
    case 'waiting':
      return (
        <Row
          icon={<ExtensionIcon />}
          name="Extension"
          sub={`v${QUACK_VERSION} → v${update.version}`}
          action={
            <button type="button" className="update-action" onClick={onCancel}>
              Cancel
            </button>
          }
        >
          <p className="update-note warn">Quack is answering. It restarts as soon as the answer is done.</p>
        </Row>
      );
    case 'unpacked':
      return (
        <Row icon={<ExtensionIcon />} name="Extension" sub={`v${QUACK_VERSION} · loaded from a folder`} action={<Pill tone="idle">Updated by hand</Pill>}>
          <p className="update-note muted">Rebuild it, then press reload on chrome://extensions.</p>
        </Row>
      );
    case 'failed':
      return (
        <Row icon={<ExtensionIcon />} name="Extension" sub={store} action={<Pill tone="err">Couldn’t check</Pill>}>
          <p className="update-note err">{update.error}</p>
        </Row>
      );
  }
}
