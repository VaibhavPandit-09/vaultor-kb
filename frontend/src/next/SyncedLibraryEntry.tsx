import { invoke } from '@tauri-apps/api/core';
import { useState, type ComponentProps } from 'react';
import AppModal from '../components/modals/AppModal';
import CloudLibrary, { type CloudRequest } from './CloudLibrary';
import SyncedLibraryFixture from './SyncedLibraryFixture';
import { SyncedLibraryStoragePicker } from './SyncedLibraryStoragePicker';

export default function SyncedLibraryEntry({ cloudPreview, githubAvailable, ...props }:
  ComponentProps<typeof SyncedLibraryFixture> & { cloudPreview: boolean; githubAvailable: boolean }) {
  const [provider, setProvider] = useState<'github' | 'oneDrive' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  if (!cloudPreview || (confirmed && provider === 'github')) return <SyncedLibraryFixture {...props}/>;
  if (confirmed && provider === 'oneDrive') {
    return <CloudLibrary close={props.close} onBlockingChange={props.onBlockingChange}
      request={(request: CloudRequest) => invoke('cloud_provider_fixture',{workspace:props.workspace,request})}/>;
  }
  return <AppModal open title="Synced Library" description="Choose where this library is stored." onClose={props.close}>
    <div className="next-sync-setup-stack">
      <SyncedLibraryStoragePicker available={githubAvailable ? ['github','oneDrive'] : ['oneDrive']}
        selected={provider} choose={value => {if (value !== 'googleDrive') setProvider(value);}}/>
      <p>OneDrive uses a disposable example in this build.</p>
      <button type="button" className="library-button library-button-primary" disabled={!provider}
        onClick={() => setConfirmed(true)}>Continue</button>
    </div>
  </AppModal>;
}
