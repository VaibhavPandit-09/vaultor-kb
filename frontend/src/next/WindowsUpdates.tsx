import {useEffect,useState} from 'react';
import {ChevronDown} from 'lucide-react';
import {invoke} from '@tauri-apps/api/core';
import {linkedCommand} from './linked';

const installedNotes = import.meta.glob('./installed-release-notes/*.txt', {
  eager:true, query:'?raw', import:'default',
}) as Record<string,string>;

type UpdateOffer = {version:string; notes:string|null};
const releaseHistory = 'https://github.com/VaibhavPandit-09/vaultor-kb/releases';

export default function WindowsUpdates({install}:{install?:(version:string)=>Promise<void>}) {
  const [application,setApplication]=useState('Vaultor Next · Tauri / Rust / SQLite');
  const [available,setAvailable]=useState(false);
  const [busy,setBusy]=useState(false);
  const [currentVersion,setCurrentVersion]=useState('');
  const [offer,setOffer]=useState<UpdateOffer|null>(null);
  const [status,setStatus]=useState('');
  const [checkFailed,setCheckFailed]=useState(false);
  const [historyError,setHistoryError]=useState(false);
  const notes=installedNotes['./installed-release-notes/'+currentVersion+'.txt'];

  async function openHistory() {
    setHistoryError(false);
    try { await linkedCommand({op:'web',url:releaseHistory}); }
    catch { setHistoryError(true); }
  }

  useEffect(()=>{
    void invoke<[string,boolean]>('next_update_info').then(([current,installed])=>{
      setCurrentVersion(current);
      setApplication(`Vaultor Next ${current}${installed?'':' · development'}`);
      setAvailable(installed);
    }).catch(()=>{});
  },[]);

  async function check() {
    setBusy(true);
    setOffer(null);
    setCheckFailed(false);
    setHistoryError(false);
    setStatus('Checking for a signed Windows update…');
    try {
      const next=await invoke<UpdateOffer|null>('stage_next_update');
      setOffer(next);
      setStatus(next?`The Vaultor Next ${next.version} installer is verified and ready.`:'No newer Windows update is available.');
    } catch(error) {
      setCheckFailed(true);
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function apply(next:string) {
    setBusy(true);
    try { await install?.(next); }
    finally { setBusy(false); }
  }

  return <div className="next-installation-controls">
    <div>{application}</div>
    <details className="next-settings-disclosure">
      <summary>What's New <ChevronDown size={18} aria-hidden="true"/></summary>
      <section aria-label="Installed release notes">
        {currentVersion&&<h3>Vaultor Next {currentVersion}</h3>}
        {notes
          ? <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{notes.trim()}</p>
          : <p>{currentVersion?'Notes for this version are not bundled.':'The installed version is unavailable.'}</p>}
        <a href={releaseHistory} onClick={event=>{event.preventDefault();void openHistory();}}>Earlier release notes on GitHub</a>
        {historyError&&<p role="status">Could not open GitHub. Visit {releaseHistory} in your browser.</p>}
      </section>
    </details>
    {available&&install&&<>
      <button type="button" className="library-button next-settings-action" disabled={busy} onClick={()=>void check()}>{checkFailed?'Retry update check':'Check for updates'}</button>
      {status&&<div role="status">{status}</div>}
      {checkFailed&&<div>
        <p>No update was installed. Retry the check or visit{' '}
          <a href={releaseHistory} onClick={event=>{event.preventDefault();void openHistory();}}>official GitHub Releases</a>
          {' '}for the latest stable Windows installer. Verify its SHA-256 before running it.
          If signature verification failed, stop and report the error.</p>
        {historyError&&<p role="status">Could not open GitHub. Visit {releaseHistory} in your browser.</p>}
      </div>}
      {offer&&<section aria-label={`Release notes for ${offer.version}`}>
        <h3>Release notes for {offer.version}</h3>
        {offer.notes
          ? <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{offer.notes}</p>
          : <p>Release notes for this version are unavailable here.</p>}
        <p>This screen shows notes for the target version only. For changes after {currentVersion} through {offer.version}, see GitHub Releases at {releaseHistory}.</p>
        <button type="button" className="library-button next-settings-action" disabled={busy} onClick={()=>void apply(offer.version)}>Update and restart</button>
      </section>}
    </>}
  </div>;
}
