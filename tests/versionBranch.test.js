import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const script = path.resolve(import.meta.dirname, '../.github/scripts/create-version-branch.sh');

/**
 * Run a command in the fixture and capture its output.
 *
 * @param {string} cwd Working directory.
 * @param {string} executable Command to run.
 * @param {string[]} args Command arguments.
 * @returns {import('node:child_process').SpawnSyncReturns<string>} Process result.
 */
function command(cwd, executable, args) {
  return spawnSync(executable, args, { cwd, encoding: 'utf8' });
}

/**
 * Run Git in the fixture, failing the test if it exits unsuccessfully.
 *
 * @param {string} cwd Working directory.
 * @param {...string} args Git arguments.
 * @returns {string} Trimmed standard output.
 */
function git(cwd, ...args) {
  const result = command(cwd, 'git', args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/**
 * Create a temporary working repository and local bare remote.
 *
 * @param {import('node:test').TestContext} t Test context used for cleanup.
 * @returns {{root: string, remote: string, work: string}} Fixture paths.
 */
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'caweb-version-branch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  // A local bare remote exercises pushes without contacting an external service.
  git(root, 'init', '--bare', '--quiet', remote);
  git(work, 'init', '--quiet');
  git(work, 'config', 'user.name', 'Test');
  git(work, 'config', 'user.email', 'test@example.invalid');
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'Initial commit');
  git(work, 'remote', 'add', 'origin', remote);
  return { root, remote, work };
}

test('creates a version branch at the published commit and preserves existing branches', (t) => {
  const { remote, work } = fixture(t);
  const first = git(work, 'rev-parse', 'HEAD');
  const created = command(work, 'bash', [script, '2.0.0', first]);
  assert.equal(created.status, 0, created.stderr);
  assert.equal(git(work, '--git-dir', remote, 'rev-parse', 'refs/heads/2.0.0'), first);

  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'Later commit');
  const second = git(work, 'rev-parse', 'HEAD');
  const existing = command(work, 'bash', [script, '2.0.0', second]);
  assert.equal(existing.status, 0, existing.stderr);
  assert.match(existing.stdout, /already exists/);
  assert.equal(git(work, '--git-dir', remote, 'rev-parse', 'refs/heads/2.0.0'), first);
});

test('invalid branch names and remote errors fail instead of being treated as existing', (t) => {
  const { root, work } = fixture(t);
  const commit = git(work, 'rev-parse', 'HEAD');
  const invalid = command(work, 'bash', [script, 'invalid version', commit]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Invalid version branch name/);
  // A missing remote must be reported as an error, not an existing branch.
  git(work, 'remote', 'set-url', 'origin', path.join(root, 'missing.git'));
  const unavailable = command(work, 'bash', [script, '2.0.0', commit]);
  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stderr, /repository|remote/i);
});
