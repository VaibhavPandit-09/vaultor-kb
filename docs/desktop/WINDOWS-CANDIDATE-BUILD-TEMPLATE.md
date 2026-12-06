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


## Same-runner GitHub execution draft

The [inert workflow draft](windows-production-candidate.workflow.yml) keeps the build, signature and exact-byte installation on one ephemeral Windows Server 2022 runner. It checks out `38b81e5fee668e707f2dc9dfef524b67410724f3` when that exact SHA is approved as the pre-activation head. The checkout action is pinned to its v4.2.2 commit and persists no Git credentials. The independent Minisign executable comes from the publisher-signed 0.12 Windows archive and is pinned by SHA-256. Use only the reviewed source and locked toolchain and dependencies. Every step on the same runner shares a trust boundary, even where the signing inputs are scoped to one step.

The no-key packaging step retains the production updater pin and disables generation of updater artifacts by the bundler. It records the exact NSIS installer digest. Only the following step injects the two signing inputs and invokes the locked Tauri CLI signer directly. It signs the recorded bytes with the app version in the signature. No repository or npm build script receives those inputs. Subsequent steps verify the detached signature and digest independently, then copy the installer to the harness's `first.exe` input and run the existing exact-installer fresh case. A second silent install of the same qualified bytes compares the installed EXE hash with the pre-sign build EXE and checks that the approved public pin occurs in the installed image. The report also checks the version in the signed Minisign comment. The final verifier rechecks the staged signature and installer before the allowlisted receipt is printed. The receipt contains only source SHA, version, installer SHA-256, public signer fingerprint, byte count and fixed verdicts. An embedded pin is evidence of packaged configuration; the hosted production binary does not load a disposable feed. Hosted checks cover installed behavior and DOM-driven interactions. Native keyboard, pointer, motion, old-pin refusal and a subsequent production-signed round trip remain separate gates.

`workflow_dispatch` needs a workflow on the default branch. For branch-only activation, review a single commit adding `.github/workflows/vaultor-windows-release-candidate.yml` and the reviewed `docs/desktop/windows-candidate-evidence.mjs` helper immediately after the approved candidate SHA on `codex/vaultor-next-m1`. Set the before-SHA sentinel to that SHA and confirm the version and signer fingerprint against the approval record. Verify the remote before the single fast-forward. The first push qualifies for the protected job and checks out the **prior approved candidate SHA**. Subsequent pushes and reruns cannot start that job under the reviewed definition. Do not backdate or reset the branch to replay the event. Verify the run is Waiting for `Vaultor_windows_release` before the owner approves it. If self-review is disabled, the pusher and reviewer must be different authorized identities.

### Retention gate

The draft has read-only repository permissions and no transfer command on any branch of execution. At most it emits a successful receipt, and the installer bytes are lost when the ephemeral runner is destroyed. An approved no-upload production run would establish signer compatibility and exact-byte installation for that run. A later retained build may differ and must be qualified again against its own digest. A no-upload run cannot close release acceptance for bytes that are discarded. Before a retained production run, approve a separate, success-only private egress route and its recipients. A repository draft release is listed only to push-capable users according to the [GitHub release API](https://docs.github.com/en/rest/releases/releases#list-releases). That is a repository-wide audience, and the listing rule alone does not establish the confidentiality of all asset download paths. A supported alternative is an owner-approved restricted private Drive folder with client-side age encryption to a verified owner-held recipient and separately authorized runner upload access. Public Actions artifacts are outside the handoff. The receiving owner must compare the received bytes against the qualified receipt before reuse. Keep this draft inert until the retention path and tool trust have been approved.
