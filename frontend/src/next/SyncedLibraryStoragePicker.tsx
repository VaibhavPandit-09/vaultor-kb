type StorageId = 'github' | 'googleDrive' | 'oneDrive';

const storageNames: Record<StorageId, string> = {
  github: 'GitHub',
  googleDrive: 'Google Drive',
  oneDrive: 'OneDrive',
};

export function SyncedLibraryStoragePicker({ available, selected, choose }: {
  available: readonly StorageId[];
  selected: StorageId | null;
  choose: (provider: StorageId) => void;
}) {
  return <fieldset className="next-sync-repo-picker">
    <legend>Choose where to sync</legend>
    {available.map(provider => <label key={provider} className="next-sync-repo-option">
      <input type="radio" name="synced-library-storage" checked={selected === provider}
        onChange={() => choose(provider)}/>
      {storageNames[provider]}
    </label>)}
  </fieldset>;
}
