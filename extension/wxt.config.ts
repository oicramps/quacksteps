import { fileURLToPath } from 'node:url';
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
  hooks: {
    // Every build but the store's gets the blue icon, so a local copy is easy
    // to tell from the installed one. `yarn icons` draws both sets.
    'build:publicAssets': (_, files) => {
      if (store) return;
      for (const file of files) {
        const icon = file.relativeDest.match(/^icon[\\/](\d+\.png)$/);
        if (icon && 'absoluteSrc' in file) file.absoluteSrc = fileURLToPath(new URL(`./assets/icon-dev/${icon[1]}`, import.meta.url));
      }
    },
  },
  manifest: {
    // The name is the store listing's title (75 characters at most), so it
    // says what Quacksteps does in plain words. short_name is the brand alone.
    // Store copy lives in docs/store-listing.md; keep the two in step.
    name: store ? 'Quacksteps – Ask Claude Code or Cursor about the GitHub PRs' : 'Quacksteps (dev)',
    short_name: store ? 'Quacksteps' : 'Quacksteps (dev)',
    // The listing's summary and search snippet: 132 characters at most.
    description:
      'Reviewing a PR? Ask your own Claude Code or Cursor about it, next to the diff. It sees the whole repo, and your branch stays put.',
    homepage_url: REPO_URL,
    version: QUACK_VERSION,
    ...(!store && { key: EXTENSION_PUBLIC_KEY }),
    permissions: ['nativeMessaging', 'storage', 'sidePanel'],
    host_permissions: ['https://github.com/*'],
    action: { default_title: 'Open Quacksteps' },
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
