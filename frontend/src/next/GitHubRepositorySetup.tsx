const createRepository = 'https://github.com/new?visibility=private';
const manageInstallations = 'https://github.com/settings/installations';

export default function GitHubRepositorySetup({ installationUrl, disabled, hasChoices, loading, settings, open, create }: {
  installationUrl: string;
  disabled: boolean;
  hasChoices: boolean;
  loading: boolean;
  settings: boolean;
  open: (url: string) => void;
  create?: (name: string) => void;
}) {
  if (loading && !settings) return <p role="status">Looking for repositories you’ve granted…</p>;
  if (hasChoices && !settings) return null;
  return <section aria-label="Repository access">
    {!hasChoices && <p>Choose one repository on GitHub. Vaultor will check access when you return.</p>}
    <button type="button" className={hasChoices ? 'library-button' : 'library-button library-button-primary'}
      disabled={disabled} onClick={() => open(installationUrl)}>
      {hasChoices ? 'Grant access to another repository' : 'Choose a repository on GitHub'}
    </button>
    <details>
      <summary>Need a new repository?</summary>
      {create && <form className="next-sync-setup-stack" onSubmit={event => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get('repositoryName');
        if (!disabled && typeof name === 'string') create(name.trim());
      }}>
        <label htmlFor="next-sync-private-repo">Name for your private library</label>
        <input id="next-sync-private-repo" name="repositoryName" required maxLength={100} pattern="[A-Za-z0-9._\-]+"/>
        <button type="submit" className="library-button library-button-primary" disabled={disabled}>Create private library</button>
      </form>}
      <p>Create an empty private repository on GitHub. Return here, grant access, then choose Prepare library.</p>
      <button type="button" className="library-button" disabled={disabled}
        onClick={() => open(createRepository)}>Create a private repository on GitHub</button>
    </details>
    {settings && <button type="button" className="library-button" disabled={disabled}
      onClick={() => open(manageInstallations)}>Manage access on GitHub</button>}
  </section>;
}
