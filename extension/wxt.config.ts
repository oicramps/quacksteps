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
    // The name is the store listing's title (75 characters at most), so it
    // says what Quacksteps does in plain words. short_name is the brand alone.
    // Store copy lives in docs/store-listing.md; keep the two in step.
    name: "Quacksteps – Ask Claude Code or Cursor about the PR you're reading",
    short_name: 'Quacksteps',
    // The listing's summary and search snippet: 132 characters at most.
    description:
      'Reviewing a PR? Ask your own Claude Code or Cursor about it, next to the diff. It sees the whole repo, and your branch stays put.',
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
