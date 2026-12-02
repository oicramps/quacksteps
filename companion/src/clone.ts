import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkspacePrTarget } from '@quacksteps/shared';
import { loadConfig } from './config.ts';
import { GIT_LOCKDOWN, childEnv, findBinary, run } from './exec.ts';
import { log } from './log.ts';
import { contractHome, expandHome } from './paths.ts';
import { rememberClone } from './repo.ts';

const CLONE_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_EVERY_MS = 250;

export interface CloneResult {
  path?: string;
  error?: string;
  command?: string;
}

export type CloneProgress = (phase: string, percent?: number) => void;

interface Attempt {
  file: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
}

/** Reads "Receiving objects:  62% (…)" style lines from git's stderr. */
export function parseCloneProgress(line: string): { phase: string; percent?: number } | null {
  const m = line.trim().match(/^(?:remote:\s*)?([A-Za-z][A-Za-z ]+?):\s+(\d{1,3})%/);
  if (!m) return null;
  return { phase: m[1], percent: Math.min(100, Number(m[2])) };
}

/** Turns git's stderr into one plain sentence for the panel. */
export function cloneErrorMessage(stderr: string): string {
  if (/Repository not found|Could not resolve to a Repository|could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled|access denied/i.test(stderr)) {
    return 'GitHub says this account can’t see the repo. If it’s private, sign in to git with an account that has access, then try again.';
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Network is unreachable/i.test(stderr)) {
    return 'Couldn’t reach GitHub. Check your connection, then try again.';
  }
  if (/No space left on device/i.test(stderr)) return 'The disk is full. Free some space, then try again.';
  const last = stderr
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !parseCloneProgress(l))
    .at(-1);
  return last ? `git clone failed: ${last}` : 'git clone failed.';
}

async function ghReady(gh: string): Promise<boolean> {
  const res = await run(gh, ['auth', 'status', '--hostname', 'github.com'], { timeoutMs: 10_000 });
  return res.code === 0;
}

function runAttempt(attempt: Attempt, signal: AbortSignal, onProgress: CloneProgress): Promise<{ ok: boolean; stderr: string; aborted: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(attempt.file, attempt.args, { env: attempt.env ?? childEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let lastSent = 0;
    let lastPhase = '';
    const kill = () => child.kill('SIGTERM');
    const timer = setTimeout(kill, CLONE_TIMEOUT_MS);
    signal.addEventListener('abort', kill, { once: true });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16_000);
      for (const line of chunk.split(/[\r\n]+/)) {
        const p = parseCloneProgress(line);
        if (!p) continue;
        const now = Date.now();
        if (p.phase !== lastPhase || now - lastSent >= PROGRESS_EVERY_MS) {
          lastPhase = p.phase;
          lastSent = now;
          onProgress(p.phase, p.percent);
        }
      }
    });
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      resolve({ ok, stderr, aborted: signal.aborted });
    };
    child.on('error', (err) => {
      stderr += `\n${String(err)}`;
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

function removePartial(dest: string): void {
  try {
    fs.rmSync(dest, { recursive: true, force: true });
  } catch (err) {
    log('could not remove partial clone', dest, String(err));
  }
}

/**
 * Clones github.com/<owner>/<repo> into `into`, which must be one of the configured
 * code folders. Uses gh when it is signed in, otherwise HTTPS, then SSH. Never prompts.
 */
export async function cloneRepo(
  target: WorkspacePrTarget,
  into: string,
  signal: AbortSignal,
  onProgress: CloneProgress,
  configFile?: string,
): Promise<CloneResult> {
  const config = loadConfig(configFile);
  const root = path.resolve(expandHome(into));
  const key = `${target.owner}/${target.repo}`.toLowerCase();
  const sshUrl = `git@github.com:${target.owner}/${target.repo}.git`;
  if (!config.scanRoots.some((r) => path.resolve(r) === root)) {
    return { error: 'Choose one of your code folders to clone into.' };
  }
  try {
    if (!fs.statSync(root).isDirectory()) return { error: `${contractHome(root)} is not a folder.` };
  } catch {
    return { error: `${contractHome(root)} doesn’t exist anymore. Choose another code folder in Settings.` };
  }

  let dest = path.join(root, target.repo);
  if (fs.existsSync(dest)) dest = path.join(root, `${target.repo}-${target.owner}`);
  const command = `git clone ${sshUrl} ${contractHome(dest)}`;
  if (fs.existsSync(dest)) {
    return { error: `${contractHome(dest)} already exists. Choose it with “It’s somewhere else”, or clone by hand.`, command };
  }

  const gitArgs = [...GIT_LOCKDOWN, 'clone', '--progress'];
  const attempts: Attempt[] = [];
  const gh = findBinary(['gh']);
  if (gh && (await ghReady(gh))) {
    attempts.push({ file: gh, args: ['repo', 'clone', `${target.owner}/${target.repo}`, dest, '--', '--progress'] });
  } else {
    attempts.push({ file: 'git', args: [...gitArgs, `https://github.com/${target.owner}/${target.repo}.git`, dest] });
    attempts.push({
      file: 'git',
      args: [...gitArgs, sshUrl, dest],
      env: { ...childEnv(), GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new' },
    });
  }

  onProgress('Starting');
  let stderr = '';
  for (const attempt of attempts) {
    if (signal.aborted) break;
    const res = await runAttempt(attempt, signal, onProgress);
    if (res.ok) {
      rememberClone(key, dest);
      log('cloned', key, 'into', dest);
      return { path: contractHome(dest) };
    }
    removePartial(dest);
    stderr = res.stderr;
    if (res.aborted) return { error: 'Clone cancelled.', command };
    log('clone attempt failed', attempt.file, stderr.trim().split('\n').at(-1));
  }
  if (signal.aborted) return { error: 'Clone cancelled.', command };
  return { error: cloneErrorMessage(stderr), command };
}
