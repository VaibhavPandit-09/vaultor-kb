const createRepository = 'https://github.com/new';
const manageInstallations = 'https://github.com/settings/installations';

export default function GitHubRepositorySetup({ installationUrl, disabled, hasChoices, loading, settings, open }: {
  installationUrl: string;
  disabled: boolean;
  hasChoices: boolean;
  loading: boolean;
  settings: boolean;
  open: (url: string) => void;
}) {
  if (loading && !settings) return <p role="status">Looking for repositories you’ve granted…</p>;
  if (hasChoices && !settings) return null;
  return <section aria-label="Repository access">
    {!hasChoices && <p>Choose one repository on GitHub. Vaultor will check access when you return.</p>}
    <button type="button" className={hasChoices ? 'library-button' : 'library-button library-button-primary'}
      disabled={disabled} onClick={() => open(installationUrl)}>
      {hasChoices ? 'Grant access to another repository' : 'Choose a repository on GitHub'}
    </button>
    {!hasChoices && <details>
      <summary>Need a new repository?</summary>
      <p>Choose Private on GitHub and initialize it with a README so it has a starting branch. Then grant access to that repository.</p>
      <button type="button" className="library-button" disabled={disabled}
        onClick={() => open(createRepository)}>Create a private repository on GitHub</button>
    </details>}
    {settings && <button type="button" className="library-button" disabled={disabled}
      onClick={() => open(manageInstallations)}>Manage access on GitHub</button>}
  </section>;
}
