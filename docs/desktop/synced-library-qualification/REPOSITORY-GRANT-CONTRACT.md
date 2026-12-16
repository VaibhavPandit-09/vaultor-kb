# Synced Library repository grants

Ordinary Windows builds accept the public GitHub App deployment identifiers
`VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID` and `VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID`
at build time. Without both, Library hides GitHub setup. The feature requires a
GitHub App that offers device authorization and expiring user tokens, and whose
repository permissions are Contents read/write and Metadata read. Use selected
repository access on each installation. The native client sends no client secret
and needs no relay. The approved one-repository qualification installation has
separate fixed pins. Build its live test package with
`synced-library-pinned-qualification`. That feature reads the fixed pins and
excludes the synthetic transport, synthetic approval and synthetic revocation
commands. The hosted synthetic feature is `synced-library-qualification`.

## Native contract for Windows and Android

- Authorization produces an opaque workspace-local handle. A credential pair
  is persisted once per native workspace and App identity, bound to the
  authenticated account ID. Rotated credentials replace that pair. Revocation
  or a refused refresh removes online access. Local caches and queued edits
  are independent of the credential pair.
- Use the authenticated App user token with GitHub's user-installations and
  installation-repositories endpoints. For App discovery the native HTTP
  boundary sends `page` and `per_page=5` as GET parameters. Fixed-pin consumers
  keep their existing calls. Complete bounded pages are required. Filter out
  suspended and all-repository installations, grants from another App, and
  grants with anything beyond Contents write and Metadata read. Repository
  entries must be explicitly public or private, enabled, writable by the user,
  and owned by the installation account. Read-only repositories cannot be
  selected in this editing flow.
- The renderer receives display labels, visibility, and ephemeral choice IDs.
  A selection ID can only resolve to a choice returned by the current native
  listing. Persist the verified grant tuple including user account, App,
  installation, repository numeric and node IDs, owner ID, full name and
  visibility. Revalidate the whole tuple before any online branch, folder,
  Pull or Sync operation. A rename, transfer, visibility change or lost grant
  requires fresh selection. A stale choice or missing grant performs no write.
- Namespace the cache and outbox by workspace, App, account, installation and
  immutable repository IDs, then branch and folder. Keep older scoped data
  when the selection changes. Re-selecting a changed name for the same
  immutable scope keeps its cache. Invalidate the previous editor when the
  selection changes. Public destinations keep a visible warning.
- Branch discovery checks the pinned GitHub node ID and exact full name and
  visibility. Selecting a branch or folder verifies the exact ref and tree.
  Pull and Sync operate against a verified branch head, with writes fenced by
  the folder and expected head. A missing folder is handled by the existing
  conflict rules. No action except explicit Sync can publish edits.
- App auth is exposed by `Authorization::for_app` and `with_app_access`.
  `synced_library_auth::grants::{discover,revalidate}` is platform-neutral.
  Treat `GrantUnavailable` as a missing or changed repository selection. It
  leaves local work intact and allows rediscovery on a valid account lease.
  Existing fixed-pin consumers can keep `Authorization::new` and `with_access`.

[GitHub user-installation endpoints](https://docs.github.com/en/rest/apps/installations#list-app-installations-accessible-to-the-user-access-token)

## Live operator handoff

Use the [joint live runbook](https://github.com/VaibhavPandit-09/vaultor-kb/blob/111f6d9fd777d86eee3f78d5598c242cb36d6ea3/docs/desktop/synced-library-qualification/LIVE-HANDOFF.md)
and approved fixed-pin private installation only. For this checkpoint, use the
pinned-qualification feature in place of the historical Windows build flags in
the runbook. Start with the exact
qualification packages on isolated interactive hosts. The operator opens the
Library screen and checks the repository's initial heads. Only then start
**Connect GitHub**. The owner uses the official GitHub browser page and the
code displayed on the isolated client. Keep codes and tokens off chat, scripts
and logs. After consent the operator selects the permitted branch and folder
and runs the recorded Pull, offline Save and explicit Sync cases. No App
registration or approval is required for the controlled-response tests. Keep the
existing private fixture and App settings in place after the test.

See the [operator checklist](OPERATOR-LIVE.md) for host readiness, approval
handoff and repeatable read-only receipts.

## Production App administrator input

The Windows production build requires `VAULTOR_SYNC_GITHUB_PUBLIC_CLIENT_ID`
and `VAULTOR_SYNC_GITHUB_PUBLIC_APP_ID`. Here “public” describes the identifiers.
It does not require making the registration public. An authorized GitHub App
administrator can configure a dedicated private App for an owner-only release.
GitHub limits a private App's installation to its owning account or organization.
For repositories hosted by other GitHub accounts, use a separate registration
that permits installation by those accounts. A public registration does not
make the repositories it accesses public.

Use an App name and the existing project or owner's GitHub page for the
homepage URL. Enable device flow and expiring user access tokens. Leave OAuth
authorization during installation, callback and setup URLs, and webhooks
disabled. Grant Contents read/write and Metadata read at repository level.
Leave organization, user, workflow and administration permissions unrequested.
Choose **Only on this account** for owner-only use and **Only select repositories**
at installation. Both public and private selected repositories require the same
write eligibility. The operator needs the two public identifiers only. Keep
the currently approved private QA App and its one-repository grant in place.

Build-time IDs establish the production App identity. They do not establish an
installing user's repository grant. The native client checks the current user
grant whenever it runs repository operations, and blocks online Pull and Sync
if access cannot be verified. Cached notes and queued edits remain local.

[GitHub App registration fields](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) · [GitHub App registration visibility](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) ·
[Installation roles](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party#requirements-to-install-a-github-app)
