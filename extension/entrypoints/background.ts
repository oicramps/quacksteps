import type { Browser } from 'wxt/browser';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import type { CodeSelection, CompanionMessage, ExtensionMessage } from '@quacksteps/shared';
import { HOST_NAME, QUACK_VERSION, uninstallFeedbackUrl } from '@quacksteps/shared';
import type { FromBackground, RuntimeMessage, TabRequest, ToBackground } from '../lib/messages';

type Port = Browser.runtime.Port;

const isGitHub = (url: string | undefined) => !!url && /^https:\/\/github\.com(\/|$)/.test(url);
const ON_GITHUB_TITLE = 'Open Quacksteps';
const OFF_GITHUB_TITLE = 'Quacksteps works on GitHub. Open a pull request on github.com to ask about it.';

export default defineBackground(() => {
  // After an uninstall, Chrome opens a short feedback form on GitHub. Only the
  // version is filled in, and nothing is sent unless the person submits it.
  browser.runtime.setUninstallURL(uninstallFeedbackUrl(QUACK_VERSION)).catch(() => {});

  // Each GitHub tab gets its own side panel, which stays with that tab and
  // hides when another tab is in front. There is no window-wide panel.
  // Earlier versions set openPanelOnActionClick, and Chrome keeps that
  // setting, so it is switched off explicitly.
  browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  browser.sidePanel.setOptions({ enabled: false }).catch(() => {});

  // The toolbar icon works only on github.com. Elsewhere it is greyed out,
  // and its tooltip says why.
  browser.action.disable().catch(() => {});
  const syncAction = (tabId: number, url: string | undefined) => {
    const on = isGitHub(url);
    (on ? browser.action.enable(tabId) : browser.action.disable(tabId)).catch(() => {});
    browser.action.setTitle({ tabId, title: on ? ON_GITHUB_TITLE : OFF_GITHUB_TITLE }).catch(() => {});
  };
  browser.tabs.query({}).then((tabs) => {
    for (const tab of tabs) if (tab.id !== undefined) syncAction(tab.id, tab.url);
  });
  browser.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.url || info.status === 'loading') syncAction(tabId, tab.url);
  });

  // Both calls must start before anything asynchronous, or Chrome no longer
  // treats sidePanel.open as part of the user's click or keypress.
  const openPanel = (tab: Browser.tabs.Tab) => {
    if (tab.id === undefined) return;
    browser.sidePanel.setOptions({ tabId: tab.id, path: `sidepanel.html?tabId=${tab.id}`, enabled: true }).catch(() => {});
    browser.sidePanel.open({ tabId: tab.id }).catch(() => {});
  };
  browser.action.onClicked.addListener((tab) => {
    if (isGitHub(tab.url)) openPanel(tab);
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
