
const os=require('node:os');
const A=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), cp=require('node:child_process'), http=require('node:http');
const ts=require('typescript'), {createInstrumenter}=require('istanbul-lib-instrument'), C=require('istanbul-lib-coverage'), {chromium}=require('playwright');
(async()=>{
const head=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const qa=fs.mkdtempSync(path.join(os.tmpdir(),'voltbench-report-'));
try {
const stage=path.join(qa,'instrumented'), report=path.join(qa,'server.json'), nodeReport=path.join(qa,'model.json');
fs.mkdirSync(stage,{recursive:true});
const sourceFiles=['src/app.ts','src/engine.ts','src/examples.ts','src/simulation-worker.ts','server.mjs'], layouts={};
const put=(filename,body)=>{const dest=path.join(stage,filename);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);};
const add=(filename, body)=>{const i=createInstrumenter({parserPlugins:filename.endsWith('.ts')?['typescript']:[],esModules:true,coverageVariable:'__voltCoverage__'});const s=i.instrumentSync(body,filename);layouts[filename]=i.lastFileCoverage();return s;};
for(const filename of sourceFiles){
 let body=add(filename,fs.readFileSync(filename,'utf8'));
 if(filename.endsWith('.ts')){
  const compiled=ts.transpileModule(body,{fileName:filename,compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,strict:true},reportDiagnostics:true});
  A.deepEqual(compiled.diagnostics,[]);
  body=compiled.outputText;
 }
 if(filename==='src/simulation-worker.ts')body+='\n{ const send=self.postMessage.bind(self); self.postMessage=(value,...rest)=>send({...value,__workerCoverage:globalThis.__voltCoverage__},...rest); }';
 put(filename.replace(/\.ts$/,'.js'),body);
}
for(const file of ['package.json','index.html','styles.css','favicon.svg','app.json','LICENSE','tests/engine.test.mjs'])put(file,fs.readFileSync(file));
const merge=C.createCoverageMap({});
const combine=raw=>{for(const [filename,value] of Object.entries(raw)){A.ok(sourceFiles.includes(filename));for(const k of ['statementMap','fnMap','branchMap'])A.deepEqual(JSON.parse(JSON.stringify(value[k])),JSON.parse(JSON.stringify(layouts[filename][k])));}merge.merge(raw);};
put('coverage-model.cjs','process.on("exit", () => require("node:fs").writeFileSync('+JSON.stringify(nodeReport)+', JSON.stringify(globalThis.__voltCoverage__)));');
const modelLog=cp.execFileSync(process.execPath,['--require','./coverage-model.cjs','./tests/engine.test.mjs'],{cwd:stage,encoding:'utf8'});
const passed=Number(/ pass (\d+)/.exec(modelLog)?.[1]);
A.ok(passed>=18&&/ fail 0\b/.test(modelLog)&&/ skipped 0\b/.test(modelLog));
fs.writeFileSync(path.join(qa,'instrumented-model-results.txt'),modelLog);
combine(JSON.parse(fs.readFileSync(nodeReport,'utf8')));
put('coverage-server.cjs',[
 'const fs=require("node:fs"), http=require("node:http");',
 'const listen=http.Server.prototype.listen;',
 'http.Server.prototype.listen=function (...args) { const [requestedPort,requestedHost]=args; this.once("listening",()=>process.send({port:this.address().port,requestedPort,requestedHost})); if(process.env.COVERAGE_EPHEMERAL==="1"){args[0]=0;args[1]="127.0.0.1";} return listen.apply(this,args); };',
 'process.on("message", message=>{',
 ' if(message==="coverage") { fs.writeFileSync('+JSON.stringify(report)+',JSON.stringify(globalThis.__voltCoverage__)); process.send({saved:true}); }',
 '});'
].join('\n'));
const server=cp.fork('server.mjs',[],{cwd:stage,env:{...process.env,PORT:'0',HOST:'127.0.0.1',COVERAGE_EPHEMERAL:'0'},execArgv:['--require','./coverage-server.cjs'],stdio:['ignore','pipe','pipe','ipc']});
let browser, errors=[];
const serverMessage=(predicate,child=server)=>new Promise((resolve,reject)=>{
 const timeout=setTimeout(()=>{clean();reject(new Error('No server receipt'));},8000);
 const message=m=>{if(predicate(m)){clean();resolve(m);}};
 const fail=code=>{clean();reject(new Error('Server exited '+code));};
 const clean=()=>{clearTimeout(timeout);child.removeListener('message',message);child.removeListener('exit',fail);};
 child.on('message',message);child.on('exit',fail);
});
try{
const {port}=await serverMessage(m=>m.port);
const url='http://127.0.0.1:'+port;

for(const resource of ['/','/src/app.js','/styles.css','/app.json','/favicon.svg'])A.equal((await fetch(url+resource)).status,200);
const headResponse=await fetch(url+'/',{method:'HEAD'});A.equal(headResponse.status,200);A.equal(await headResponse.text(),'');
A.equal((await fetch(url+'/',{method:'POST'})).status,405);
A.equal((await fetch(url+'/not-a-voltbench-file')).status,404);
A.equal((await fetch(url+'/package-lock.json')).status,404);
for(const rejected of ['/.hidden-fixture','/fixture%5C','/fixture%00'])A.equal((await fetch(url+rejected)).status,404);
const license=await fetch(url+'/LICENSE');
A.equal(license.status,200);A.equal(license.headers.get('content-type'),'application/octet-stream');A.match(await license.text(),/MIT License/);
const defaultEnv={...process.env,COVERAGE_EPHEMERAL:'1'};delete defaultEnv.PORT;delete defaultEnv.HOST;
const defaults=cp.fork('server.mjs',[],{cwd:stage,env:defaultEnv,execArgv:['--require','./coverage-server.cjs'],stdio:['ignore','pipe','pipe','ipc']});
try{
 const started=await serverMessage(m=>m.port,defaults);
 A.equal(started.requestedPort,5193);A.equal(started.requestedHost,'127.0.0.1');
 const local=await fetch('http://127.0.0.1:'+started.port+'/');
 A.equal(local.status,200);await local.arrayBuffer();
 const got=serverMessage(m=>m.saved,defaults);defaults.send('coverage');await got;
 combine(JSON.parse(fs.readFileSync(report,'utf8')));
}finally{
 if(defaults.exitCode===null&&defaults.signalCode===null){const stopped=require('node:events').once(defaults,'exit');defaults.kill();await stopped;}
}

browser=await chromium.launch({executablePath:process.env.VOLTBENCH_CHROMIUM || undefined});
const page=await browser.newPage({viewport:{width:1280,height:900}}), checks=[];
page.on('pageerror',e=>errors.push(e.message));
page.setDefaultTimeout(5000);
let accept=false;
page.on('dialog',dialog=>accept?dialog.accept():dialog.dismiss());
await page.route('**/*',r=>r.request().url().startsWith(url+'/')?r.continue():r.abort());
await page.addInitScript(()=>{
 const Base=Worker;
 window.__observedVoltWorkers=[];window.__nextVoltWorker='normal';
 window.Worker=class extends Base{
  constructor(...args){super(...args);this.addEventListener('message',e=>{if(e.data.__workerCoverage)window.__observedVoltWorkers.push({map:e.data.__workerCoverage,error:Boolean(e.data.error)});});}
  postMessage(...args){
   const action=window.__nextVoltWorker;window.__nextVoltWorker='normal';
   if(action==='hold')return;
   if(action==='fail'){queueMicrotask(()=>this.dispatchEvent(new Event('error')));return;}
   return super.postMessage(...args);
  }
 };
});
A.equal((await page.goto(url+'/')).status(),200);
const id=x=>page.locator('#'+x), press=x=>id(x).click(), text=x=>id(x).innerText();
const solved=()=>page.waitForFunction(()=>document.querySelector('#runStatus').textContent.includes('Solved'));
const state=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('kata-voltbench-v1')));
const harvest=async()=>{
 const {app,workers}=await page.evaluate(()=>({app:window.__voltCoverage__,workers:window.__observedVoltWorkers.splice(0)}));
 combine(app);
 for(const w of workers)combine(w.map);
 return workers;
};
await solved();A.match(await text('circuitTitle'),/RC low-pass/i);A.ok(await id('pointCount').innerText());
await page.evaluate(()=>{window.__nextVoltWorker='hold';});
await press('runBtn');
await page.waitForFunction(()=>window.__nextVoltWorker==='normal'&&document.querySelector('#runBtn').disabled);
await press('netlistTab');
await id('netlist').fill((await id('netlist').inputValue())+'\n* Change while solving');
A.match(await text('runStatus'),/Edited/);A.ok(await id('csvBtn').isDisabled());
await page.evaluate(()=>{window.__nextVoltWorker='fail';});
await press('runBtn');
await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('worker failed'));
A.ok(await id('runBtn').isEnabled());
await page.evaluate(()=>{
 const originalSetTimeout=window.setTimeout;
 window.__voltRestoreTimeout=()=>{window.setTimeout=originalSetTimeout;};
 window.setTimeout=(callback,delay,...args)=>originalSetTimeout(callback,delay===12000?30:delay,...args);
 window.__nextVoltWorker='hold';
});
await press('runBtn');
await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('Simulation exceeded'));
A.ok(await id('csvBtn').isDisabled());
await page.evaluate(()=>window.__voltRestoreTimeout());
await page.evaluate(()=>{window.__nextVoltWorker='hold';});
await press('runBtn');
await page.waitForFunction(()=>window.__nextVoltWorker==='normal'&&document.querySelector('#runBtn').disabled);
await page.keyboard.press('Control+Enter');
await solved();A.ok(await id('csvBtn').isEnabled());
await press('mapTab');

await press('helpBtn');A.equal(await id('guide').isVisible(),true);await press('closeGuide');
A.equal(await id('guide').isVisible(),false);
for(const edge of ['left','right','top','bottom']){
 await press('limitsBtn');
 const box=await id('guide').boundingBox();
 await page.mouse.click(box.x+2,box.y+2);A.equal(await id('guide').isVisible(),true);
 const x=edge==='left'?box.x-3:edge==='right'?box.x+box.width+3:box.x+box.width*.5;
 const y=edge==='top'?box.y-3:edge==='bottom'?box.y+box.height+3:box.y+box.height*.5;
 await page.mouse.click(x,y);A.equal(await id('guide').isVisible(),false);
}

for(const a of ['ac','op','dc','tran']){
 await page.locator('[data-analysis="'+a+'"]').click();
 if(a==='dc'){
  await page.waitForFunction(()=>/Solved|Check the circuit/.test(document.querySelector('#runStatus').textContent));
 }else await solved();
 if(a==='ac'){
  await id('acView').selectOption('phase');A.match(await text('plotSummary'),/phase/);
  await id('acView').selectOption('magnitude');
  const logChart=await id('chart').boundingBox();
  await page.mouse.move(logChart.x+logChart.width*.45,logChart.y+logChart.height*.5);
  A.match(await text('plotTooltip'),/Frequency:/);
 }
}
const chart=await id('chart').boundingBox();await page.mouse.move(chart.x+chart.width*.5,chart.y+chart.height*.5);
A.equal(await id('plotTooltip').isVisible(),true);await page.mouse.move(0,0);A.equal(await id('plotTooltip').isVisible(),false);
const traces=id('traceLegend').locator('button');const count=await traces.count();
for(let n=0;n<count;n++)await traces.nth(n).click();
for(let n=0;n<count;n++)await traces.nth(n).click();
const artifact=async(name,ext)=>{const [file]=await Promise.all([page.waitForEvent('download'),press(name)]);A.match(file.suggestedFilename(),ext);return fs.readFileSync(await file.path(),'utf8');};
A.match(await artifact('csvBtn',/\.csv$/),/,/);
A.match(await artifact('exportNetlist',/\.sp$/),/\.tran/i);
A.equal(JSON.parse(await artifact('saveBtn',/\.json$/)).format,'kata-voltbench');
checks.push('real Worker runs, analysis tabs/AC phase, plot tooltip/trace toggles, CSV/netlist/project export, guide');
const original=(await id('netlist').inputValue()).replace('\n* Change while solving','');
const input=page.getByLabel('R1 value');
await input.fill('2k');await input.press('Tab');
A.match(await id('netlist').inputValue(),/R1 .* 2k/);A.equal(await id('error').isVisible(),false);
await press('runBtn');await solved();
await input.fill('not-a-value');await input.press('Tab');A.equal(await id('error').isVisible(),true);
await press('netlistTab');A.equal(await id('netlist').isVisible(),true);
await id('netlist').fill('Invalid fixture\nD1 in 0 unknown\n.end');await press('mapTab');A.equal(await id('error').isVisible(),true);
await page.keyboard.press('Control+Enter');A.match(await text('runStatus'),/Check the circuit/);
await id('netlist').fill(original);await press('mapTab');A.equal(await id('mapView').isVisible(),true);
let good=0,bad=0;
for(const sample of await page.locator('[data-example]').evaluateAll(items=>items.map(x=>x.dataset.example))){
 accept=true;await page.locator('[data-example="'+sample+'"]').click();accept=false;await solved();
}
await press('netlistTab');await id('netlist').fill(original+'\n* local change');
await page.locator('[data-example="lowpass"]').click();
A.match(await id('netlist').inputValue(),/local change/);
await id('fileInput').setInputFiles([]);
await id('fileInput').setInputFiles({name:'oversize.sp',mimeType:'text/plain',buffer:Buffer.alloc(110001,32)});
await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('110 KB'));
await id('fileInput').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{"format":"wrong"}')});
await page.waitForFunction(()=>document.querySelector('#error').textContent.includes('Could not open'));
const inp='QA simple circuit\nV1 n 0 2\nR1 n 0 1k\n.op\n.end';
await id('fileInput').setInputFiles({name:'small.sp',mimeType:'text/plain',buffer:Buffer.from(inp)});
await solved();A.match(await text('circuitTitle'),/QA simple circuit/i);
const exported=JSON.stringify({format:'kata-voltbench',version:1,netlist:inp,analysis:'op'});
await id('fileInput').setInputFiles({name:'project.json',mimeType:'application/json',buffer:Buffer.from(exported)});
await solved();
await id('netlist').fill(inp);await page.locator('[data-analysis="ac"]').click();
await page.waitForFunction(()=>document.querySelector('#runStatus').textContent.includes('Check the circuit'));
A.match(await text('error'),/Add a .ac directive/);
const delivered=await harvest();good+=delivered.filter(x=>!x.error).length;bad+=delivered.filter(x=>x.error).length;
A.ok(good>5&&bad>=1,'Real Worker emitted coverage for successes and solver-rejected circuits: '+good+'/'+bad);
const testCircuit=async(netlist,title)=>{
 await press('netlistTab');
 await id('netlist').fill(netlist);
 await press('mapTab');
 await page.locator('[data-analysis="op"]').click();
 await solved();
 A.equal(await text('circuitTitle'),title);
};
const circular='Five nodes\nV1 n1 0 1\nR1 n1 n2 1k\nR2 n2 n3 1k\nR3 n3 n4 1k\nR4 n4 0 1k\n.op';
await testCircuit(circular,'Five nodes');A.match(await id('schematic').textContent(),/n4/);
const ladder=['Larger ladder','V1 n1 0 1',...Array.from({length:8},(_,n)=>`R${n+1} n${n+1} n${n+2} 1k`),'R9 n9 0 1k','.op'].join('\n');
await testCircuit(ladder,'Larger ladder');A.match(await id('schematic').textContent(),/Larger circuit/);
const tiny='Tiny voltage\nV1 tiny 0 1e-15\nR1 tiny 0 1k\n.op';
await testCircuit(tiny,'Tiny voltage');A.match(await text('operatingPoint'),/0.001/);
await page.locator('[data-example="lowpass"]').click();
A.equal(await text('circuitTitle'),'Tiny voltage');

accept=true;await page.locator('[data-example="lowpass"]').click();accept=false;await solved();
await page.locator('[data-analysis="ac"]').click();await solved();
const retained=await id('netlist').inputValue();
await press('netlistTab');await id('netlist').fill(retained+'\n* Edit without rerun');
await id('acView').selectOption('phase');
A.equal(await id('traceLegend').locator('button').count(),0);
A.ok(await id('csvBtn').isDisabled());
const emptyChart=await id('chart').boundingBox();
await page.mouse.move(0,0);await page.mouse.move(emptyChart.x+emptyChart.width*.5,emptyChart.y+emptyChart.height*.5);
A.equal(await id('plotTooltip').isVisible(),false);

await id('netlist').fill(inp);await page.locator('[data-analysis="op"]').click();await solved();
await page.waitForFunction(netlist=>{
 const saved=JSON.parse(localStorage.getItem('kata-voltbench-v1')||'{}');
 return saved.netlist===netlist && saved.analysis==='op';
},inp);
const project=await state();for(const w of await harvest())if(!w.error)good++;
await page.reload();
A.equal(await id('netlist').inputValue(),project.netlist);
A.equal(await page.locator('[data-analysis="op"]').getAttribute('aria-pressed'),'true');
await solved();
for(const w of await harvest())if(!w.error)good++;
await page.evaluate(netlist=>{
 localStorage.setItem('kata-voltbench-v1',JSON.stringify({format:'kata-voltbench',version:1,netlist,analysis:'op',exampleId:null}));
},inp);
await page.reload();await solved();
A.equal(await text('exampleFamily'),'SAVED');
A.match(await text('insight'),/Restored your last circuit/);
A.equal(await id('netlist').inputValue(),inp);
await harvest();
for(const invalid of [
 {format:'wrong',version:1,netlist:inp,analysis:'op'},
 {format:'kata-voltbench',version:1,netlist:' '.repeat(100001),analysis:'op'},
]){
 const broken=await browser.newPage({viewport:{width:1280,height:900}});
 try{
  broken.on('pageerror',e=>errors.push(e.message));
  await broken.route('**/*',r=>r.request().url().startsWith(url+'/')?r.continue():r.abort());
  await broken.addInitScript(saved=>localStorage.setItem('kata-voltbench-v1',JSON.stringify(saved)),invalid);
  await broken.goto(url+'/');
  await broken.waitForFunction(()=>document.querySelector('#runStatus').textContent.includes('Solved'));
  A.match(await broken.locator('#circuitTitle').innerText(),/RC low-pass/i);
  combine(await broken.evaluate(()=>globalThis.__voltCoverage__));
 }finally{await broken.close();}
}
checks.push('invalid netlist, parse/map failure, examples, confirmation, malformed and valid imports, worker-rejected analysis, local save recovery, edit while solving, large map and tiny displayed values');
const got=serverMessage(m=>m.saved);server.send('coverage');await got;
combine(JSON.parse(fs.readFileSync(report,'utf8')));
A.deepEqual(merge.files().sort(),sourceFiles.sort());
const full=merge.getCoverageSummary().toJSON(), files={};
for(const name of sourceFiles){const f=merge.fileCoverageFor(name);files[name]=f.toSummary().toJSON();}
A.ok(files['src/simulation-worker.ts'].lines.covered>0 && files['server.mjs'].branches.covered>0);
A.deepEqual(errors,[]);
if(process.env.VOLTBENCH_COVERAGE_DETAILS)fs.writeFileSync(process.env.VOLTBENCH_COVERAGE_DETAILS,JSON.stringify(merge.toJSON(),null,2)+'\n');
console.log(JSON.stringify({head,browser:browser.version(),scope:'full authored app, engine, examples, dedicated simulation Worker and HTTP server; generated JS/test/packaging excluded',metrics:full,files,workerReplies:{successful:good,rejected:bad},nodeEngineTests:passed,checks,missing:Object.fromEntries(sourceFiles.map(name=>{const v=merge.fileCoverageFor(name);return [name,Object.entries(v.branchMap).flatMap(([id,b])=>v.b[id].flatMap((n,k)=>n?[]:[{line:b.loc.start.line,type:b.type,alternative:k}]))];}))},null,2));
}finally{await browser?.close();if(server.exitCode===null&&server.signalCode===null){const stopped=require('node:events').once(server,'exit');server.kill();await stopped;}}
} finally { if(path.dirname(fs.realpathSync(qa))!==fs.realpathSync(os.tmpdir())||!path.basename(qa).startsWith("voltbench-report-"))throw Error("Unexpected temporary coverage path");fs.rmSync(qa,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});
