import {useEffect,useRef,useState} from 'react';
import {ChevronDown} from 'lucide-react';
import {Channel,invoke} from '@tauri-apps/api/core';
import {linkedCommand} from './linked';

const installedNotes = import.meta.glob('./installed-release-notes/*.txt', {
  eager:true, query:'?raw', import:'default',
}) as Record<string,string>;
const releaseHistory = 'https://github.com/VaibhavPandit-09/vaultor-kb/releases';

type UpdateOffer = {id:number; version:string; notes:string|null};
type TransferEvent = {phase:'downloading'; received:number; total:number|null; elapsed_ms:number}
  | {phase:'waiting'|'stalled'|'retrying'|'verifying'};
type Sample = {received:number; elapsed_ms:number};
type Transfer = {received:number; total:number|null; rate?:number};
type Phase = 'idle'|'checking'|'current'|'offered'|'connecting'|'downloading'|'waiting'|
  'stalled'|'retrying'|'verifying'|'ready'|'installing'|'checkError'|'downloadError'|'installError';

const messages:Partial<Record<Phase,string>> = {
  checking:'Checking for a signed Windows update…',
  current:'No newer Windows update is available.',
  connecting:'Connecting to download the Windows installer…',
  downloading:'Downloading the Windows installer…',
  waiting:'Waiting for more installer data…',
  stalled:'The download stalled. No data arrived for 15 seconds.',
  retrying:'Retrying the download from the beginning…',
  verifying:'Verifying the installer signature…',
  ready:'The installer signature is verified. Ready to install.',
  installing:'Preparing to install and restart…',
};
const transferPhases:Phase[] = ['connecting','downloading','waiting','stalled','retrying','verifying'];

function formatBytes(bytes:number) {
  if (bytes < 1024) return bytes+' B';
  if (bytes < 1024**2) return (bytes/1024).toFixed(1)+' KiB';
  return (bytes/1024**2).toFixed(1)+' MiB';
}

function TransferProgress({transfer, waiting}: {transfer:Transfer; waiting:boolean}) {
  const {received,total,rate}=transfer;
  const known=total!==null&&total>0;
  const remaining=known&&rate&&!waiting ? Math.ceil((total-received)/rate) : 0;
  const eta=remaining>=60 ? Math.ceil(remaining/60)+' min' : remaining+' sec';
  return <div className="next-update-transfer">
    <progress aria-label="Installer download" max={known?total:undefined} value={known?received:undefined}/>
    <span>{formatBytes(received)}{known?` of ${formatBytes(total)} (${Math.floor(100*received/total)}%)`:' received'}</span>
    {!waiting&&rate&&<span>{formatBytes(rate)}/s{remaining>0&&remaining<=3600?` · About ${eta} remaining`:''}</span>}
  </div>;
}

export function useWindowsUpdateSession(enabled=true) {
  const [available,setAvailable]=useState(false);
  const [currentVersion,setCurrentVersion]=useState('');
  const [offer,setOffer]=useState<UpdateOffer|null>(null);
  const [phase,setPhase]=useState<Phase>('idle');
  const [transfer,setTransfer]=useState<Transfer>();
  const [error,setError]=useState('');
  const [historyError,setHistoryError]=useState(false);
  const active=useRef<object|null>(null);


  async function openHistory() {
    setHistoryError(false);
    try { await linkedCommand({op:'web',url:releaseHistory}); }
    catch { setHistoryError(true); }
  }

  useEffect(()=>{
    if (!enabled) return;
    let mounted=true;
    void invoke<[string,boolean]>('next_update_info').then(([current,installed])=>{
      if (!mounted) return;
      setCurrentVersion(current);
      setAvailable(installed);
    }).catch(()=>{});
    return ()=>{mounted=false;active.current=null;};
  },[enabled]);

  async function perform(start:Phase, failure:Phase, task:(isCurrent:()=>boolean)=>Promise<void>) {
    if (active.current) return;
    const operation={};
    active.current=operation;
    const isCurrent=()=>active.current===operation;
    setError('');
    setHistoryError(false);
    setPhase(start);
    try { await task(isCurrent); }
    catch(error) {
      if (isCurrent()) {
        setError(String(error));
        setPhase(failure);
      }
    } finally {
      if (isCurrent()) active.current=null;
    }
  }

  function check() {
    return perform('checking','checkError',async isCurrent=>{
      setOffer(null);
      setTransfer(undefined);
      const next=await invoke<UpdateOffer|null>('check_next_update');
      if (!isCurrent()) return;
      setOffer(next);
      setPhase(next?'offered':'current');
    });
  }

  function download(next:UpdateOffer) {
    return perform('connecting','downloadError',async isCurrent=>{
      setTransfer(undefined);
      let samples:Sample[]=[];
      const progress=new Channel<TransferEvent>(event=>{
        if (!isCurrent()) return;
        setPhase(event.phase);
        if (event.phase==='downloading') {
          const sample={received:event.received,elapsed_ms:event.elapsed_ms};
          const previous=samples.at(-1);
          if (!previous||sample.received>previous.received) {
            samples=[...samples.filter(point=>point.elapsed_ms>=sample.elapsed_ms-6000),sample];
          }
          const first=samples[0];
          const interval=first ? sample.elapsed_ms-first.elapsed_ms : 0;
          const rate=first&&samples.length>=3&&interval>=2000
            ? (sample.received-first.received)*1000/interval : undefined;
          setTransfer({received:event.received,total:event.total,rate});
        } else {
          samples=[];
          if (event.phase==='retrying') setTransfer(undefined);
        }
      });
      await invoke('download_next_update',{offerId:next.id,progress});
      if (isCurrent()) setPhase('ready');
    });
  }

  function apply(version:string, install:(version:string)=>Promise<void>) {
    return perform('installing','installError',async isCurrent=>{
      await install(version);
      if (isCurrent()) setPhase('ready');
    });
  }

  return {available,currentVersion,offer,phase,transfer,error,historyError,openHistory,check,download,apply};
}

type Installer = (version:string)=>Promise<void>;
type UpdateSession = ReturnType<typeof useWindowsUpdateSession>;

export default function WindowsUpdates({install}:{install?:Installer}) {
  const session=useWindowsUpdateSession();
  return <WindowsUpdateControls session={session} install={install}/>;
}

export function WindowsUpdateControls({session,install}:{session:UpdateSession;install?:Installer}) {
  const {available,currentVersion,offer,phase,transfer,error,historyError,openHistory,check,download,apply}=session;
  const notes=installedNotes['./installed-release-notes/'+currentVersion+'.txt'];
  const transferring=transferPhases.includes(phase);
  const busy=phase==='checking'||transferring||phase==='installing';
  const signatureError=error.includes('signature verification failed');
  const canInstall=phase==='ready'||phase==='installing'||phase==='installError';
  const hasAction=Boolean(offer&&!signatureError);
  return <section className="next-installation-controls" aria-label="Windows updates">
    {offer
      ? <div className="next-update-versions"><span>Installed <strong>{currentVersion}</strong></span><span>Available <strong>{offer.version}</strong></span></div>
      : <div>{currentVersion?`Vaultor Next ${currentVersion}${available?'':' · development'}`:'Vaultor Next · Tauri / Rust / SQLite'}</div>}
    {available&&install&&<>
      <div className="next-update-actions">
        <button type="button" className={`library-button next-settings-action${hasAction?'':' library-button-primary'}`} aria-disabled={busy} onClick={()=>{if (!busy) void check();}}>{phase==='checkError'?'Retry update check':'Check for updates'}</button>
        {offer&&hasAction&&<button type="button" className="library-button library-button-primary next-settings-action" aria-disabled={busy}
          onClick={()=>{if (!busy) void (canInstall?apply(offer.version,install):download(offer));}}>
          {canInstall?'Update and restart':phase==='downloadError'?'Retry download':'Download update'}
        </button>}
      </div>
      <div role="status" aria-atomic="true">{error||messages[phase]}</div>
      {transferring&&transfer&&phase!=='verifying'&&<TransferProgress transfer={transfer} waiting={phase!=='downloading'}/>}
      {transferring&&<p className="next-update-secondary">Closing Settings does not stop the download.</p>}
      {error&&<div>
        {signatureError
          ? <p>Do not run this installer. Report the verification error.</p>
          : <p>No update was installed. Try again or visit{' '}
          <a href={releaseHistory} onClick={event=>{event.preventDefault();void openHistory();}}>official GitHub Releases</a>
          {' '}for the latest stable Windows installer. Verify its SHA-256 before running it.</p>}
      </div>}
    </>}
    {historyError&&<p role="status">Could not open GitHub. Visit {releaseHistory} in your browser.</p>}
    <details className="next-settings-disclosure">
      <summary>What's New <ChevronDown size={18} aria-hidden="true"/></summary>
      <section aria-label="Installed release notes">
        {currentVersion&&<h3>Vaultor Next {currentVersion}</h3>}
        {notes
          ? <p className="next-update-notes">{notes.trim()}</p>
          : <p>{currentVersion?'Notes for this version are not bundled.':'The installed version is unavailable.'}</p>}
        <a href={releaseHistory} onClick={event=>{event.preventDefault();void openHistory();}}>Earlier release notes on GitHub</a>
      </section>
    </details>
    {offer&&<section className="next-update-offer" aria-label={`Release notes for ${offer.version}`}>
      <h4>Release notes for {offer.version}</h4>
      {offer.notes
        ? <p className="next-update-notes">{offer.notes}</p>
        : <p>Release notes for this version are unavailable here.</p>}
      <p className="next-update-secondary">These notes cover the target version only. For changes after {currentVersion} through {offer.version}, see{' '}
        <a href={releaseHistory} onClick={event=>{event.preventDefault();void openHistory();}}>GitHub release history</a>.
      </p>
    </section>}
  </section>;
}
