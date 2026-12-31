# Architecture

Quacksteps is split into three TypeScript workspaces so the browser UI and local OS operations stay cleanly separated:

| Workspace | Path | Responsibility |
| --- | --- | --- |
| `@quacksteps/shared` | `shared/` | Wire protocol types, shared constants, and the `quack-ci` JSON report parser |
| `@quacksteps/extension` | `extension/` | Content script (`github.com`), background native-port multiplexer, and React side panel |
| `quack-companion` | `companion/` | Local Node.js native messaging host: clone lookup, git worktrees, `gh` for the PR overview and CI logs, and AI CLI adapters |

---

## System Overview

```mermaid
flowchart TB
  subgraph Browser["Chrome / Edge / Brave (Manifest V3)"]
    CS["github.content.ts<br/>PR metadata, selected lines, files, comments & Ask buttons"]
    SP["Side Panel (React)<br/>Thread UI, CI cards & review drafts"]
    BG["background.ts<br/>Multiplexes 1 native port by requestId"]
    CS -->|"PageContext"| SP
    SP <-->|"runtime.Port"| BG
  end

  subgraph Host["Local Machine (quack-companion)"]
    NM["host.ts + framing.ts<br/>32-bit LE length-prefixed JSON + validation"]
    SES["session.ts + worktree.ts<br/>Clone lookup, PR fetch & per-PR lock"]
    CHK["checks.ts<br/>gh pr checks + failed log tails"]
    ADP["Agent Adapters<br/>Cursor (ACP) / Claude Code (stream-json)"]
    NM --> SES
    NM --> CHK
    SES --> ADP
  end

  BG <-->|"Chrome Native Messaging (stdio)"| NM
  SES -->|"refs/pr-review/N"| GIT[("Local Git Clone<br/>& Detached Worktree")]
  ADP -->|"read-only cwd"| GIT
  CHK -.->|"HTTPS via gh"| GHAPI[("GitHub API")]
```

---

## Request Lifecycle

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Panel as Side Panel
  participant Host as quack-companion
  participant Git as Local Clone & Worktree
  participant Agent as Cursor / Claude CLI

  Panel->>Host: status
  Host-->>Panel: status (protocol, ready agents & models)

  User->>Panel: Ask question (or click "Check CI")
  Panel->>Host: ask { pr, agent, question, selections, task? }

  Host-->>Panel: progress (finding_repo -> fetching_pr -> preparing_worktree)
  Host->>Git: git fetch origin +pull/N/head:refs/pr-review/N
  Host->>Git: git worktree add/reset --detach ~/.quack/worktrees/.../pr-N

  opt task === "explain_ci"
    Host-->>Panel: progress (fetching_ci)
    Host->>Host: gh run view --log-failed + base-branch failure rate
  end

  Host-->>Panel: progress (starting_agent)
  Host->>Agent: Spawn / prompt in detached worktree (read-only)
  loop Streaming response
    Agent-->>Host: Text deltas & tool call updates
    Host-->>Panel: event { type: "text" | "tool" } (chunked <= 64 KB)
  end
  Host->>Git: Verify git status --porcelain is clean
  Host-->>Panel: event { type: "done", sessionId, headSha }
```

---

## PR Resolution & Worktree Isolation

1. **Clone discovery (`companion/src/repo.ts`)**: Checks `config.repoPaths` overrides first, then scans `config.scanRoots` up to 2 directory levels deep, matching `git remote get-url origin` (SSH, HTTPS, or `git://`) against `owner/repo`.
2. **PR commit resolution (`companion/src/pr.ts`)**: Fetches `+pull/<n>/head:refs/pr-review/<n>`. Uses `gh pr view` when available for `baseRefOid`, `headRefOid`, title, and body; falls back to `git fetch` + `git merge-base` when `gh` is absent.
3. **Serialized worktrees (`companion/src/worktree.ts`)**: Checks out `~/.quack/worktrees/<owner>/<repo>/pr-<n>` detached at `headSha`. Concurrent requests for the same PR wait on an in-memory promise queue (`acquireLock`).
4. **Symlink-safe line reading (`companion/src/selection.ts`)**: Resolves GitHub's `#diff-<sha256(path)>` anchors against changed files in `baseSha...headSha` and reads snippets via `git show <sha>:<path>` rather than filesystem reads. A whole file is read by the agent from the worktree; one the PR deletes is read from `baseSha`. Attached PR comments go into the prompt as untrusted data.

---

## Agent Adapters

| Adapter | CLI Invocation | Read-Only Enforcement | Follow-up Sessions |
| --- | --- | --- | --- |
| **Cursor** (`cursor.ts`, `acp.ts`) | `cursor-agent acp` (JSON-RPC 2.0 over stdio) | Requires `--sandbox` in the top-level or `acp` help. Also passes `--mode ask` and `--skip-worktree-setup` when advertised. The session is set to `ask`, with `writeTextFile: false`, `terminal: false`, and permission prompts auto-cancelled. A CLI without `--sandbox` stays unavailable and asks for an update | Keeps `AcpClient` alive in memory for 15 min (`ACP_IDLE_MS`) |
| **Claude Code** (`claude.ts`, `stream.ts`) | `claude -p --output-format stream-json --verbose` | Requires `--restricted` before starting, and always passes `--permission-mode plan`. A build without `--restricted` stays unavailable and asks for an update | Resumes via `--resume <sessionId>` |

After every turn, `session.ts` checks `git status --porcelain` in the worktree (`changedFiles`), warns if anything new was touched, and `discardWorktreeChanges` runs `git reset --hard` and `git clean -ffdx` before the lock is released. Escaping symlinks are removed before the agent starts. Every git command is run with `core.hooksPath=/dev/null` and `core.fsmonitor=false`.

---

## Security Boundaries

| Boundary | Mechanism |
| --- | --- |
| **Origin allowlist** | `startHost` checks Chrome's `chrome-extension://<id>/` argument before reading `stdin`. The store id is always allowed. The unpacked dev id is allowed only when the launcher was installed with `--dev` (`QUACK_ALLOW_DEV=1`). |
| **Overview** | Off until someone turns it on, on the home screen or in Settings (`quack.prList` in `storage.local`). `overview.ts` makes two read-only `gh api` requests. The extension starts a companion just for this with `sendNativeMessage` while the panel shows the list, never in the background, and keeps the answer in `storage.session`. That companion shows no menu bar icon and cleans up no worktrees |
| **No shell execution** | External tools (`git`, `gh`, `cursor-agent`, `claude`) run via `execFile` / `spawn` argument arrays (`exec.ts`), never a shell. Git is additionally locked to `core.hooksPath=/dev/null` and `core.fsmonitor=false`. |
| **Strict input validation** | `validate.ts` enforces length caps and regexes on all wire fields; model names, branches, session IDs, and workflow names reject leading `-` to block flag injection. Hidden organisations have to look like account names before they join a search. Commit ids from `gh` have to match a SHA before they are passed to git. CI logs are redacted before they enter a prompt. |
| **Frame bounds** | Incoming frames cap at 64 MB; outgoing text deltas split at 64 KB (`MAX_TEXT_DELTA`) to stay under Chrome's 1 MB native messaging limit. |
| **Process tree cleanup** | Subprocesses run in their own process group (`detached: true`) and are killed via `SIGTERM` → `SIGKILL` (`killTree`) on cancel or browser disconnect. |
