import type { CodeSelection, CompanionMessage, ExtensionMessage } from '@quacksteps/shared';
import type { FileTarget, RevealResult } from './github';
import type { PageContext } from './page';

/** Side panel -> background, over the panel's port. */
export type ToBackground = { kind: 'send'; message: ExtensionMessage };

/** Background -> side panel, over the panel's port. */
export type FromBackground =
  | { kind: 'companion'; message: CompanionMessage }
  | { kind: 'disconnected'; error: string; requestIds: string[] };

/** Sent to a GitHub tab's content script with tabs.sendMessage. */
export type TabRequest =
  | { kind: 'get-context' }
  | { kind: 'get-selection' }
  /** Opens GitHub's comment box for these lines, or the conversation's box when null. */
  | { kind: 'open-comment'; selection: CodeSelection | null }
  /** Scrolls the PR's diff to a file (and lines), switching the tab to Files changed if needed. Answers a RevealResult. */
  | ({ kind: 'reveal-file' } & FileTarget);

export type { RevealResult };

/** One-off runtime messages between the content script, background and side panel. */
export type RuntimeMessage =
  | { kind: 'page-context'; context: PageContext }
  | { kind: 'attach'; tabId: number; selection: CodeSelection | null }
  /** A panel finished loading; the background answers with a selection waiting for its tab, if any. */
  | { kind: 'panel-ready'; tabId: number }
  /** The in-page "Ask Quacksteps" button was clicked; opens the side panel with the selection. */
  | { kind: 'ask-selection'; selection: CodeSelection }
  /** Read GitHub for the overview again; answered when it is stored. Without `force`, a fresh enough result is kept. */
  | { kind: 'refresh-attention'; force: boolean };
