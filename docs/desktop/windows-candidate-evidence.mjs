import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = /^[0-9a-f]{64}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// tauri-bundler 2.10.4 patches the first marker before writing the NSIS
// payload, then restores the original build file after packaging.
const bundleMarker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK', 'ascii');
const nsisMarker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS', 'ascii');

export function nsisPayloadSHA256(buildImage) {
  const offset = buildImage.indexOf(bundleMarker);
  assert(offset !== -1, 'Expected Tauri bundle marker is absent from the build executable');
  return createHash('sha256')
    .update(buildImage.subarray(0, offset))
    .update(nsisMarker)
    .update(buildImage.subarray(offset + bundleMarker.length))
    .digest('hex');
}

export const qualificationChecks = Object.freeze({
  exactInstall:'passed', installedImage:'matched', embeddedPin:'matched', detachedSignature:'verified', signedVersion:'matched',
});

// The workflow independently verifies the detached signature before and after this check.
export async function candidateEvidence({
  source, version, installerSHA256, signerSHA256, imageSHA256, publicConfig, installedImage, installer,
}) {
  assert(/^[0-9a-f]{40}$/.test(source) && versionPattern.test(version), 'Invalid candidate identity');
  assert([installerSHA256, signerSHA256, imageSHA256].every(value => digest.test(value)), 'Invalid digest');
  const config = JSON.parse(await readFile(publicConfig, 'utf8'));
  const key = config.plugins?.updater?.pubkey;
  assert(typeof key === 'string' && key.length <= 1024, 'Invalid public pin');
  const keyDocument = Buffer.from(key, 'base64');
  assert(keyDocument.toString('base64') === key, 'Invalid public pin encoding');
  const lines = keyDocument.toString('utf8').trimEnd().split(/\r?\n/);
  assert(lines.length === 2 && lines[0].startsWith('untrusted comment:'), 'Invalid public key document');
  const packet = Buffer.from(lines[1], 'base64');
  assert(packet.length === 42 && packet.subarray(0, 2).toString() === 'Ed' && sha(packet) === signerSHA256,
    'Public key differs from approved fingerprint');

  const image = await readFile(installedImage);
  assert(sha(image) === imageSHA256, 'Installed executable differs from the recorded build');
  assert(image.includes(Buffer.from(key, 'ascii')), 'Approved public pin is absent from the installed executable');

  const signature = await readFile(installer + '.sig');
  const fields = Buffer.from(signature.toString('utf8').trim(), 'base64').toString('utf8').split(/\r?\n/)[2]?.split('\t') ?? [];
  const versions = fields.filter(field => field.startsWith('version:'));
  assert(versions.length === 1 && versions[0] === 'version:' + version, 'Detached signature version differs from approval');
  const bytes = await readFile(installer);
  assert(bytes.length > 0 && sha(bytes) === installerSHA256, 'Installer differs from the qualified digest');
  return {sourceCommit:source, version, installerSHA256, signerSHA256, installerBytes:bytes.length,
    signatureSHA256:sha(signature), checks:qualificationChecks};
}

const evidenceFailureCodes = new Map([
  ['Invalid argument count', 'ARGUMENT_COUNT'],
  ['Expected Tauri bundle marker is absent from the build executable', 'BUILD_BUNDLE_MARKER_MISSING'],
  ['Invalid candidate identity', 'CANDIDATE_IDENTITY'],
  ['Invalid digest', 'DIGEST_FORMAT'],
  ['Invalid public pin', 'PUBLIC_PIN_FORMAT'],
  ['Invalid public pin encoding', 'PUBLIC_PIN_ENCODING'],
  ['Invalid public key document', 'PUBLIC_KEY_DOCUMENT'],
  ['Public key differs from approved fingerprint', 'PUBLIC_FINGERPRINT_MISMATCH'],
  ['Installed executable differs from the recorded build', 'INSTALLED_IMAGE_MISMATCH'],
  ['Approved public pin is absent from the installed executable', 'EMBEDDED_PIN_MISSING'],
  ['Detached signature version differs from approval', 'SIGNED_VERSION_MISMATCH'],
  ['Installer differs from the qualified digest', 'INSTALLER_DIGEST_MISMATCH'],
]);

export function evidenceFailureCode(error) {
  return error instanceof assert.AssertionError
    ? evidenceFailureCodes.get(error.message) ?? 'EVIDENCE_CHECK_FAILED'
    : 'EVIDENCE_INPUT_OR_IO';
}

if (import.meta.main) {
  try {
    if (process.argv[2] === '--nsis-image-sha256') {
      assert(process.argv.length === 4, 'Invalid argument count');
      console.log(nsisPayloadSHA256(await readFile(process.argv[3])));
    } else {
      const [source, version, installerSHA256, signerSHA256, imageSHA256, checkout, installedImage, installer] = process.argv.slice(2);
      assert(process.argv.length === 10, 'Invalid argument count');
      const publicConfig = join(checkout, 'next/src-tauri/tauri.windows-release.conf.json');
      const report = await candidateEvidence({
        source, version, installerSHA256, signerSHA256, imageSHA256, publicConfig, installedImage, installer,
      });
      console.log(JSON.stringify(report));
    }
  } catch (error) {
    console.error('Installed candidate evidence failed: ' + evidenceFailureCode(error));
    process.exitCode = 1;
  }
}
