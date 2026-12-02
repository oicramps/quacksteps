import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cloneErrorMessage, cloneRepo, parseCloneProgress } from '../src/clone.ts';
import { loadConfig } from '../src/config.ts';
import { contractHome } from '../src/paths.ts';
import { findCloneWithDiagnostics, inspectWorkspace, probeFolder, saveWorkspace } from '../src/repo.ts';
import { ValidationError, validateMessage } from '../src/validate.ts';

function makeGitStub(dir: string, originUrl: string): void {
  fs.mkdirSync(path.join(dir, '.git', 'objects'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.git', 'refs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(dir, '.git', 'config'), `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${originUrl}\n`);
}

const tmp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `quack-${name}-`));

test('a clone four folders deep is found once the normal scan misses it', async () => {
  const root = tmp('deep');
  try {
    const deep = path.join(root, 'clients', 'acme', 'team', 'web');
    makeGitStub(deep, 'git@github.com:acme/web.git');
    makeGitStub(path.join(root, 'clients', 'shallow'), 'git@github.com:acme/shallow.git');
    const config = { scanRoots: [root], repoPaths: {}, worktreeRoot: path.join(root, 'wt'), retentionDays: 7, maxWorktrees: 20 };
    const found = await findCloneWithDiagnostics(config, 'acme', 'web');
    assert.equal(found.clone, deep);
    // Inside the normal two levels, counts stay as before.
    const ws = await inspectWorkspace({ configFile: path.join(root, 'none.json') });
    assert.ok(ws.housekeeping);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('probeFolder tells a single clone from a folder of clones', async () => {
  const root = tmp('probe');
  try {
    makeGitStub(path.join(root, 'b-repo'), 'git@github.com:acme/b.git');
    makeGitStub(path.join(root, 'a-repo'), 'git@github.com:acme/a.git');
    fs.mkdirSync(path.join(root, 'empty'));
    const folder = await probeFolder(root);
    assert.equal(folder.kind, 'folder');
    assert.equal(folder.state, 'ok');
    assert.equal(folder.repoCount, 2);
    assert.deepEqual(folder.repos, ['a-repo', 'b-repo']);
    const clone = await probeFolder(path.join(root, 'a-repo'));
    assert.equal(clone.kind, 'clone');
    assert.equal(clone.origin, 'acme/a');
    const empty = await probeFolder(path.join(root, 'empty'));
    assert.equal(empty.state, 'empty');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the first folder saved replaces the built-in guesses, marks the PR folder, and housekeeping saves', async () => {
  const root = tmp('first-save');
  const cfgFile = path.join(root, 'config.json');
  const code = path.join(root, 'code');
  try {
    makeGitStub(path.join(code, 'web'), 'git@github.com:acme/web.git');
    const saved = await saveWorkspace({ addPath: code, pr: { owner: 'acme', repo: 'web' } }, cfgFile);
    assert.equal(saved.error, undefined);
    assert.deepEqual(
      saved.workspace.roots.map((r) => r.path),
      [contractHome(code)],
    );
    assert.equal(saved.workspace.roots[0].hasPr, true);
    assert.deepEqual(saved.workspace.roots[0].repos, ['web']);

    const kept = await saveWorkspace({ housekeeping: { retentionDays: 3, maxWorktrees: 9 } }, cfgFile);
    assert.deepEqual(kept.workspace.housekeeping, { retentionDays: 3, maxWorktrees: 9 });
    assert.equal(loadConfig(cfgFile).retentionDays, 3);
    assert.deepEqual(loadConfig(cfgFile).scanRoots, [code]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('clone only writes into a configured code folder and never over an existing one', async () => {
  const root = tmp('clone');
  const cfgFile = path.join(root, 'config.json');
  const code = path.join(root, 'code');
  try {
    fs.mkdirSync(path.join(code, 'web'), { recursive: true });
    fs.mkdirSync(path.join(code, 'web-acme'), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ scanRoots: [code] }));
    const signal = new AbortController().signal;
    const outside = await cloneRepo({ owner: 'acme', repo: 'web' }, root, signal, () => {}, cfgFile);
    assert.match(outside.error ?? '', /code folders/);
    const taken = await cloneRepo({ owner: 'acme', repo: 'web' }, code, signal, () => {}, cfgFile);
    assert.match(taken.error ?? '', /already exists/);
    assert.match(taken.command ?? '', /git clone git@github.com:acme\/web.git/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('git clone progress and errors become panel text', () => {
  assert.deepEqual(parseCloneProgress('Receiving objects:  62% (620/1000), 1.2 MiB'), { phase: 'Receiving objects', percent: 62 });
  assert.deepEqual(parseCloneProgress('remote: Counting objects: 100% (5/5), done.'), { phase: 'Counting objects', percent: 100 });
  assert.equal(parseCloneProgress("Cloning into 'web'..."), null);
  assert.match(cloneErrorMessage('ERROR: Repository not found.\nfatal: Could not read from remote repository.'), /can’t see the repo/);
  assert.match(cloneErrorMessage('fatal: could not read Username for https://github.com: terminal prompts disabled'), /can’t see the repo/);
  assert.match(cloneErrorMessage("GraphQL: Could not resolve to a Repository with the name 'acme/x'. (repository)"), /can’t see the repo/);
  assert.match(cloneErrorMessage('ssh: Could not resolve hostname github.com'), /reach GitHub/);
});

test('clone, privacy-settings and housekeeping messages are validated', () => {
  const clone = validateMessage({ type: 'clone_repo', requestId: 'c1', pr: { owner: 'acme', repo: 'web' }, into: '~/code' });
  assert.equal(clone.type, 'clone_repo');
  assert.throws(() => validateMessage({ type: 'clone_repo', requestId: 'c1', pr: { owner: 'acme', repo: '..' }, into: '~/code' }), ValidationError);
  assert.throws(() => validateMessage({ type: 'clone_repo', requestId: 'c1', pr: { owner: 'acme', repo: 'web' } }), ValidationError);
  assert.equal(validateMessage({ type: 'open_privacy_settings', requestId: 'o1' }).type, 'open_privacy_settings');
  const hk = validateMessage({ type: 'workspace_save', requestId: 'h1', housekeeping: { retentionDays: 5 } });
  assert.deepEqual(hk.type === 'workspace_save' && hk.housekeeping, { retentionDays: 5 });
  assert.throws(() => validateMessage({ type: 'workspace_save', requestId: 'h1', housekeeping: { retentionDays: 0 } }), ValidationError);
  assert.throws(() => validateMessage({ type: 'workspace_save', requestId: 'h1', housekeeping: { maxWorktrees: 2.5 } }), ValidationError);
});
