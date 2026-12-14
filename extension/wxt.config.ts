import { defineConfig } from 'wxt';
import { EXTENSION_PUBLIC_KEY, QUACK_VERSION, REPO_URL } from '@quacksteps/shared';

// The store rejects a manifest key and assigns its own id, so store builds
// (QUACK_STORE=1) leave it out and go to their own folder. Every other build
// keeps the key, so the unpacked id matches the companion's allow list.
const store = process.env.QUACK_STORE === '1';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Not a dot-folder, so the browser's Load unpacked dialog shows it.
  outDir: store ? 'dist/store' : 'dist',
  manifest: {
    // The name is the store listing's title, so it carries the words people
    // search for (75 characters at most). short_name is the brand on its own.
    name: 'Quacksteps – Ask Claude Code & Cursor about GitHub PRs',
    short_name: 'Quacksteps',
    // The listing's summary and search snippet: 132 characters at most.
    description:
      'AI code review for GitHub PRs: ask your local Claude Code or Cursor with full repo context. No stashing or switching branches.',
    homepage_url: REPO_URL,
    version: QUACK_VERSION,
    ...(!store && { key: EXTENSION_PUBLIC_KEY }),
    permissions: ['nativeMessaging', 'storage', 'sidePanel'],
    host_permissions: ['https://github.com/*'],
    // The background sets the title per tab; this is what non-GitHub tabs show.
    action: { default_title: 'Quacksteps works on GitHub. Open a pull request on github.com to ask about it.' },
    commands: {
      'ask-about-selection': {
        suggested_key: { default: 'Ctrl+Shift+K', mac: 'Command+Shift+K' },
        description: 'Ask Quacksteps about the selected code',
      },
    },
  },
  webExt: {
    startUrls: ['https://github.com/ProjetoParcas/mynah/pull/14/files'],
  },
});
