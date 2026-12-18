import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState, type ComponentProps } from 'react';
import AppModal from '../components/modals/AppModal';
import CloudLibrary, { type CloudRequest } from './CloudLibrary';
import SyncedLibraryFixture from './SyncedLibraryFixture';
import { SyncedLibraryStoragePicker } from './SyncedLibraryStoragePicker';

export default function SyncedLibraryEntry({ cloudPreview, githubAvailable, ...props }:
  ComponentProps<typeof SyncedLibraryFixture> & { cloudPreview: boolean; githubAvailable: boolean }) {
  const [provider, setProvider] = useState<'github' | 'oneDrive' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [nativeBusy, setNativeBusy] = useState<"connect" | "refresh" | null>(null);
  const [nativeStatus, setNativeStatus] = useState('');
  useEffect(() => {
    if (!cloudPreview) return;
    let active = true;
    void invoke<boolean>('onedrive_native_available').then(available => {
      if (active) setNativeAvailable(available);
    }).catch(() => {});
    return () => { active = false; };
  }, [cloudPreview]);
  async function nativeAction(action: 'connect' | 'refresh' | 'cancel') {
    if (action !== 'cancel') setNativeBusy(action);
    try {
      setNativeStatus(await invoke<string>('onedrive_native_auth', {workspace: props.workspace, action}));
    } catch (failure) {
      setNativeStatus(typeof failure === 'string' ? failure : 'Native OneDrive sign-in is unavailable.');
    } finally {
      if (action !== 'cancel') setNativeBusy(null);
    }
  }
  if (!cloudPreview || (confirmed && provider === 'github')) return <SyncedLibraryFixture {...props}/>;
  if (confirmed && provider === 'oneDrive') {
    return <CloudLibrary nativeReader={nativeAvailable} close={props.close} onBlockingChange={props.onBlockingChange}
      request={(request: CloudRequest) => invoke(nativeAvailable ? 'onedrive_native_library' : 'cloud_provider_fixture',{workspace:props.workspace,request})}/>;
  }
  return <AppModal open title="Synced Library" description="Choose where this library is stored." onClose={() => {
    if (nativeBusy === 'connect') void nativeAction('cancel');
    props.close();
  }}>
    <div className="next-sync-setup-stack">
      <SyncedLibraryStoragePicker available={githubAvailable ? ['github','oneDrive'] : ['oneDrive']}
        selected={provider} choose={value => {if (value !== 'googleDrive') setProvider(value);}}/>
      <p>{nativeAvailable && provider === 'oneDrive' ? "OneDrive reading is available only in this disposable build. Changes stay on this device." : "OneDrive uses a disposable example in this build."}</p>
      {nativeAvailable && provider === 'oneDrive' && <div className="next-sync-setup-stack">
        <button type="button" className="library-button" disabled={!!nativeBusy}
          onClick={() => void nativeAction('connect')}>Verify native OneDrive sign-in</button>
        <button type="button" className="library-button" disabled={!!nativeBusy}
          onClick={() => void nativeAction('refresh')}>Refresh native grant</button>
        {nativeBusy === 'connect' && <button type="button" className="library-button"
          onClick={() => void nativeAction('cancel')}>Cancel native sign-in</button>}
        {nativeStatus && <p role="status">{nativeStatus}</p>}
      </div>}
      <button type="button" className="library-button library-button-primary" disabled={!provider || !!nativeBusy}
        onClick={() => setConfirmed(true)}>Continue</button>
    </div>
  </AppModal>;
}
