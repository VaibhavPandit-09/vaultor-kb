import {useState} from 'react';
import {colorValue,highlightPresets} from './editorColors';

export default function HighlightAliasSettings({aliases,save}:{
  aliases:Record<string,string>;save:(next:Record<string,string>)=>Promise<void>;
}){
  const [color,setColor]=useState(highlightPresets[0]);
  const [name,setName]=useState(aliases[color]??'');
  const [status,setStatus]=useState('');
  const [error,setError]=useState(false);
  const [saving,setSaving]=useState(false);
  const valid=Array.from(name.trim()).length<=64&&!/\p{Cc}/u.test(name);
  const changed=name.trim()!==(aliases[color]??'');
  return <form className="next-highlight-alias-settings" onSubmit={event=>{
    event.preventDefault();
    if(!valid||!changed||saving)return;
    const next={...aliases};
    if(name.trim())next[color]=name.trim();else delete next[color];
    setSaving(true);setStatus('Saving…');setError(false);
    void save(next).then(()=>{setName(next[color]??'');setStatus('Highlight name saved.');})
      .catch(error=>{setStatus(String(error));setError(true);}).finally(()=>setSaving(false));
  }}>
    <label>Color <select value={color} disabled={saving} onChange={event=>{
      const next=event.target.value;setColor(next);setName(aliases[next]??'');setStatus('');setError(false);
    }}>{highlightPresets.map(preset=><option key={preset} value={preset}>{preset}</option>)}</select></label>
    <span className="next-alias-sample" aria-hidden style={{backgroundColor:colorValue(color,'highlight')??undefined}}/>
    <label>Name <input value={name} maxLength={128} disabled={saving} placeholder={color}
      onChange={event=>{setName(event.target.value);setStatus('');setError(false);}}/></label>
    <button type="submit" className="library-button" disabled={!valid||!changed||saving}>Save name</button>
    {!valid&&<span role="alert">Use up to 64 characters and remove control characters.</span>}
    {status&&<span role={error?'alert':'status'}>{status}</span>}
  </form>;
}
