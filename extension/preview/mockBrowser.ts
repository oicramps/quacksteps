// Just the parts of the extension API the panel touches.
const store: Record<string, unknown> = {};
type Listener = (changes: Record<string, { newValue?: unknown }>) => void;
const listeners = new Set<Listener>();

/** What the preview pretends Chrome reports about the extension. */
export const fakeRuntime = {
  version: '0.0.0',
  unpacked: false,
  check: { status: 'no_update', version: '' } as { status: 'no_update' | 'update_available' | 'throttled'; version: string },
};

export function seedStorage(values: Record<string, unknown>) {
  Object.assign(store, values);
}

export const browser = {
  runtime: {
    async sendMessage(message: unknown) {
      console.log('to background', message);
      await new Promise((r) => setTimeout(r, store['preview.busy'] ? 1e9 : 300));
    },
    getManifest() {
      return { version: fakeRuntime.version, ...(!fakeRuntime.unpacked && { update_url: 'https://clients2.google.com/service/update2/crx' }) };
    },
    async requestUpdateCheck() {
      await new Promise((r) => setTimeout(r, 600));
      return fakeRuntime.check;
    },
    reload() {
      console.log('runtime.reload');
      document.body.innerHTML = '<p style="font: 14px sans-serif; padding: 24px">The extension restarted.</p>';
    },
  },
  storage: {
    session: {
      onChanged: { addListener() {}, removeListener() {} },
      async get(key: string) {
        return { [key]: store[key] };
      },
    },
    local: {
      async get(key: string) {
        return { [key]: store[key] };
      },
      async set(values: Record<string, unknown>) {
        Object.assign(store, values);
        const changes = Object.fromEntries(Object.entries(values).map(([k, newValue]) => [k, { newValue }]));
        for (const fn of listeners) fn(changes);
      },
      onChanged: {
        addListener: (fn: Listener) => void listeners.add(fn),
        removeListener: (fn: Listener) => void listeners.delete(fn),
      },
    },
  },
  tabs: {
    async update(...args: [number, { url?: string }] | [{ url?: string }]) {
      console.log('navigate to', args.at(-1));
    },
    async sendMessage(tabId: number, message: unknown) {
      console.log('to tab', tabId, message);
      return true;
    },
  },
};
