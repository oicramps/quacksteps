import fs from 'node:fs';
import path from 'node:path';
import type { FolderProbe, RepoOverrideCheck, RootCheck, WorkspacePrTarget, WorkspaceSaveRequest, WorkspaceStatus } from '@quacksteps/shared';
import { CONFIG_FILE, contractHome, expandHome } from './paths.ts';
import { type Config, hasConfigFile, loadConfig, saveWorkspaceConfig, setRepoPath } from './config.ts';
import { runGit } from './exec.ts';
import { log } from './log.ts';

/** Turns any GitHub remote URL (SSH, HTTPS, ssh://) into "owner/repo", lowercased. */
export function parseGitHubRemote(url: string): string | null {
  const m = url
    .trim()
    .match(/^(?:git@github\.com:|ssh:\/\/git@(?:ssh\.)?github\.com(?::\d+)?\/|https:\/\/(?:[^@/]+@)?github\.com\/|git:\/\/github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

async function originOf(dir: string): Promise<string | null> {
  const res = await runGit(['-C', dir, 'remote', 'get-url', 'origin'], { timeoutMs: 5000 });
  return res.code === 0 ? parseGitHubRemote(res.stdout) : null;
}

function isPermissionError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES';
}

function isGitDir(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, '.git'));
  } catch {
    return false;
  }
}

function isDirectoryEntry(parent: string, entry: fs.Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

/** Folders the scan never descends into. */
const SKIP_DIRS = new Set(['node_modules', 'Library', 'Pods', 'vendor']);
/** Directory listings one deep scan may make, so a huge home folder can't stall the companion. */
const DEEP_SCAN_BUDGET = 5000;

/**
 * Collects git repository directories up to `depth` levels beneath `roots`, noting any
 * folders denied by OS permissions. It does not descend into a repository it found.
 */
function candidateDirs(roots: string[], depth = 2, budget = Infinity): { dirs: string[]; blockedRoots: string[] } {
  const dirs: string[] = [];
  const blocked: string[] = [];
  let listings = 0;
  const noteBlocked = (p: string) => {
    if (!blocked.includes(p)) blocked.push(p);
    log('permission denied scanning', p);
  };

  const walk = (dir: string, level: number) => {
    if (level >= depth || listings >= budget) return;
    let entries: fs.Dirent[];
    try {
      listings++;
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (isPermissionError(err)) noteBlocked(dir);
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || !isDirectoryEntry(dir, e)) continue;
      const child = path.join(dir, e.name);
      if (isGitDir(child)) dirs.push(child);
      else walk(child, level + 1);
    }
  };

  for (const root of roots) {
    if (isGitDir(root)) dirs.push(root);
    else walk(root, 0);
  }
  return { dirs, blockedRoots: blocked };
}

/** A few repo folder names, for the panel to show what a folder holds. */
function repoNames(dirs: string[], limit = 12): string[] {
  return [...new Set(dirs.map((d) => path.basename(d)))].sort((a, b) => a.localeCompare(b)).slice(0, limit);
}

function inspectRoot(root: string): { check: RootCheck; dirs: string[] } {
  const display = contractHome(root);
  try {
    const stat = fs.statSync(root);
    if (!stat.isDirectory()) return { check: { path: display, state: 'missing', repoCount: 0 }, dirs: [] };
  } catch (err) {
    return { check: { path: display, state: isPermissionError(err) ? 'blocked' : 'missing', repoCount: 0 }, dirs: [] };
  }
  const scan = candidateDirs([root]);
  if (scan.blockedRoots.length > 0 && scan.dirs.length === 0) {
    return { check: { path: display, state: 'blocked', repoCount: 0 }, dirs: [] };
  }
  return {
    check: {
      path: display,
      state: scan.dirs.length > 0 ? 'ok' : 'empty',
      repoCount: scan.dirs.length,
      ...(scan.dirs.length > 0 && { repos: repoNames(scan.dirs) }),
    },
    dirs: scan.dirs,
  };
}

/** What a folder the user just chose holds: a single clone, or a folder of clones. Saves nothing. */
export async function probeFolder(abs: string): Promise<FolderProbe> {
  const display = contractHome(abs);
  if (isGitDir(abs)) {
    const origin = await originOf(abs);
    return { path: display, kind: 'clone', state: 'ok', repoCount: 1, repos: [path.basename(abs)], ...(origin && { origin }) };
  }
  const { check } = inspectRoot(abs);
  return { path: display, kind: 'folder', state: check.state, repoCount: check.repoCount, ...(check.repos && { repos: check.repos }) };
}

export interface CloneSearchResult {
  clone: string | null;
  blockedRoots: string[];
  overrideIssue?: string;
}

const cache = new Map<string, string>();
/** How deep the search for one PR's repo goes once the normal scan missed it. */
const DEEP_SEARCH_DEPTH = 4;

/** Finds the local clone for owner/repo and explains why discovery failed when none matches. */
export async function findCloneWithDiagnostics(config: Config, owner: string, repo: string): Promise<CloneSearchResult> {
  const key = `${owner}/${repo}`.toLowerCase();
  const blockedRoots: string[] = [];
  let overrideIssue: string | undefined;

  const override = config.repoPaths[key];
  if (override) {
    let readable = false;
    try {
      fs.statSync(override);
      readable = true;
    } catch (err) {
      if (isPermissionError(err)) {
        blockedRoots.push(override);
        overrideIssue = `Your browser does not have permission to read "${contractHome(override)}" from "repoPaths".`;
      } else {
        overrideIssue = `Configured path "${contractHome(override)}" in ~/.quack/config.json was not found.`;
      }
    }
    if (readable) {
      if (!isGitDir(override)) {
        overrideIssue = `Configured path "${contractHome(override)}" in ~/.quack/config.json is not a git repository.`;
      } else {
        const origin = await originOf(override);
        if (origin === key) return { clone: override, blockedRoots };
        if (origin === null) {
          // Allow custom SSH host aliases or differently named remotes when explicitly mapped in repoPaths.
          log('using repoPaths override with non-github.com origin:', key, override);
          return { clone: override, blockedRoots };
        }
        overrideIssue = `Configured path "${contractHome(override)}" in ~/.quack/config.json has origin "${origin}", not "${key}".`;
      }
    }
    log('repoPaths override rejected:', key, override, overrideIssue);
  }

  const cached = cache.get(key);
  if (cached && isGitDir(cached)) return { clone: cached, blockedRoots };

  const scan = candidateDirs(config.scanRoots);
  for (const r of scan.blockedRoots) {
    if (!blockedRoots.includes(r)) blockedRoots.push(r);
  }

  const checked = new Set<string>();
  for (const dir of scan.dirs) {
    checked.add(dir);
    const origin = await originOf(dir);
    if (origin) cache.set(origin, dir);
    if (origin === key) return { clone: dir, blockedRoots };
  }

  // Not in the usual two levels: look four deep before giving up (e.g. ~/code/client/team/repo).
  const deep = candidateDirs(config.scanRoots, DEEP_SEARCH_DEPTH, DEEP_SCAN_BUDGET);
  for (const dir of deep.dirs) {
    if (checked.has(dir)) continue;
    const origin = await originOf(dir);
    if (origin) cache.set(origin, dir);
    if (origin === key) return { clone: dir, blockedRoots };
  }
  return { clone: null, blockedRoots, overrideIssue };
}

/** Records a clone the companion just made so the next lookup skips the scan. */
export function rememberClone(ownerRepo: string, dir: string): void {
  cache.set(ownerRepo.toLowerCase(), dir);
}

/** Finds the local clone for owner/repo: config override first, then a scan of scanRoots. */
export async function findClone(config: Config, owner: string, repo: string): Promise<string | null> {
  return (await findCloneWithDiagnostics(config, owner, repo)).clone;
}

/** Inspects configured scanRoots, repoPaths, git availability, and optional PR match without modifying config. */
export async function inspectWorkspace(opts: { pr?: WorkspacePrTarget; configFile?: string } = {}): Promise<WorkspaceStatus> {
  const configFile = opts.configFile ?? CONFIG_FILE;
  const configured = hasConfigFile(configFile);
  const config = loadConfig(configFile);
  const gitRes = await runGit(['--version'], { timeoutMs: 5000 });
  const gitAvailable = gitRes.code === 0;

  const uniqueRepos = new Set<string>();
  const roots: RootCheck[] = [];
  for (const root of config.scanRoots) {
    const { check, dirs } = inspectRoot(root);
    roots.push(check);
    for (const d of dirs) {
      try {
        uniqueRepos.add(fs.realpathSync(d));
      } catch {
        uniqueRepos.add(path.resolve(d));
      }
    }
  }

  const overrides: RepoOverrideCheck[] = [];
  for (const [repoKey, override] of Object.entries(config.repoPaths)) {
    const display = contractHome(override);
    let readable = false;
    try {
      fs.statSync(override);
      readable = true;
    } catch (err) {
      overrides.push({ repo: repoKey, path: display, state: isPermissionError(err) ? 'blocked' : 'missing' });
    }
    if (!readable) continue;
    if (!isGitDir(override)) {
      overrides.push({ repo: repoKey, path: display, state: 'not_git' });
      continue;
    }
    const origin = await originOf(override);
    if (origin && origin !== repoKey) {
      overrides.push({ repo: repoKey, path: display, state: 'mismatch', detail: `Origin is ${origin}` });
      continue;
    }
    overrides.push({ repo: repoKey, path: display, state: 'ok' });
    try {
      uniqueRepos.add(fs.realpathSync(override));
    } catch {
      uniqueRepos.add(path.resolve(override));
    }
  }

  let prMatch: WorkspaceStatus['prMatch'];
  if (opts.pr) {
    const prKey = `${opts.pr.owner}/${opts.pr.repo}`.toLowerCase();
    const { clone, blockedRoots, overrideIssue } = await findCloneWithDiagnostics(config, opts.pr.owner, opts.pr.repo);
    const detail = clone
      ? undefined
      : overrideIssue
        ? overrideIssue
        : blockedRoots.length
          ? `Permission blocked for ${blockedRoots.map(contractHome).join(', ')}`
          : undefined;
    prMatch = {
      repo: prKey,
      found: Boolean(clone),
      ...(clone && { path: contractHome(clone) }),
      ...(detail && { detail }),
    };
    if (clone) {
      const owning = config.scanRoots.findIndex((r) => clone === r || clone.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
      if (owning >= 0) roots[owning] = { ...roots[owning], hasPr: true };
    }
  }

  return {
    configured,
    gitAvailable,
    roots,
    overrides,
    totalRepos: uniqueRepos.size,
    canOpenPrivacySettings: process.platform === 'darwin',
    housekeeping: { retentionDays: Number(config.retentionDays), maxWorktrees: Number(config.maxWorktrees) },
    worktreeRoot: contractHome(config.worktreeRoot),
    ...(prMatch && { prMatch }),
  };
}

/** Updates workspace config (adding a root/clone, or replacing scanRoots/repoPaths) and re-tests it. */
export async function saveWorkspace(
  req: Pick<WorkspaceSaveRequest, 'scanRoots' | 'addPath' | 'repoPaths' | 'pr' | 'housekeeping'>,
  configFile = CONFIG_FILE,
): Promise<{ workspace: WorkspaceStatus; error?: string; notice?: string }> {
  cache.clear();
  let notice: string | undefined;

  if (req.scanRoots !== undefined || req.repoPaths !== undefined || req.housekeeping !== undefined) {
    saveWorkspaceConfig({ scanRoots: req.scanRoots, repoPaths: req.repoPaths, housekeeping: req.housekeeping }, configFile);
  }

  if (req.addPath !== undefined) {
    const cleaned = req.addPath.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    if (!cleaned) {
      return { workspace: await inspectWorkspace({ pr: req.pr, configFile }), error: 'Enter a folder path.' };
    }
    const abs = path.resolve(expandHome(cleaned));
    const display = contractHome(abs);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch (err) {
      const error = isPermissionError(err)
        ? `Your browser does not have permission to read "${display}". Allow it in System Settings → Privacy & Security → Files and Folders, restart the browser, and try again.`
        : `Folder not found: ${display}`;
      return { workspace: await inspectWorkspace({ pr: req.pr, configFile }), error };
    }
    if (!stat.isDirectory()) {
      return { workspace: await inspectWorkspace({ pr: req.pr, configFile }), error: `"${display}" is not a directory.` };
    }

    const hadConfig = hasConfigFile(configFile);
    const current = loadConfig(configFile);
    // The first folder the user chooses replaces the built-in guesses instead of joining them.
    const defaultActiveRoots = () => (hadConfig ? undefined : []);

    if (isGitDir(abs)) {
      const origin = await originOf(abs);
      if (req.pr) {
        const prKey = `${req.pr.owner}/${req.pr.repo}`.toLowerCase();
        if (origin && origin !== prKey) {
          return {
            workspace: await inspectWorkspace({ pr: req.pr, configFile }),
            error: `"${display}" has origin "${origin}", not "${prKey}".`,
          };
        }
        saveWorkspaceConfig({ scanRoots: defaultActiveRoots(), repoPaths: { [prKey]: abs } }, configFile);
        notice = `Linked ${prKey} → ${display}`;
      } else if (origin) {
        saveWorkspaceConfig({ scanRoots: defaultActiveRoots(), repoPaths: { [origin]: abs } }, configFile);
        notice = `Linked ${origin} → ${display}`;
      } else {
        return {
          workspace: await inspectWorkspace({ pr: req.pr, configFile }),
          error: `"${display}" doesn’t have a github.com origin. Open a PR for it first, or run: ~/.quack/bin/quack-companion link "${display}" owner/repo`,
        };
      }
    } else {
      const probed = inspectRoot(abs);
      if (probed.check.state === 'blocked') {
        return {
          workspace: await inspectWorkspace({ pr: req.pr, configFile }),
          error: `Your browser does not have permission to read "${display}". Allow it in System Settings → Privacy & Security → Files and Folders, restart the browser, and try again.`,
        };
      }
      const baseRoots = hadConfig ? current.scanRoots : defaultActiveRoots()!;
      saveWorkspaceConfig({ scanRoots: [...baseRoots, abs] }, configFile);
      notice =
        probed.check.repoCount > 0
          ? `Added ${display} (${probed.check.repoCount} ${probed.check.repoCount === 1 ? 'repo' : 'repos'} found)`
          : `Saved ${display}, but 0 git repositories were found inside (searched 2 levels deep).`;
    }
  }

  return {
    workspace: await inspectWorkspace({ pr: req.pr, configFile }),
    ...(notice && { notice }),
  };
}

/** Links a local git clone to `"owner/repo"` in config.json (auto-detecting `origin` when omitted). */
export async function linkClone(targetPath: string, ownerRepo?: string, configFile?: string): Promise<{ key: string; path: string }> {
  const abs = path.resolve(expandHome(targetPath));
  if (!isGitDir(abs)) throw new Error(`"${abs}" is not a git repository.`);

  let key: string;
  if (ownerRepo) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(ownerRepo)) {
      throw new Error(`Invalid repository "${ownerRepo}". Expected "owner/repo".`);
    }
    key = ownerRepo.toLowerCase();
  } else {
    const detected = await originOf(abs);
    if (!detected) {
      throw new Error('Could not detect "owner/repo" from origin. Pass it explicitly: quack-companion link <path> <owner/repo>');
    }
    key = detected;
  }

  setRepoPath(key, abs, configFile);
  cache.set(key, abs);
  return { key, path: abs };
}
