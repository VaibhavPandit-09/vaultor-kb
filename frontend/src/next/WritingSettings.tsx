import {useCallback,useEffect,useRef,useState} from 'react';
import {SettingsRow} from '../components/SettingsPresentation';
import {
  changeWritingWord,listWritingWords,liveWritingModes,writingDialects,writingEnabled,
  type DictionaryScope,type LiveWritingMode,type WritingDialect,type WritingPreferences,
} from './writing';

export default function WritingSettings({preferences,saving,workspaceAvailable,save}:{
  preferences?:WritingPreferences;saving:boolean;workspaceAvailable:boolean;save:(value:WritingPreferences)=>void;
}){
  const enabled=writingEnabled(preferences);
  const [scope,setScope]=useState<DictionaryScope>('personal');
  return <section className="settings-section">
    <div className="settings-section-heading"><h3>Writing Assistant</h3><span>This installation</span></div>
    <SettingsRow label="Writing Assistant" description="Check the active paragraph after a typing pause. Full-note review is always on demand.">
      <button type="button" role="switch" className="settings-switch" aria-label="Enable Writing Assistant"
        aria-checked={enabled} disabled={saving} onClick={()=>save({...preferences,mode:enabled?'off':'essential'})}><span/></button>
    </SettingsRow>
    {enabled&&<>
      <SettingsRow label="Writing mode" description="Review only keeps inline findings off.">
        <select aria-label="Writing mode" disabled={saving} value={preferences?.mode??'essential'}
          onChange={event=>save({...preferences,mode:event.target.value as LiveWritingMode|'reviewOnly'})}>
          {Object.entries(liveWritingModes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          <option value="reviewOnly">Review only</option>
        </select>
      </SettingsRow>
      <SettingsRow label="Dictionary dialect">
        <select aria-label="Default dictionary dialect" disabled={saving} value={preferences?.dialect??'american'}
          onChange={event=>save({...preferences,dialect:event.target.value as WritingDialect})}>
          {Object.entries(writingDialects).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select>
      </SettingsRow>
      {([
        ['checkHeadings','Check headings'],['checkTables','Check tables'],['showExplanations','Show explanations'],
      ] as const).map(([key,label])=>{
        return <SettingsRow key={key} label={label}>
          <button type="button" role="switch" className="settings-switch" aria-label={label}
            aria-checked={preferences?.[key]??true} disabled={saving}
            onClick={()=>save({...preferences,[key]:!(preferences?.[key]??true)})}><span/></button>
        </SettingsRow>;
      })}
      <SettingsRow label="Custom dictionary" description="Personal words apply to this installation. Workspace words apply only to the current workspace.">
        <select aria-label="Dictionary scope" value={scope} onChange={event=>setScope(event.target.value as DictionaryScope)}>
          <option value="personal">Personal</option>
          <option value="workspace" disabled={!workspaceAvailable}>Current workspace</option>
        </select>
      </SettingsRow>
      <DictionaryWords key={scope} scope={scope}/>
    </>}
  </section>;
}

function DictionaryWords({scope}:{scope:DictionaryScope}){
  const [words,setWords]=useState<string[]>();
  const [word,setWord]=useState('');
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [filter,setFilter]=useState('');
  const active=useRef(false);
  const readVersion=useRef(0);

  const refresh=useCallback(async()=>{
    const version=++readVersion.current;
    const current=()=>active.current&&version===readVersion.current;
    setBusy(true);setError('');
    try {
      const entries=await listWritingWords(scope);
      if(current())setWords(entries);
    }catch(cause){if(current())setError(String(cause));}
    finally{if(current())setBusy(false);}
  },[scope]);

  useEffect(()=>{
    active.current=true;
    void refresh();
    return()=>{active.current=false;readVersion.current++;};
  },[refresh]);

  async function change(value:string,op:'dictionaryAdd'|'dictionaryRemove'){
    setBusy(true);setError('');
    try{
      await changeWritingWord(scope,value,op);
      if(!active.current)return;
      if(op==='dictionaryAdd')setWord('');
      await refresh();
    }catch(cause){
      if(active.current){setError(String(cause));setBusy(false);}
    }
  }
  const trimmed=word.trim();
  const matches=words?.filter(value=>value.toLowerCase().includes(filter.trim().toLowerCase()))??[];
  return <section className="next-writing-dictionary" aria-label={scope==='personal'?'Personal dictionary':'Workspace dictionary'} aria-busy={busy}>
    <form onSubmit={event=>{event.preventDefault();if(trimmed&&!busy)void change(trimmed,'dictionaryAdd');}}>
      <input aria-label="Word to add" placeholder="Word to add" value={word} maxLength={256} disabled={busy}
        onChange={event=>setWord(event.target.value)}/>
      <button type="submit" className="library-button" disabled={busy||!trimmed}>Add word</button>
    </form>
    {(words?.length??0)>20&&<input type="search" aria-label="Filter dictionary words" placeholder="Filter words"
      value={filter} onChange={event=>setFilter(event.target.value)}/>}
    {busy&&<p role="status">Loading dictionary…</p>}
    {error&&<p role="alert">{error} <button type="button" className="library-button" disabled={busy} onClick={()=>void refresh()}>Reload words</button></p>}
    {words&&<p>{matches.length===0?'No matching words':`${matches.length} ${matches.length===1?'word':'words'}${matches.length>50?' · showing first 50':''}`}</p>}
    <ul>{matches.slice(0,50).map(value=><li key={value}><span>{value}</span>
      <button type="button" className="library-button" aria-label={'Remove '+value} disabled={busy} onClick={()=>void change(value,'dictionaryRemove')}>Remove</button>
    </li>)}</ul>
  </section>;
}
