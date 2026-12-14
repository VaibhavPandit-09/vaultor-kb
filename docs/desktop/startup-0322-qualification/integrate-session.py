from pathlib import Path
import sys
text=Path(sys.argv[1]).read_text()
text='\n'.join(line for line in text.splitlines() if not line.startswith('import ') or " from './" not in line or 'qualificationIdentity' in line)+'\n'
anchor="const collection = await request({kind:'createCollection',name:'Retain this collection',parentId:null});"
assert text.count(anchor)==1
probe="""
{
  const {checkSession}=await import(process.env.VAULTOR_SESSION_PROBE_URL);
  const afterQuit=async()=>{
    await eventually(()=>installedPids().length===0,'normal application Quit ended the process');
    app.socket.close();
    app=await attach(exe);
  };
  let passed;
  try {
    passed=await checkSession({request,evaluate:code=>app.evaluate(code),send:(method,params)=>app.send(method,params),eventually,afterQuit});
  } finally {
    if(installedPids().length)await quitNext();
    await uninstallNext();
  }
  process.exit(passed?0:3);
}
"""
Path(sys.argv[2]).write_text(text.replace(anchor,probe+anchor))
