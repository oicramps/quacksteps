import { defineConfig } from 'wxt';
import { EXTENSION_PUBLIC_KEY, QUACK_VERSION } from '@quacksteps/shared';

// The store rejects a manifest key and assigns its own id, so store builds
// (QUACK_STORE=1) leave it out and go to their own folder. Every other build
// keeps the key, so the unpacked id matches the companion's allow list.
const store = process.env.QUACK_STORE === '1';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Not a dot-folder, so the browser's Load unpacked dialog shows it.
  outDir: store ? 'dist/store' : 'dist',
  manifest: {
    name: 'Quacksteps',
    description:
      'Ask your local Claude Code or Cursor about any GitHub PR with full repo context—no stashing or branch switching required.',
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
