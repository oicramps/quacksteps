import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childEnv, findBinary } from './exec.ts';
import { HOME } from './paths.ts';
import { log } from './log.ts';

/** How long the dialog may stay open before the companion gives up on it. */
const PICK_TIMEOUT_MS = 5 * 60_000;

// The prompt arrives as argv so nothing from the extension is spliced into the script.
const MAC_SCRIPT = [
  'on run argv',
  'activate',
  'set f to choose folder with prompt (item 1 of argv) default location (path to home folder)',
  'return POSIX path of f',
  'end run',
];

export interface PickResult {
  path: string | null;
  readable?: boolean;
  error?: string;
}

interface PickerCommand {
  file: string;
  args: string[];
  /** True when the exit means the user closed the dialog without choosing. */
  cancelled: (code: number, stderr: string) => boolean;
}

function pickerCommand(prompt: string): PickerCommand | null {
  if (process.platform === 'darwin') {
    return {
      file: '/usr/bin/osascript',
      args: [...MAC_SCRIPT.flatMap((line) => ['-e', line]), prompt],
      // AppleScript error -128 is "User canceled."
      cancelled: (_code, stderr) => stderr.includes('-128'),
    };
  }
  const zenity = findBinary(['zenity']);
  if (zenity) {
    return {
      file: zenity,
      args: ['--file-selection', '--directory', `--title=${prompt}`, `--filename=${HOME}/`],
      cancelled: (code) => code === 1,
    };
  }
  const kdialog = findBinary(['kdialog']);
  if (kdialog) {
    return {
      file: kdialog,
      args: ['--getexistingdirectory', HOME, '--title', prompt],
      cancelled: (code) => code === 1,
    };
  }
  return null;
}

/** Whether this machine has a folder dialog the companion can open. */
export function canPickFolder(): boolean {
  return process.platform === 'darwin' || findBinary(['zenity', 'kdialog']) !== null;
}

/** Whether this process can list `dir`. Reports what the browser-launched companion sees, not the dialog. */
function canList(dir: string): boolean {
  try {
    fs.readdirSync(dir);
    return true;
  } catch (err) {
    log('picked folder not readable', dir, String(err));
    return false;
  }
}

let open: Promise<PickResult> | null = null;

/** Opens a native folder dialog and returns the chosen absolute path, or null on cancel. */
export function pickFolder(prompt: string, signal?: AbortSignal): Promise<PickResult> {
  if (open) return Promise.resolve({ path: null, error: 'A folder dialog is already open.' });
  const cmd = pickerCommand(prompt);
  if (!cmd) {
    return Promise.resolve({ path: null, error: 'No folder dialog is available on this system. Type the path instead.' });
  }
  open = new Promise<PickResult>((resolve) => {
    execFile(cmd.file, cmd.args, { env: childEnv(), timeout: PICK_TIMEOUT_MS, encoding: 'utf8', signal }, (err, stdout, stderr) => {
      // The panel's Cancel closes the dialog by ending the process.
      if (signal?.aborted) return resolve({ path: null });
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      if (err && cmd.cancelled(code, stderr)) return resolve({ path: null });
      if (err) {
        log('folder dialog failed', code, stderr.trim());
        return resolve({ path: null, error: err.killed ? 'The folder dialog timed out.' : 'The folder dialog could not open.' });
      }
      const chosen = stdout.trim();
      if (!chosen) return resolve({ path: null });
      const abs = path.resolve(chosen.length > 1 ? chosen.replace(/\/+$/, '') : chosen);
      resolve({ path: abs, readable: canList(abs) });
    });
  }).finally(() => {
    open = null;
  });
  return open;
}
