import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {candidateEvidence} from './windows-candidate-evidence.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('reports only approved metadata and rejects installed pin, version and byte mismatches', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'candidate-evidence-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const packet = Buffer.concat([Buffer.from('Ed'), Buffer.alloc(40, 7)]);
  const pin = Buffer.from('untrusted comment: test key\n' + packet.toString('base64') + '\n').toString('base64');
  const publicConfig = join(dir, 'config.json');
  const installedImage = join(dir, 'vaultor-next.exe');
  const installer = join(dir, 'fixture.exe');
  const image = Buffer.from('fixture executable\0' + pin + '\0');
  const bytes = Buffer.from('fixture installer');
  const version = '0.29.0';
  const setVersion = value => writeFile(installer + '.sig',
    Buffer.from('untrusted comment: simulated\nsignature\ntrusted comment: timestamp:1\tversion:' + value + '\nproof\n').toString('base64'));
  await writeFile(publicConfig, JSON.stringify({plugins:{updater:{pubkey:pin}}}));
  await writeFile(installedImage, image);
  await writeFile(installer, bytes);
  await setVersion(version);
  const input = {source:'1'.repeat(40), version, installerSHA256:sha(bytes),
    signerSHA256:sha(packet), imageSHA256:sha(image), publicConfig, installedImage, installer};
  assert.deepEqual(await candidateEvidence(input), {
    sourceCommit:input.source, version, installerSHA256:sha(bytes), signerSHA256:sha(packet), installerBytes:bytes.length,
    signatureSHA256:sha(await readFile(installer + '.sig')),
    checks:{exactInstall:'passed', installedImage:'matched', embeddedPin:'matched', detachedSignature:'verified', signedVersion:'matched'},
  });
  await assert.rejects(candidateEvidence({...input, signerSHA256:'0'.repeat(64)}), /approved fingerprint/);
  await assert.rejects(candidateEvidence({...input, imageSHA256:'0'.repeat(64)}), /recorded build/);
  const otherImage = Buffer.from('fixture executable without the approved pin');
  await writeFile(installedImage, otherImage);
  await assert.rejects(candidateEvidence({...input, imageSHA256:sha(otherImage)}), /pin is absent/);
  await writeFile(installedImage, image);
  await setVersion('0.29.1');
  await assert.rejects(candidateEvidence(input), /signature version/);
  await setVersion(version);
  await writeFile(installer, 'modified bytes');
  await assert.rejects(candidateEvidence(input), /qualified digest/);
});
