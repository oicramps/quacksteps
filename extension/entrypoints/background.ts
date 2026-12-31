import type { Browser } from 'wxt/browser';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import type { CodeSelection, CompanionMessage, ExtensionMessage } from '@quacksteps/shared';
import { HOST_NAME, QUACK_VERSION, uninstallFeedbackUrl } from '@quacksteps/shared';
import { PR_LIST_STATE_KEY, type PrListState, HIDDEN_ORGS_KEY, KNOWN_ORGS_KEY, PR_LIST_ON_KEY, nextState } from '../lib/prList';
import { isGitHub } from '../lib/github';
import type { FromBackground, RuntimeMessage, TabRequest, ToBackground } from '../lib/messages';

type Port = Browser.runtime.Port;

/** Showing the overview reads GitHub again only if the last read is older than this. */
const PANEL_REFRESH_MS = 20_000;

export default defineBackground(() => {
  // After an uninstall, Chrome opens a short feedback form on GitHub. Only the
  // version is filled in, and nothing is sent unless the person submits it.
  browser.runtime.setUninstallURL(uninstallFeedbackUrl(QUACK_VERSION)).catch(() => {});

  // Each tab gets its own side panel, which stays with that tab and
  // hides when another tab is in front. There is no window-wide panel.
  // Earlier versions set openPanelOnActionClick, and Chrome keeps that
  // setting, so it is switched off explicitly.
  browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  browser.sidePanel.setOptions({ enabled: false }).catch(() => {});

  // The icon opens the panel on any page: the overview is useful everywhere.
  // Earlier versions disabled it outside GitHub, so it is enabled explicitly.
  browser.action.enable().catch(() => {});

  // What needs attention: only once someone turns the PR list on. Read by a
  // companion started just for that, when a panel asks, and kept in memory
  // (storage.session) until the list is turned off or the browser closes.
  const listOn = async () => (await browser.storage.local.get(PR_LIST_ON_KEY))[PR_LIST_ON_KEY] === true;
  const readPrList = async () => (await browser.storage.session.get(PR_LIST_STATE_KEY))[PR_LIST_STATE_KEY] as PrListState | undefined;
  const readList = async (key: string) => ((await browser.storage.local.get(key))[key] as string[] | undefined) ?? [];
  const askOverview = (hiddenOrgs: string[]) => () =>
    browser.runtime.sendNativeMessage(HOST_NAME, { type: 'overview', requestId: crypto.randomUUID(), hiddenOrgs } satisfies ExtensionMessage) as Promise<CompanionMessage>;
  let refreshing: Promise<void> | null = null;
  const refreshPrList = (maxAge: number): Promise<void> => {
    // A forced read (the button, or a settings change) must not settle for one already under way.
    if (refreshing) return maxAge === 0 ? refreshing.then(() => refreshPrList(0)) : refreshing;
    refreshing = (async () => {
      if (!(await listOn())) return;
      const previous = await readPrList();
      if (!previous || Date.now() - previous.checkedAt >= maxAge) {
        const state = await nextState(askOverview(await readList(HIDDEN_ORGS_KEY)), previous);
        if (!(await listOn())) return; // Turned off while it was being read.
        const known = await readList(KNOWN_ORGS_KEY);
        const found = [...(state.data?.owners ?? []).map((o) => o.name), ...(state.data?.ssoOrgs ?? [])].filter((o) => !known.includes(o));
        if (found.length) await browser.storage.local.set({ [KNOWN_ORGS_KEY]: [...known, ...new Set(found)].sort((a, b) => a.localeCompare(b)) });
        // Last, because Settings reads both when this changes.
        await browser.storage.session.set({ [PR_LIST_STATE_KEY]: state });
      }
    })()
      .catch(() => {})
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  };
  browser.storage.local.onChanged.addListener((changes) => {
    if (HIDDEN_ORGS_KEY in changes) void refreshPrList(0);
    if (PR_LIST_ON_KEY in changes) {
      if (changes[PR_LIST_ON_KEY].newValue === true) void refreshPrList(PANEL_REFRESH_MS);
      else void browser.storage.session.remove(PR_LIST_STATE_KEY);
    }
  });

  // Both calls must start before anything asynchronous, or Chrome no longer
  // treats sidePanel.open as part of the user's click or keypress.
  const openPanel = (tab: Browser.tabs.Tab) => {
    if (tab.id === undefined) return;
    browser.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tabId=${tab.id}`, enabled: true }).catch(() => {});
    browser.sidePanel.open({ tabId: tab.id }).catch(() => {});
  };
  browser.action.onClicked.addListener((tab) => {
    openPanel(tab);
  });

  // Cmd/Ctrl+Shift+K and the in-page "Ask Quacksteps" button open the panel and attach
  // the selected diff lines.
  let pendingAttach: { tabId: number; selection: CodeSelection | null } | null = null;

  const attach = (tabId: number, selection: CodeSelection | null) => {
    pendingAttach = { tabId, selection };
    // Reaches the panel if it was already open; otherwise it asks on load.
    browser.runtime.sendMessage({ kind: 'attach', ...pendingAttach } satisfies RuntimeMessage).catch(() => {});
  };

  browser.commands.onCommand.addListener((command, tab) => {
    if (command !== 'ask-about-selection' || tab?.id === undefined || !isGitHub(tab.url)) return;
    const tabId = tab.id;
    openPanel(tab);
    browser.tabs
      .sendMessage(tabId, { kind: 'get-selection' } satisfies TabRequest)
      .catch(() => null)
      .then((selection) => attach(tabId, (selection as CodeSelection | null) ?? null));
  });

  browser.runtime.onMessage.addListener((msg: RuntimeMessage, sender, sendResponse) => {
    if (msg?.kind === 'ask-selection' && sender.tab?.id !== undefined) {
      openPanel(sender.tab);
      attach(sender.tab.id, msg.selection);
    } else if (msg?.kind === 'panel-ready') {
      // Only the panel of the tab the selection came from takes it.
      const match = pendingAttach?.tabId === msg.tabId ? pendingAttach : null;
      sendResponse(match);
      if (match) pendingAttach = null;
    } else if (msg?.kind === 'refresh-pr-list') {
      refreshPrList(msg.force ? 0 : PANEL_REFRESH_MS).then(() => sendResponse(true));
      return true; // Answered later.
    }
    return false;
  });

  // Multiplex a single native messaging port across all open side panels.
  // Opens on first request and disconnects when the last panel closes.
  let native: Port | null = null;
  const panels = new Set<Port>();
  /** Maps in-flight `requestId` -> originating side panel port. */
  const owners = new Map<string, Port>();

  const post = (port: Port, message: FromBackground) => {
    try {
      port.postMessage(message);
    } catch {
      panels.delete(port);
    }
  };

  function openNative(): Port {
    if (native) return native;
    const port = browser.runtime.connectNative(HOST_NAME);
    port.onMessage.addListener((msg: CompanionMessage) => {
      const owner = owners.get(msg.requestId);
      if (!owner) return;
      post(owner, { kind: 'companion', message: msg });
      const finished =
        (msg.type === 'status' && !msg.pending?.length) ||
        msg.type === 'workspace' ||
        msg.type === 'checks' ||
        msg.type === 'folder_picked' ||
        msg.type === 'cloned' ||
        msg.type === 'action_result' ||
        (msg.type === 'event' && (msg.event.type === 'done' || msg.event.type === 'error'));
      if (finished) owners.delete(msg.requestId);
    });
    port.onDisconnect.addListener(() => {
      const error = browser.runtime.lastError?.message ?? 'The companion stopped.';
      native = null;
      for (const panel of panels) post(panel, { kind: 'disconnected', error, requestIds: [...owners.keys()] });
      owners.clear();
    });
    native = port;
    return port;
  }

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'quack-panel') return;
    panels.add(port);

    port.onMessage.addListener((msg: ToBackground) => {
      if (msg.kind !== 'send') return;
      const message: ExtensionMessage = msg.message;
      // Every request that gets a reply is routed back to the panel that sent it.
      if (message.type !== 'cancel' && message.type !== 'close_session') owners.set(message.requestId, port);
      try {
        openNative().postMessage(message);
      } catch (err) {
        owners.delete(message.requestId);
        post(port, { kind: 'disconnected', error: String(err), requestIds: [message.requestId] });
      }
    });

    // Side panel closed: stop its agents.
    port.onDisconnect.addListener(() => {
      panels.delete(port);
      for (const [requestId, owner] of owners) {
        if (owner !== port) continue;
        owners.delete(requestId);
        native?.postMessage({ type: 'cancel', requestId } satisfies ExtensionMessage);
      }
      if (panels.size === 0 && native) {
        native.disconnect();
        native = null;
      }
    });
  });
});
