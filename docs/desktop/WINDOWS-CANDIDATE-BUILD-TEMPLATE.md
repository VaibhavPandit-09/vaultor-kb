# Protected Windows candidate build template

This manual template lives outside GitHub Actions. Use a dedicated, approved Windows x64 account with a fresh checkout on an access-restricted volume. The account needs read access to the exact source and write access only to its private build and staging directories. It needs no GitHub release, repository write, or Actions token. Use trusted Node, Rust, Windows build tools, PowerShell 7.4 or later, and Minisign.

Before starting, obtain a protected approval record naming the build host, storage location and handoff recipients, with the full commit, release version and independently approved Tauri public-key SHA-256. Check the host identity and access controls against that record outside this script. The approval checks below enforce explicit inputs. They depend on the operator establishing the actual access controls and on verified owner recovery of the signer. Keep the checkout, build outputs and temporary files off shared or synchronized storage. Stop if the host or private handoff is unavailable.

## Prepare without key access

Use a fresh, detached checkout of the approved commit from `VaibhavPandit-09/vaultor-kb` on the approved branch. Set the following variables from the approval record in a PowerShell session at the checkout root. The placeholders deliberately fail.

```powershell
$ErrorActionPreference = 'Stop'
$prepared = $null
$source = '<approved full commit>'
$version = '<approved version>'
$signer = '<approved public-key SHA-256>'
$protectedHostApproval = '<confirmed approval reference for this host and owner recovery>'
$privateHandoffApproval = '<confirmed approval reference for storage and named recipients>'

if ($env:OS -ne 'Windows_NT' -or
    [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64' -or
    $env:GITHUB_ACTIONS) { throw 'Use the separately approved private Windows x64 host' }
foreach ($approval in @($protectedHostApproval, $privateHandoffApproval)) {
    if ([string]::IsNullOrWhiteSpace($approval) -or $approval.StartsWith('<')) {
        throw 'Protected host and private handoff approvals are required'
    }
}
if ($signer -cnotmatch '^[a-f0-9]{64}$') { throw 'Supply the independently approved signer fingerprint' }
if (Test-Path Env:TAURI_SIGNING_PRIVATE_KEY) { throw 'Prepare dependencies before exposing the signing key' }
if ((Test-Path Env:CARGO_TARGET_DIR) -or (Test-Path Env:CARGO_BUILD_TARGET_DIR) -or
    (Test-Path 'next/src-tauri/target')) {
    throw 'A fresh default build output directory is required'
}
$null = Get-Command minisign -CommandType Application -ErrorAction Stop

node next/scripts/stage-windows-release.mjs --check-source $source $version
if ($LASTEXITCODE -ne 0) { throw 'Source/version preflight failed' }
$config = Get-Content next/src-tauri/tauri.windows-release.conf.json -Raw | ConvertFrom-Json
$keyText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($config.plugins.updater.pubkey))
$keyLines = $keyText.TrimEnd() -split '\r?\n'
if ($keyLines.Count -ne 2 -or !$keyLines[0].StartsWith('untrusted comment:')) {
    throw 'Expected an approved Minisign public key'
}
$packet = [Convert]::FromBase64String($keyLines[1])
if ($packet.Length -ne 42 -or [Text.Encoding]::ASCII.GetString($packet, 0, 2) -cne 'Ed') {
    throw 'Invalid Minisign public key packet'
}
$pin = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($packet)).ToLowerInvariant()
if ($pin -cne $signer) { throw 'Pinned signer differs from approval' }

npm.cmd ci --prefix frontend
if ($LASTEXITCODE -ne 0) { throw 'Locked frontend dependency install failed' }
npm.cmd ci --prefix next
if ($LASTEXITCODE -ne 0) { throw 'Locked Next dependency install failed' }
$prepared = @($source, $version, $signer, (Get-Location).Path) -join ' '
```

## Build, verify and retain privately

Continue in the approved session only after the preceding block succeeds. The operator injects the existing Tauri signing environment inputs through the approved protected mechanism for this build step. Keep key material out of commands, files in the checkout, transcripts and job output. This template does not generate a key. On any failure stop, clear the signing inputs and keep partial outputs in the restricted build area pending review.

```powershell
try {
    if (!$prepared -or $prepared -cne (@($source, $version, $signer, (Get-Location).Path) -join ' ')) {
        throw 'Complete the preparation block in this approved session first'
    }
    $prepared = $null
    if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
        throw 'Approved protected signing input is required'
    }
    node next/scripts/stage-windows-release.mjs --check-source $source $version
    if ($LASTEXITCODE -ne 0) { throw 'Source/version recheck failed' }
    ./next/scripts/build-windows.ps1
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY,Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}

node next/scripts/stage-windows-release.mjs $source $version
if ($LASTEXITCODE -ne 0) { throw 'Candidate staging failed' }
$staged = "next/src-tauri/target/release/windows-assets/$version"
$installer = Join-Path $staged "Vaultor-Next-$version-windows-x64-setup.exe"
$buildDigest = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
$receipt = node next/scripts/verify-windows-candidate.mjs $staged $source $version $buildDigest $signer
if ($LASTEXITCODE -ne 0) { throw 'Candidate signature or provenance verification failed' }
$receipt | Set-Content -LiteralPath (Join-Path $staged 'candidate-verification.json') -Encoding utf8
```

The build digest establishes the bytes produced in this controlled build. Record it in the protected approval record before handoff. The named recipient uses the digest **from that record**, plus the approved source, version and signer fingerprint, to rerun verification from a clean source checkout. A digest bundled with the files alone is insufficient. Transfer only the verified staged files using the named private route. No GitHub Actions upload or publication step is included. Continue with the [exact-installer procedure](RELEASE-PROCESS.md#candidate-execution-handoff), including native keyboard and pointer acceptance on an interactive Windows desktop.

## Hosted Windows boundary

The [fresh-install job at 5f18434](https://github.com/VaibhavPandit-09/vaultor-kb/actions/runs/47698504555/job/146244385414) ran on hosted Windows Server 2022. Its packaged assertions use WebView2 DevTools and DOM clicks. The existing workflow has no foreground OS input probe, and the available connector exposes job records and reruns without a supported interactive runner session or arbitrary probe execution. This job establishes packaged behavior only. Real OS foreground input remains unverified.


## GitHub execution draft

The [inert workflow draft](windows-production-candidate.workflow.yml) is an alternative only after the private execution route is verified. Assign the runner label exclusively to a dedicated single-use Windows host with a fresh restricted work area. Verify runner routing, account access, temporary storage and teardown outside GitHub before activation. Restrict the host to this workflow and repository, and confirm the pre-existing `VAULTOR_PRIVATE_CANDIDATE_ROOT` is owner-approved private storage outside the runner work directory, with named recipients and no shared/public synchronization. A label or a folder check alone cannot establish those protections. Do not use public GitHub-hosted runners for this route.

The owner confirmed recovery and secret setup for `Vaultor_windows_release`. The 0.29.0 candidate pins the approved Windows public signer. Record the exact candidate SHA independently before activation. Future development may advance after selection without changing the approved SHA or its candidate receipt.

`workflow_dispatch` needs a workflow on the default branch. A branch-only alternative is a separate, reviewed activation commit adding only the workflow to the exact branch immediately after the approved candidate SHA. Set the draft's before-SHA sentinel, version and signer literals from the approval. Review the final one-commit diff and verify the remote still equals the approved candidate SHA immediately before the single fast-forward. The first push qualifies for the protected job, which checks out the **prior approved candidate SHA**. Later pushes and reruns cannot start that job under the reviewed definition. Do not backdate, reset, or replay the branch to recover a missed event. The environment review must be visible as Waiting before the owner approves the exact run and SHA. If self-review is disabled, the pusher and reviewer must be different authorized identities. If the job starts without the expected approval gate, cancel it and investigate before proceeding.

A successful build's private receipt is the completion marker. The recipient obtains the approved digest separately from the protected record, checks the copied bytes with the existing verifier, then tests the exact installer on a disposable Windows machine. A partial directory without a verified receipt is ineligible. The manual path above is available for review if an approved private runner has not been established.

The existing exact-installer harness explicitly requires a GitHub-hosted disposable Windows runner. The private-runner draft cannot reuse it in the same job as written. Keep that check in place. The private qualification route must be approved separately before building or transferring real bytes.
