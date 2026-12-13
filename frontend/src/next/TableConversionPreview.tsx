import {useMemo,useState} from 'react';
import AppModal from '../components/modals/AppModal';
import {parseTableText,type TableDelimiter} from './editorFileContent';

type Preview=ReturnType<typeof parseTableText>;
const names:Record<TableDelimiter,string>={',':'comma','\t':'tab',';':'semicolon'};
export default function TableConversionPreview({source,close,accept}:{
  source:string;close:()=>void;accept:(preview:Preview,header:boolean)=>void;
}){
  const [delimiter,setDelimiter]=useState<TableDelimiter|''>('');
  const [header,setHeader]=useState(false);
  const [pad,setPad]=useState(false);
  const {preview,error}=useMemo(()=>{
    try{return {preview:parseTableText(source,delimiter||undefined),error:''};}
    catch(error){return {preview:null,error:error instanceof Error?error.message:'Could not read the selected table text.'};}
  },[source,delimiter]);
  const columns=preview?Math.min(preview.width,8):0;
  const sample=preview?.rows.slice(0,6)??[];
  const truncated=Boolean(preview&&(preview.rows.length>sample.length||preview.width>columns));
  return <AppModal open title="Text to table" onClose={close} footer={<>
    <button type="button" onClick={close}>Cancel</button>
    <button type="button" disabled={!preview||Boolean(preview.uneven&&!pad)}
      onClick={()=>{if(preview&&(!preview.uneven||pad))accept(preview,header);}}>Convert to table</button>
  </>}>
    <div className="space-y-3">
      <label className="flex flex-wrap items-center gap-2">Delimiter
        <select className="library-button" value={delimiter} onChange={event=>setDelimiter(event.target.value as TableDelimiter|'')}>
          <option value="">Detect automatically</option>
          <option value=",">Comma (CSV)</option><option value={'\t'}>Tab (TSV)</option><option value=";">Semicolon</option>
        </select>
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={header} onChange={event=>setHeader(event.target.checked)}/>Use first row as headers</label>
      {error&&<p role="alert">{error}</p>}
      {preview&&<>
        <p role="status">{preview.rows.length} rows · {preview.width} columns · {names[preview.delimiter as TableDelimiter]??'no'} delimiter{truncated?' · showing the first rows and columns':''}</p>
        {preview.uneven&&<label className="flex items-start gap-2">
          <input type="checkbox" checked={pad} onChange={event=>setPad(event.target.checked)}/>Rows have different lengths. Pad short rows with empty cells.
        </label>}
        <div className="overflow-x-auto" tabIndex={0} aria-label="Table preview scroll area">
          <table aria-label="Table preview" className="w-full table-auto border-collapse text-left">
            {header&&<thead><tr>{Array.from({length:columns},(_,i)=><th key={i} scope="col" className="border p-1 whitespace-pre-wrap">{sample[0]?.[i]??''}</th>)}</tr></thead>}
            <tbody>{sample.slice(header?1:0).map((row,i)=><tr key={i}>{Array.from({length:columns},(_,col)=><td key={col} className="border p-1 whitespace-pre-wrap">{row[col]??''}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </>}
      <p>The selected text becomes cell values. Formatting, web links and highlights inside the selection will be removed.</p>
    </div>
  </AppModal>;
}
