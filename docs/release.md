# Releasing Quacksteps & Privacy Policy

Quacksteps ships two artifacts synchronized to a single `QUACK_VERSION` in `shared/src/constants.ts`:

- **Browser extension (`@quacksteps/extension`)**: Chrome Web Store (`hkdgklakkcffcmegdagdoigpaefhlipj`) and Edge Add-ons.
- **Local companion (`quack-companion`)**: npm registry (`npx quack-companion@latest install`), the repository's GitHub Packages page (`@oicramps/quack-companion`), and GitHub Releases (`install.sh`, `quack-companion.cjs`, `.sha256`, `.tgz`).

> **Note on `PROTOCOL_VERSION`**: Bump `QUACK_VERSION` on every release. Bump `PROTOCOL_VERSION` **only** when a wire-protocol change breaks compatibility between the extension and an already-installed companion.

---

## Automated Release Pipeline

```mermaid
flowchart LR
  PR["Pull Request"] --> CI["ci.yml<br/>Test, Typecheck & Build"]
  CI --> MERGE["Merge to main"]
  MERGE --> CHECK{"GitHub Release<br/>v(QUACK_VERSION)<br/>already exists?"}
  CHECK -->|"Yes"| SKIP["Exit cleanly<br/>(no-op)"]
  CHECK -->|"No (version bumped)"| REL["build job<br/>(test, typecheck, artifacts)"]
  REL --> GHR["github-release<br/>(tag + install.sh + bundle + zips)"]
  REL --> NPM["npm<br/>(OIDC Trusted Publishing)"]
  REL --> GHPKG["github-packages<br/>(@owner/quack-companion)"]
  REL --> CWS["chrome<br/>(wxt submit)"]
  REL --> EDGE["edge<br/>(wxt submit)"]
```

Each target is its own job, so one failing target doesn't stop the others. Every job skips work that is already done (existing tag, published version, pending store review), so retrying never needs a version bump.

### Retrying a Failed Release

- **Same run**: open the run in Actions and choose **Re-run failed jobs**. Only the failed targets run again, using the same build.
- **New run**: Actions → **Release** → **Run workflow** on `main`. This always releases the current `QUACK_VERSION`, and targets that already have it skip themselves.

A push to `main` alone won't retry, because the GitHub Release for that version already exists.

### Shipping a New Version (Day-to-Day)

1. On a branch, bump `QUACK_VERSION` in `shared/src/constants.ts` (e.g. `'0.2.1'`). *(Workspace `package.json` versions are synced automatically during the release workflow.)*
2. Open a PR into `main` and wait for `CI` (`ci.yml`) to pass.
3. **Merge the PR**. `release.yml` automatically tags `v0.2.1`, creates the GitHub Release, publishes `quack-companion@0.2.1` to npm, publishes `@oicramps/quack-companion@0.2.1` to GitHub Packages (so it shows on the repository Packages tab), and submits the new extension `.zip` to the Chrome Web Store for review.

*(Avoid merging a second `QUACK_VERSION` bump while an earlier Chrome Web Store submission is still `Pending Review`, as the Web Store API blocks new uploads until the pending review finishes or is cancelled.)*

---

## One-Time Repository Setup

### 1. npm OIDC Trusted Publishing (No `NPM_TOKEN` Secret Needed)
Configured at `https://www.npmjs.com/package/quack-companion/access` under **Trusted Publisher (GitHub Actions)**:
- **Owner**: `oicramps` | **Repository**: `quacksteps` | **Workflow**: `release.yml` | **Environment**: empty | **Allow `npm publish`**: enabled.

The `npm` job fails with `404 Not Found - PUT https://registry.npmjs.org/quack-companion` when any of these fields don't match the run exactly; npm then publishes anonymously. Its verbose log shows the OIDC exchange and why it was refused.

### 2. GitHub Actions Secrets
Configured at `Settings -> Secrets and variables -> Actions`:

| Secret | Purpose |
| --- | --- |
| `CHROME_EXTENSION_ID` | Chrome Web Store item ID (`hkdgklakkcffcmegdagdoigpaefhlipj`) |
| `CHROME_CLIENT_ID` | Google Cloud OAuth 2.0 Web Application Client ID |
| `CHROME_CLIENT_SECRET` | Google Cloud OAuth 2.0 Client Secret |
| `CHROME_REFRESH_TOKEN` | Refresh token for scope `https://www.googleapis.com/auth/chromewebstore` |

*(Optional Edge Add-ons secrets: `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY`.)*

### 3. Building Store Assets Locally

```sh
yarn workspace @quacksteps/extension zip       # Builds keyless store zip in extension/dist/store/
yarn workspace @quacksteps/extension preview   # Starts preview server for 1280x800 screenshots
yarn workspace @quacksteps/extension icons     # Regenerates extension/public/icon/*.png
```

---

## Store Listing Reference

The listing's title, summary, detailed description and single-purpose statement are in **[store-listing.md](store-listing.md)**, ready to paste into the dashboard.

| Permission | Justification |
| --- | --- |
| `nativeMessaging` | Communicates with the local companion process (`quack-companion`) that runs the user's installed AI CLI. |
| `sidePanel` | Displays the Quacksteps UI in the browser's side panel next to the pull request. |
| `storage` | Stores selected agent/model preferences and recently queried pull requests locally in `chrome.storage.local`. |
| `https://github.com/*` | Reads PR metadata, selected diff lines, and the files and comments you ask about from the active GitHub tab, and renders the in-page Ask Quacksteps buttons. |

### Tracking installs

The store's analytics (Developer Dashboard → Analytics) count installs per `utm_source`. Every link to the listing carries one:

| Where | `utm_source` | `utm_medium` |
| --- | --- | --- |
| Root README (install link, badges) | `github` | `readme`, `readme-badge` |
| npm package page and companion README | `npm` | `package`, `readme` |
| Rate link in the extension's Settings | `extension` | `settings` |

Use a new `utm_source` for each new place you post a link (for example `reddit`, `hn`, `producthunt`), and add it here. `storeUrl()` in `shared/src/constants.ts` builds these links in code.

Also turn on in the dashboard once: **Store listing → Google Analytics** (opt in), so the listing page's traffic and referrers show in GA4.

---

## Privacy Policy

Quacksteps consists of a browser extension and an open-source local companion program (`quack-companion`) that run on your computer.

- **Data read by the extension**: On `github.com` pull request pages, Quacksteps reads the open pull request's repository owner and name, pull request number, title, commit SHA, any diff lines you select, and any file path or review comment (with its author and replies) you choose to ask about. It stores your chosen AI agent, model preference, and recently queried pull requests locally on your device (`chrome.storage.local`).
- **Local processing**: The companion runs locally on your machine using your local git clone and your authenticated GitHub CLI (`gh`), to inspect failing checks and, only if you turn it on, to list the open pull requests that need your attention. That list is off by default, is read from GitHub only while the side panel shows it, is kept in memory, and is gone when you turn it off or close the browser. Only the names of its organizations are stored locally, so you can choose whose pull requests to show. It invokes the local AI CLI you selected (Cursor or Claude Code) with your question and relevant repository context. Subsequent handling of that data is governed by the AI tool and account you configured.
- **Menu bar**: On macOS, while the side panel is open, a menu bar icon shows the repository, pull request number, and current step only, on the local machine.
- **No servers or telemetry**: Quacksteps operates no backend servers, requires no Quacksteps account, collects no analytics or usage telemetry, and does not sell, transmit, or share user data.
- **Uninstall feedback**: After the extension is uninstalled, the browser opens an optional feedback form on GitHub with only the extension version filled in. Nothing is sent unless you choose to submit it, and submitting it posts a public GitHub issue under your account.
- **Data removal**: Uninstalling the browser extension deletes all locally stored preferences. Running `npx quack-companion uninstall` removes the native messaging registration and `~/.quack/bin`. Running `npx quack-companion prune` (also applied when the companion starts) deletes `pr-<n>` review worktrees under `~/.quack/worktrees` that are older than `retentionDays` (default 7) and, if more than `maxWorktrees` (default 20) remain, the oldest past that cap.
