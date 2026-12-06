import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function approvedWindowsSource(root, args) {
  assert.equal(args.length, 2, 'Supply the independently approved source commit and Windows release version');
  const [sourceCommit, version] = args;
  assert.match(sourceCommit, /^[a-f0-9]{40}$/, 'Expected a full approved source commit');
  assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/, 'Expected an approved Windows release version');
  const git = args => execFileSync('git', args, {cwd:root, encoding:'utf8'}).trim();
  assert.equal(git(['rev-parse', 'HEAD']), sourceCommit, 'Checkout does not match the approved source');
  assert.equal(git(['status', '--porcelain']), '', 'Use a clean release checkout');

  const readJson = async path => JSON.parse(await readFile(join(root, 'next', path), 'utf8'));
  const pkg = await readJson('package.json');
  const lock = await readJson('package-lock.json');
  const base = await readJson('src-tauri/tauri.conf.json');
  const windows = await readJson('src-tauri/tauri.windows-release.conf.json');
  for (const [label, value] of [
    ['Next package', pkg.version],
    ['Next lockfile', lock.version],
    ['Next lockfile root package', lock.packages?.['']?.version],
    ['Base Tauri configuration', base.version],
    ['Windows Tauri configuration', windows.version ?? base.version],
  ]) {
    assert.equal(value, version, label+' does not match the approved Windows version');
  }
  return {sourceCommit, version};
}
