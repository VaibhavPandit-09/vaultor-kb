"""Apply only the local measurement adapter to the existing installed harness."""
from pathlib import Path
import sys
text = Path(sys.argv[1]).read_text()
text = '\n'.join(line for line in text.splitlines() if not line.startswith('import ') or " from './" not in line or 'qualificationIdentity' in line) + '\n'
anchor = "const collection = await request({kind:'createCollection',name:'Retain this collection',parentId:null});"
assert text.count(anchor) == 1
body = """
{
  const { performance } = await import('node:perf_hooks');
  const { measureStartup } = await import(process.env.VAULTOR_STARTUP_PROBE_URL);
  let primaryError;
  try {
    await measureStartup({dir,transfer,request,eventually,send:(method,args)=>app.send(method,args),evaluate:source=>app.evaluate(source),
      restart:async()=>{
        await quitNext();
        let processStart, debuggerAttachRetries=0;
        app=await attach(exe,false,undefined,{
          spawned:()=>{processStart=performance.now()},
          debuggerRetry:()=>{debuggerAttachRetries++},
        });
        return {processStart,debuggerAttachRetries,debuggerReadyMs:performance.now()-processStart};
      },
    });
  } catch (error) {
    primaryError=error;
    console.error(error);
    throw error;
  } finally {
    let cleanupTimer;
    try {
      await Promise.race([quitNext(),new Promise((_,reject)=>{
        cleanupTimer=setTimeout(()=>reject(Error('Graceful app exit exceeded 10 seconds on disposable runner')),10000);
      })]);
      console.log('Disposable app exited; hosted job disposes the installed profile.');
    } catch (cleanupError) {
      console.error(cleanupError);
      if(!primaryError) process.exit(1);
    } finally {clearTimeout(cleanupTimer);}
    if(primaryError) process.exit(1);
  }
  process.exit(0);
}
"""
text = text.replace(anchor,body+anchor)
text = text.replace("async function attach(executable, electron = false, webviewProfile)", "async function attach(executable, electron = false, webviewProfile, observe)")
needle = "  const child = spawn(executable, electron ? flags.split(' ') : [], {"
assert text.count(needle)==1
text = text.replace(needle,"  observe?.spawned();\n"+needle)
needle = "      const marker = await readFile(portFile,'utf8');"
assert text.count(needle)==1
text = text.replace(needle,"      const marker = await readFile(portFile,'utf8').catch(error=>{observe?.debuggerRetry();throw error});")
Path(sys.argv[2]).write_text(text)
