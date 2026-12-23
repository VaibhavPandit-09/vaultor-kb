import { useState } from 'react';

export default function SyncedFiles({ paths, folderPaths, matches, root, openPath, filesFirst = false, disabled, onOpen }: {
  paths: string[];
  folderPaths?: string[];
  matches: string[] | null;
  root: string;
  openPath?: string;
  filesFirst?: boolean;
  disabled: boolean;
  onOpen: (path: string) => void;
}) {
  const [folder, setFolder] = useState(root);
  const current = folder === root || folderPaths?.includes(folder) || paths.some(path => path.startsWith(folder + '/')) ? folder : root;
  const prefix = current ? current + '/' : '';
  const folders = new Set<string>();
  if (!matches) {
    for (const path of folderPaths ?? []) {
      if (path.startsWith(prefix) && path !== current) {
        folders.add(path.slice(prefix.length).split('/')[0]);
      }
    }
  }
  const files: { path: string; name: string }[] = [];
  for (const path of matches ?? paths) {
    if (matches) {
      files.push({ path, name: path });
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    const slash = name.indexOf('/');
    if (slash < 0) files.push({ path, name });
    else folders.add(name.slice(0, slash));
  }
  if (filesFirst && openPath) {
    const selected = files.findIndex(file => file.path === openPath);
    if (selected > 0) files.unshift(...files.splice(selected, 1));
  }
  const trail = <>
    {!matches && current !== root && <button type="button" className="library-button" disabled={disabled}
      onClick={() => setFolder(current.slice(0, Math.max(0, current.lastIndexOf('/'))))}>Parent folder</button>}
    {!matches && current && <p>{current}</p>}
  </>;
  const folderRows = [...folders].map(name => <li key={'folder:' + name}>
    <button type="button" className="library-button" disabled={disabled}
      aria-label={'Open folder ' + name} onClick={() => setFolder(prefix + name)}>{name}/</button>
  </li>);
  const fileRows = files.map(({path, name}) => <li key={path}>
    <button type="button" className="library-button" disabled={disabled} aria-current={path === openPath ? 'true' : undefined}
      onClick={() => onOpen(path)}>{name}</button>
  </li>);
  return <section aria-label={matches ? 'Matching files' : 'Synced files'}>
    {filesFirst ? <div className="next-synced-folder-trail">{trail}</div> : trail}
    {folders.size === 0 && files.length === 0
      ? <p>{matches ? 'No matching files' : folderPaths ? 'No supported files in this folder.' : 'No files downloaded here yet.'}</p>
      : <ul className="next-sync-file-list">{filesFirst ? [...fileRows, ...folderRows] : [...folderRows, ...fileRows]}</ul>}
  </section>;
}
