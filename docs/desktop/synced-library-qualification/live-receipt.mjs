// Read-only evidence from an approved private test repository. The gh session
// used for inspection is independent of the credentials inside either app.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const sha = /^[0-9a-f]{40}$/;
const headers = ['-H', 'Accept: application/vnd.github+json'];
const require = (condition, reason) => {
  if (!condition) throw new Error(reason);
};

function get(endpoint) {
  try {
    return JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', ...headers, endpoint], {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 1024 * 1024,
    }));
  } catch {
    // Avoid printing diagnostics from an authenticated transport.
    throw new Error('Authorized GitHub metadata read failed.');
  }
}

function snapshot(repository, id) {
  require(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'Use the approved owner/repository name.');
  require(/^[1-9][0-9]*$/.test(id), 'Use the pinned numeric repository ID.');
  const prefix = `repos/${repository}`;
  const identity = get(prefix);
  require(identity.private === true && identity.full_name === repository && String(identity.id) === id,
    'The selected repository is not the pinned private fixture.');

  const head = branch => {
    const expectedRef = `refs/heads/${branch}`;
    const response = get(`${prefix}/git/ref/heads/${branch}`);
    require(response.ref === expectedRef && response.object.type === 'commit' && sha.test(response.object.sha),
      'The exact fixture branch is unavailable.');
    return response.object.sha;
  };

  const testHead = head('qualification');
  const controlHead = head('control');
  const commit = get(`${prefix}/git/commits/${testHead}`);
  require(commit.sha === testHead && sha.test(commit.tree.sha)
    && commit.parents.every(parent => sha.test(parent.sha)), 'Unexpected pinned commit metadata.');
  const tree = get(`${prefix}/git/trees/${commit.tree.sha}?recursive=1`);
  require(tree.sha === commit.tree.sha && tree.truncated === false && tree.tree.length <= 512,
    'The fixture tree is incomplete or exceeds its bound.');
  const files = Object.fromEntries(tree.tree
    .filter(entry => entry.type !== 'tree')
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(entry => [entry.path, { oid: entry.sha, type: entry.type, mode: entry.mode }]));
  require(Object.values(files).every(file => sha.test(file.oid)), 'Unexpected fixture tree ID.');
  require(head('qualification') === testHead && head('control') === controlHead,
    'A branch moved during measurement. Capture it again.');
  return {
    repository, id, testHead, controlHead, parents: commit.parents.map(parent => parent.sha), files,
  };
}

export function compare(before, after, change) {
  require(before.id === after.id && before.repository === after.repository, 'Receipts refer to different repositories.');
  require(before.controlHead === after.controlHead, 'The control branch moved.');
  if (!change) {
    require(before.testHead === after.testHead, 'An operation unexpectedly changed the qualification head.');
    return;
  }

  require(/^([A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.md$/.test(change.path) && sha.test(change.blob),
    'Specify the exact synthetic Markdown path and expected Git blob ID.');
  require(after.testHead !== before.testHead && after.parents.length === 1 && after.parents[0] === before.testHead,
    'Expected one new commit from the previously recorded head.');
  const paths = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  const changed = [...paths].filter(path => {
    const old = before.files[path];
    const current = after.files[path];
    return old?.oid !== current?.oid || old?.mode !== current?.mode || old?.type !== current?.type;
  });
  require(changed.length === 1 && changed[0] === change.path, 'The commit did not change only the expected note.');
  require(before.files[change.path]?.mode === '100644' && after.files[change.path]?.mode === '100644'
    && after.files[change.path]?.type === 'blob' && after.files[change.path]?.oid === change.blob,
    'The tracked note does not have the expected bytes and mode.');
}

function main([action, first, second, third, fourth]) {
  if (action === 'capture' && third && !fourth) {
    writeFileSync(third, JSON.stringify(snapshot(first, second), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Recorded immutable qualification and control heads.');
  } else if ((action === 'hold' && first && second && !third) || (action === 'advance' && fourth)) {
    const receipt = path => JSON.parse(readFileSync(path, 'utf8'));
    compare(receipt(first), receipt(second), action === 'advance' ? { path: third, blob: fourth } : null);
    console.log(action === 'hold' ? 'Both heads are unchanged.' : 'One expected note changed and the control head is unchanged.');
  } else {
    throw new Error('Usage: capture owner/repo repository-id receipt.json | hold before.json after.json | advance before.json after.json note.md expected-blob');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
