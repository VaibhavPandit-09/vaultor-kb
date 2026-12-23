import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState, type ComponentProps } from 'react';
import AppModal from '../components/modals/AppModal';
import CloudLibrary, { type CloudRequest, type CloudMounts } from './CloudLibrary';
import GoogleDriveSetup from './GoogleDriveSetup';
import SyncedLibraryFixture from './SyncedLibraryFixture';
import { SyncedLibraryStoragePicker } from './SyncedLibraryStoragePicker';

export default function SyncedLibraryEntry({ cloudPreview, fixtureTransport = false, githubAvailable, mounts, openGitHub, ...props }:
  ComponentProps<typeof SyncedLibraryFixture> & { cloudPreview: boolean; fixtureTransport?: boolean; githubAvailable: boolean; mounts?: CloudMounts; openGitHub?: () => void }) {
  const [provider, setProvider] = useState<'github' | 'oneDrive' | 'googleDrive' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [driveAvailable, setDriveAvailable] = useState<boolean | null>(null);
  const [nativeAvailable, setNativeAvailable] = useState<boolean | null>(null);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeStatus, setNativeStatus] = useState('');
  const [needSignIn, setNeedSignIn] = useState(false);
  const [destination, setDestination] = useState<string>();
  const [showConnection, setShowConnection] = useState(false);
  useEffect(() => {
    if (!cloudPreview) return;
    let active = true;
    void invoke<boolean>('onedrive_native_available').then(available => {
      if (active) setNativeAvailable(available);
    }).catch(() => { if (active) setNativeAvailable(false); });
    void invoke<boolean>('google_drive_native_available').then(available => {
      if (active) setDriveAvailable(available);
    }).catch(() => { if (active) setDriveAvailable(false); });
    return () => { active = false; };
  }, [cloudPreview]);
  const requestOneDrive = (request: CloudRequest) =>
    invoke<{ location: string }>('onedrive_native_library', { workspace: props.workspace, request });

  async function prepareOneDrive(connect: boolean) {
    if (nativeBusy) return;
    setNativeBusy(true);
    setNativeStatus('');
    try {
      if (connect) {
        const result = await invoke<{ connected: boolean; message: string }>('onedrive_native_auth', {workspace: props.workspace, action: 'connect'});
        setNativeStatus(result.message);
        if (!result.connected) return;
      }
      const result = await requestOneDrive({op: 'status'});
      setDestination(result.location);
      setShowConnection(false);
      setNeedSignIn(false);
    } catch {
      setNeedSignIn(true);
      if (connect) setNativeStatus(previous => previous || 'Could not connect. Try again.');
    } finally { setNativeBusy(false); }
  }
  if (!cloudPreview || (confirmed && provider === 'github')) return <SyncedLibraryFixture {...props}/>;
  if (confirmed && provider === 'googleDrive' && driveAvailable) {
    return <GoogleDriveSetup workspace={props.workspace} close={props.close} onBlockingChange={props.onBlockingChange} mounts={mounts}/>;
  }
  if (confirmed && ((provider === 'oneDrive' && nativeAvailable === true) ||
    (fixtureTransport && (provider === 'oneDrive' || provider === 'googleDrive')))) {
    return <CloudLibrary nativeReader={provider === 'oneDrive' && nativeAvailable === true} openOnMount={provider === 'oneDrive' && nativeAvailable === true} mounts={mounts} close={props.close} onBlockingChange={props.onBlockingChange}
      request={(request: CloudRequest) => invoke(provider === 'oneDrive' && nativeAvailable ? 'onedrive_native_library' : 'cloud_provider_fixture',{workspace:props.workspace,request,provider})}
      reconnect={provider === 'oneDrive' && nativeAvailable ? async () => {
        const result = await invoke<{ connected: boolean; message: string }>('onedrive_native_auth', {workspace: props.workspace, action: 'connect'});
        return result.connected ? { ...result, message: 'Account reconnected. Refresh files when you’re ready.' } : result;
      } : undefined}
      cancelReconnect={() => void invoke('onedrive_native_auth', {workspace: props.workspace, action: 'cancel'}).catch(() => {})}/>;
  }
  const oneDriveSetup = nativeAvailable && provider === 'oneDrive';
  const storageAvailable = [
    ...(githubAvailable ? ['github' as const] : []),
    ...(nativeAvailable || fixtureTransport ? ['oneDrive' as const] : []),
    ...(driveAvailable || fixtureTransport ? ['googleDrive' as const] : []),
  ];
  return <AppModal open title={destination ? 'Library destination' : 'Synced Library'}
    description={destination ? 'Files in this folder will be available offline.' : 'Choose where this library is stored.'}
    onClose={() => { if (!nativeBusy) props.close(); }}>
    <div className="next-sync-setup-stack">
      {destination ? <>
        <p>{destination}</p>
        <p>Sync is unavailable. Local edits are kept on this device.</p>
        <button type="button" className="library-button library-button-primary" disabled={nativeBusy}
          onClick={() => setConfirmed(true)}>Open library</button>
        <button type="button" className="library-button" disabled={nativeBusy}
          onClick={() => setShowConnection(value => !value)} aria-expanded={showConnection}>Connection settings</button>
        {showConnection && <div className="next-sync-setup-stack">
          <button type="button" className="library-button" disabled={nativeBusy}
            onClick={() => void prepareOneDrive(true)}>Reconnect account</button>
          {nativeBusy && <button type="button" className="library-button"
            onClick={() => void invoke('onedrive_native_auth', {workspace: props.workspace, action: 'cancel'}).catch(() => {})}>Cancel sign-in</button>}
          {nativeStatus && <p role="status">{nativeStatus}</p>}
          <button type="button" className="library-button" disabled={nativeBusy} onClick={() => {
            setDestination(undefined);
            setShowConnection(false);
          }}>Change storage</button>
        </div>}
      </> : <>
        <SyncedLibraryStoragePicker available={storageAvailable}
          selected={provider} choose={choice => {
            if (nativeBusy) return;
            setProvider(choice);
            setNeedSignIn(false);
            setNativeStatus('');
          }}/>
        {oneDriveSetup && nativeStatus && <p role="status">{nativeStatus}</p>}
        {oneDriveSetup && nativeBusy && <p role="status">Checking connection…</p>}
        {oneDriveSetup && nativeBusy && needSignIn && <button type="button" className="library-button"
          onClick={() => void invoke('onedrive_native_auth', {workspace: props.workspace, action: 'cancel'}).catch(() => {})}>Cancel sign-in</button>}
        <button type="button" className="library-button library-button-primary" disabled={!provider || nativeBusy || !storageAvailable.includes(provider)
          || (provider === 'oneDrive' && nativeAvailable === null) || (provider === 'googleDrive' && driveAvailable === null)}
          onClick={() => {
            if (oneDriveSetup) void prepareOneDrive(needSignIn);
            else if (provider === 'github' && openGitHub) openGitHub();
            else setConfirmed(true);
          }}>
          {oneDriveSetup && needSignIn ? 'Sign in with Microsoft' : 'Continue'}
        </button>
      </>}
    </div>
  </AppModal>;
}
