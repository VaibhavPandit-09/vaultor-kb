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
  const {createInterface}=await import('node:readline');
  const {fileURLToPath}=await import('node:url');
  let monitor;
  const startMemory=async()=>{
    const script=fileURLToPath(new URL('./sample-private.ps1',process.env.VAULTOR_STARTUP_PROBE_URL));
    monitor=spawn('pwsh',['-NoProfile','-File',script],{windowsHide:true,stdio:['pipe','pipe','inherit']});
    const exit=new Promise(resolve=>monitor.once('exit',resolve));
    const output=createInterface({input:monitor.stdout});
    const rows=[];
    let began;
    await Promise.race([
      new Promise(resolve=>output.once('line',line=>{assert.equal(line.trim(),'READY');resolve();})),
      exit.then(()=>{throw Error('Memory sampler exited before readiness')}),
    ]);
    output.on('line',line=>{rows.push(JSON.parse(line));});
    return {
      enroll:pid=>{began=performance.now();monitor.stdin.end(String(pid)+'\\n');},
      phase:()=>performance.now()-began,
      stop:async()=>{monitor.kill();await exit;return rows;},
    };
  };
  let primaryError;
  try {
    await measureStartup({dir,transfer,request,eventually,startMemory,send:(method,args)=>app.send(method,args),evaluate:source=>app.evaluate(source),
      restart:async(onPid)=>{
        await quitNext();
        let processStart, debuggerAttachRetries=0;
        app=await attach(exe,false,undefined,{
          spawned:()=>{processStart=performance.now()},
          launched:onPid,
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
    if(monitor&&!monitor.killed)monitor.kill();
    try {await quitNext(); await uninstallNext();}
    catch (cleanupError) {if(!primaryError) throw cleanupError; console.error(cleanupError);}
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
needle = "  child.on('error', e => console.error(e.message));"
assert text.count(needle)==1
text=text.replace(needle,"  observe?.launched?.(child.pid);\n"+needle)
Path(sys.argv[2]).write_text(text)
