const createRepository = 'https://github.com/new';
const manageInstallations = 'https://github.com/settings/installations';

export default function GitHubRepositorySetup({ installationUrl, disabled, open }: {
  installationUrl: string;
  disabled: boolean;
  open: (url: string) => void;
}) {
  return <section aria-label="GitHub repository setup">
    <p>Choose a repository you already have access to, or create a private one. On GitHub, choose <strong>Private</strong> and add a README so there is a file to start with.</p>
    <div className="next-sync-fixture-actions">
      <button type="button" className="library-button" disabled={disabled}
        onClick={() => open(createRepository)}>Create private repository</button>
      <button type="button" className="library-button" disabled={disabled}
        onClick={() => open(installationUrl)}>Grant repository access</button>
      <button type="button" className="library-button" disabled={disabled}
        onClick={() => open(manageInstallations)}>Manage existing access</button>
    </div>
    <p>On GitHub, give Vaultor access to only the repository you want. Then return to Vaultor and load or refresh repositories.</p>
  </section>;
}
