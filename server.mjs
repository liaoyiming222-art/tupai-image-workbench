import {latestResults,qualityReport,preparationReport} from './lib/quality.mjs';
import http from 'node:http';
import {inspectImportPaths} from './lib/import-paths.mjs';
import {reportJobs, dashboard} from './lib/reporting.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { contained, discover, readFolder, planTask, imageType } from './lib/core.mjs';
import { providerErrors, submit, poll, outputBytes, UncertainError } from './lib/providers.mjs';
import { secret, secretSync } from './lib/secrets.mjs';
import {defaultProviders,RUNNINGHUB_BASE,CATALOG_VERSION,MODEL_BINDINGS} from './lib/catalog.mjs';
import {DEFAULT_RESOLUTION,RESOLUTIONS,withResolution,setTaskResolutions,normalizeResolution,providerResolutions,taskProvider} from './lib/resolution.mjs';
import {pickFolder,openFolder,thumbnail,clipboardFolders,cancelPicker,interactiveDesktop} from './lib/folder-picker.mjs';
import {search,fetchOriginal} from './lib/image-search.mjs';
import {canvasCli,canvasInputs,canvasModelName,canvasStatus,sendToCanvas} from './lib/rhtv.mjs';
export {defaultProviders} from './lib/catalog.mjs';
const ROOT=path.dirname(fileURLToPath(import.meta.url));
const API_REVISION=20;
const now=()=>new Date().toISOString();
export function createApp({dataDir=path.join(ROOT,'.local'),pollInterval=5000,keyResolver,folderPicker=pickFolder,clipboardReader=clipboardFolders,folderOpener=openFolder,baseUrl,rhtv=process.platform==='win32'?canvasCli:null}={}) {
  fs.mkdirSync(dataDir,{recursive:true});
  const stateFile=path.join(dataDir,'state.json');
  let state={version:4,catalogVersion:CATALOG_VERSION,baseUrl:RUNNINGHUB_BASE,keyCipher:'',credentialNotice:'',concurrency:1,paused:true,providers:defaultProviders(),bindings:{...MODEL_BINDINGS},tasks:{},jobs:[]};
  if(fs.existsSync(stateFile))state={...state,...JSON.parse(fs.readFileSync(stateFile,'utf8'))};
  if(state.version<4){
    for(const job of state.jobs)if(!job.credentialCipher)job.credentialCipher=job.provider?.keyCipher||state.providers.find(p=>p.id===job.provider?.id)?.keyCipher||state.keyCipher||'';
    if(!state.keyCipher){
      const ciphers=state.providers.map(p=>p.keyCipher).filter(Boolean);
      try{
        const distinct=new Set(ciphers.map(value=>secretSync(value,true,dataDir)));
        if(distinct.size===1)state.keyCipher=ciphers[0];
        else if(distinct.size>1)state.credentialNotice='旧配置包含不同的 API Key，请重新保存一份共享 Key。历史任务仍使用原凭据查询。';
      }catch{state.credentialNotice='旧 API Key 无法读取，请重新保存一份共享 Key。';}
    }
  }
  // The documented catalog is authoritative; credentials belong to the account.
  state.providers=defaultProviders();state.bindings={...MODEL_BINDINGS};state.baseUrl=baseUrl||RUNNINGHUB_BASE;
  state.catalogVersion=CATALOG_VERSION;state.version=4;
  delete state.llmEnabled;
  delete state.llmInstruction;
  delete state.llmBaseUrl;
  if(!RESOLUTIONS.includes(state.defaultResolution))state.defaultResolution=DEFAULT_RESOLUTION;
  state.batches??=[];
  if(!state.batches.length&&Object.keys(state.tasks).length){state.batches.push({id:'legacy',name:'历史导入',createdAt:null,paths:[],taskIds:Object.keys(state.tasks)});state.currentBatchId='legacy';}
  for(const task of Object.values(state.tasks)){
    task.createdAt??=task.importedAt;
    delete task.llmChoice;
  }
  const legacyBatch=state.batches.find(b=>b.id==='legacy');if(legacyBatch)for(const job of state.jobs)if(!job.batchId)job.batchId='legacy';
  state.paused=true;
  const LIVE=['queued','optimizing','uploading','submitting','polling','saving'];
  for(const job of state.jobs){
    const unsubmitted=!job.remoteId&&!job.output&&!job.submittedAt&&!job.submissionCount;
    if(['optimizing','uploading','submitting','polling','saving','running'].includes(job.status)){
      job.status=job.remoteId||job.output||(job.status==='optimizing'&&unsubmitted)?'queued':'uncertain';
      job.error=job.status==='uncertain'?'程序曾中断，请核对 RunningHub 记录后决定是否重新生成。':'';
    }
    if(job.status==='queued'&&unsubmitted&&job.llmOriginalPrompt){
      job.plan.prompt=job.llmOriginalPrompt;
    }
  }
  const token=crypto.randomBytes(24).toString('hex'),active=new Set(),priority=new Set();let closed=false;
  function save(){const temp=stateFile+'.tmp';fs.writeFileSync(temp,JSON.stringify(state,null,2),{mode:0o600});fs.renameSync(temp,stateFile);}
  const canvasTransfers = new Map();
  const canvasBindings=state.canvasBindings??={};
  const canvasDrafts=state.canvasDrafts??={};
  const canvasFolder=folder=>process.platform==='win32'?path.resolve(folder).toLowerCase():path.resolve(folder);
  const canvasKey=folder=>crypto.createHash('sha256').update(canvasFolder(folder)).digest('hex');
  const historicalInputs=job=>!!job.plan?.mapping?.length&&job.plan.mapping.every(row=>job.inputHashes?.some(item=>item.local===row.local&&item.hash));
  const legacyCanvas=job=>job.canvasTransfer&&!job.canvasTransfer.shared;
  function canvasCandidates(job) {
    const key=canvasKey(job.folder);
    const saved=latestResults(state.jobs.filter(row=>canvasKey(row.folder)===key));
    const selected=new Map();
    for(const task of Object.values(state.tasks)){
      if(canvasKey(task.folder)!==key)continue;
      const result=saved.get(task.id);
      if(result){selected.set(task.id,result);continue;}
      let plan;
      try{plan=planTask(task,providerFor(task));}catch{}
      const id='draft-'+crypto.createHash('sha256').update(JSON.stringify([task.id,task.fingerprint,plan])).digest('hex');
      selected.set(task.id,canvasDrafts[id]??{id,taskId:task.id,taskNumber:task.data.任务编号,folder:task.folder,plan,versionLabel:'当前任务'});
    }
    for(const [taskId,result] of saved)if(!selected.has(taskId))selected.set(taskId,result);
    if(!selected.has(job.taskId))selected.set(job.taskId,job);
    return [...selected.values()].sort((a,b)=>String(a.taskNumber).localeCompare(String(b.taskNumber),'zh-CN',{numeric:true}));
  }
  function batchPreview(job){
    const rows=canvasCandidates(job).map(row=>{
      const count=row.plan?.mapping?.length??0;
      const status=legacyCanvas(row)?'legacy':row.canvasTransfer?.done?'ready':count&&row.plan?.prompt?'eligible':'invalid';
      return {id:row.id,number:row.taskNumber,count,status,unverified:!row.canvasTransfer&&!historicalInputs(row)&&!row.versionLabel};
    });
    const eligible=rows.filter(row=>row.status==='eligible');
    const binding=canvasBindings[canvasKey(job.folder)];
    return {rows,count:eligible.length,materials:eligible.reduce((n,row)=>n+row.count,0),unverified:eligible.some(row=>row.unverified),
      selection:crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
      url:canvasStatus(null,false,binding).url,run:binding?.batch?.status==='running'&&!canvasTransfers.has(canvasKey(job.folder))
        ?{...binding.batch,status:'paused',error:'图派曾中断，可继续尚未完成的任务。'}:binding?.batch};
  }
  function canvasJob(id) {
    if (!rhtv) throw Error('rhTV 交接需要 Windows 本地版。');
    const job = state.jobs.find(row=>row.id===id && row.status==='completed');
    if (!job) throw Error('找不到该版本的生成记录。');
    return job;
  }
  // Surface CLI/账号问题 when the panel opens instead of after submitting.
  let canvasAccountCache = {at:0, value:null};
  async function canvasAccount(force=false){
    if(!rhtv) return {status:'unavailable',message:'rhTV 交接需要 Windows 本地版。'};
    if(!force && canvasAccountCache.value && Date.now()-canvasAccountCache.at<15_000) return canvasAccountCache.value;
    let value;
    try{
      const record = await rhtv(['account','--json'],{timeout:15_000});
      const data = record?.data ?? record;
      value = data?.site==='cn' && data.actor?.userId
        ? {status:'ok',userId:String(data.actor.userId),name:data.actor.nickname||data.actor.name||''}
        : {status:'auth',message:'请先在 rhTV CLI 登录并完成浏览器授权。'};
    }catch(error){
      const auth = error.code==='AUTH_REQUIRED' || error.code==='ACCOUNT_AUTHORIZATION_REQUIRED';
      value = {status:auth?'auth':'error',message:error.message};
    }
    canvasAccountCache = {at:Date.now(),value};
    return value;
  }
  function modelChoice(value='auto'){if(value!=='auto'&&!state.providers.some(p=>p.id===value))throw new Error('请选择有效的生图模型');return value;}
  const providerFor=(task,choice='auto',job=latest(task.id))=>withResolution(taskProvider(task,state.providers,state.bindings,choice,job),task,state.defaultResolution);
  const latest=id=>state.jobs.findLast(j=>j.taskId===id&&j.status!=='cancelled');
  const liveJob=id=>state.jobs.findLast(j=>j.taskId===id&&LIVE.includes(j.status));
  const waiting=job=>job?.status==='queued'&&!active.has(job.id);
  const getKey=async job=>keyResolver?keyResolver(job.provider):secret(job.credentialCipher||job.provider?.keyCipher,true,dataDir);
  const publicProvider=({keyCipher,apiKey,clearKey,...provider})=>provider;
  const publicPlan=plan=>({...plan,mapping:plan.mapping.map(({file,...row})=>row)});
  // 结果文件可用性检查原先每个任务都做 3 次 realpathSync + statSync，3245 个任务时单次快照要 9 秒
  // （D: 盘每次 realpath 约 1ms，且同一文件夹被重复解析）。改为文件夹根目录缓存 + 结果路径短缓存，
  // 并在写入/替换结果时主动失效，避免状态轮询把服务端卡住、图片请求排队。
  const imageAvailability=new Map(),folderRoots=new Map();
  function forgetResult(file){if(file)imageAvailability.delete(file);}
  function resultAvailable(job){
    const target=job?.resultPath||'';
    if(!target)return false;
    let ok=false;
    const hit=imageAvailability.get(target);
    if(hit){
      // 命中缓存只需一次 statSync（约 0.06ms）：文件被删除能立即反映，避免展示已不存在的结果
      try{ok=fs.statSync(hit.file).isFile();}catch{ok=false;imageAvailability.delete(target);}
    }else{
      try{
        let roots=folderRoots.get(job.folder);
        if(!roots){
          try{const root=fs.realpathSync(job.folder);roots={root,out:fs.realpathSync(path.join(root,'AI'))};}
          catch{roots={root:null,out:null};}
          folderRoots.set(job.folder,roots);
        }
        const file=fs.realpathSync(target);
        ok=!!roots.root&&contained(roots.root,roots.out)&&contained(roots.out,file)&&fs.statSync(file).isFile();
        if(ok)imageAvailability.set(target,{file});
      }catch{ok=false;}
    }
    return ok;
  }
  function draftPrompt(task,body){
    const draft={...task};
    for(const [field,key] of [['prompt','override'],['modelPrompt','sentPromptOverride']])if(Object.hasOwn(body,field)){
      const value=body[field];
      if(value!==null&&typeof value!=='string')throw Error(field==='prompt'?'执行要求必须为文字':'发送提示词必须为文字');
      if(value&&(!value.trim()||value.length>20000))throw Error('提示词须为 1–20000 个字符');
      draft[key]=value||undefined;
    }
    const provider=providerFor(draft,modelChoice(body.modelChoice)),plan=planTask(draft,provider),errors=providerErrors(provider,plan);
    if(errors.length)throw Error(errors.join('；'));
    return {draft,plan};
  }
  const preparation=state.preparation??={};
  preparation.events??={};
  const reviews=state.resultReviews??={};
  const currentResult=id=>latestResults(state.jobs.filter(j=>j.taskId===id)).get(id);
  function recordPreparation(kind,file,at=now()){
    const key=kind+':'+(process.platform==='win32'?file.toLowerCase():file);
    if(preparation.events[key])return false;
    preparation.events[key]={kind,at};return true;
  }
  function recordPreparedFolder(folder,at){
    try{
      const real=fs.realpathSync(folder);
      if(contained(path.join(ROOT,'示例需求'),real))return;
      const document=fs.realpathSync(path.join(real,'作图需求.json'));
      if(!contained(real,document)||!fs.statSync(document).isFile())return;
      recordPreparation('folder',real,at);
      const originals=fs.realpathSync(path.join(real,'原图'));
      if(!contained(real,originals))return;
      for(const entry of fs.readdirSync(originals,{withFileTypes:true})){
        if(!entry.isFile()||!/\.(jpe?g|png|webp)$/i.test(entry.name))continue;
        const file=path.join(originals,entry.name);
        try{
          const handle=fs.openSync(file,'r'),header=Buffer.alloc(32);
          try{imageType(header.subarray(0,fs.readSync(handle,header,0,header.length,0)));}
          finally{fs.closeSync(handle);}
          recordPreparation('image',file,at);
        }catch{/* An unavailable or invalid image cannot be counted. */}
      }
    }catch{/* Historical demand folders may no longer be accessible. */}
  }
  if(!preparation.importBackfilled){
    const firstImports=new Map();
    for(const task of Object.values(state.tasks)){
      const at=task.createdAt||task.importedAt;
      if(task.folder&&at&&Number.isFinite(Date.parse(at))&&(!firstImports.has(task.folder)||at<firstImports.get(task.folder))){
        firstImports.set(task.folder,at);
      }
    }
    for(const [folder,at] of firstImports)recordPreparedFolder(folder,at);
    preparation.importBackfilled=true;
  }
  save();
  function viewTask(task,choice='auto'){
    const running=liveJob(task.id),job=running||latest(task.id);
    let plan=null;const errors=[...task.errors],provider=providerFor(task,choice,job||null);
    try{plan=planTask(task,provider);}catch(e){errors.push(e.message);}
    const configErrors=providerErrors(provider,plan);
    if(!state.keyCipher&&!keyResolver)configErrors.push('请先保存共享 RunningHub API Key');
    let status=errors.length?'invalid':configErrors.length?'unconfigured':'ready';
    if(running||(job&&job.fingerprint===task.fingerprint&&job.override===(task.override||'')&&(job.sentPromptOverride||'')===(task.sentPromptOverride||''))){
      status=job.status;
      if(status==='completed'&&!fs.existsSync(job.resultPath||''))status='missing';
    }
    const latestResult=currentResult(task.id);const result=latestResult&&resultAvailable(latestResult)?latestResult:null;
    return{...task,assets:undefined,ratioChoice:task.ratioChoice||'auto',resultJob:result?stateJob(result):null,plan:plan?{mapping:plan.mapping.map(({file,...row})=>row),prompt:plan.prompt,ratio:plan.ratio}:null,resolution:provider?.params.resolution,providerName:provider?.name,providerId:provider?.id,configErrors,errors:[...new Set(errors)],status,latestJob:job?stateJob(job):null,canPrioritize:waiting(running)&&!priority.has(running.id),canCancelQueued:waiting(running)&&!running.remoteId&&!running.output,priority:!!running&&priority.has(running.id)};
  }
  function publicJob(job){const current=job.resultPath&&currentResult(job.taskId)?.id===job.id;const review=reviews[job.taskId];return{resultCurrent:!!current,resultReview:current&&review?.jobId===job.id?review.status:null,resultMissing:!!job.resultPath&&!resultAvailable(job),id:job.id,taskId:job.taskId,taskNumber:job.taskNumber,folder:job.folder,folderName:path.basename(job.folder),category:job.category,originalFolder:job.originalFolder||job.folder,status:job.status,error:job.error||'',createdAt:job.createdAt,updatedAt:job.updatedAt,resolution:job.provider.params?.resolution||'1k',providerId:job.provider.id,providerName:job.provider.name,remoteId:job.remoteId||'',resultPath:job.resultPath||'',plan:{...job.plan,mapping:job.plan.mapping.map(({file,...row})=>row)},resultCount:job.resultCount||0,inputHashes:job.inputHashes||[],canResume:!!(job.remoteId||job.output)&&!job.remoteTerminal,mappingCount:(job.plan?.mapping||[]).length};}
  // 状态快照里的任务只带列表/详情必要字段：去掉每份 job 里的完整 plan 与 inputHashes
  // （3245 个任务时这两项占 4 MB+）；执行中的任务仍需 plan 以显示映射与已发送提示词。
  function stateJob(job){const base=publicJob(job);const {plan,inputHashes,originalFolder,...rest}=base;return LIVE.includes(job.status)?{...rest,plan}:rest;}
  function snapshot(choice='auto'){modelChoice(choice);return{appName:'local-image-workbench',apiRevision:API_REVISION,rhtvAvailable:!!rhtv,defaultResolution:state.defaultResolution,token,examplePath:path.join(ROOT,'示例需求'),lastFolderChoice:state.lastFolderChoice||'',baseUrl:state.baseUrl,hasKey:!!state.keyCipher||!!keyResolver,credentialNotice:state.credentialNotice||'',concurrency:state.concurrency,paused:state.paused,active:active.size,providers:state.providers.map(publicProvider),bindings:state.bindings,queueCount:state.jobs.filter(j=>j.status==='queued').length,otherBatchActive:state.jobs.filter(j=>LIVE.includes(j.status)&&!state.batches.find(b=>b.id===state.currentBatchId)?.taskIds.includes(j.taskId)).length,batches:state.batches,currentBatchId:state.currentBatchId||'',tasks:Object.values(state.tasks).sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||'')).map(task=>viewTask(task,choice)),jobs:state.jobs.slice(-300).reverse().map(publicJob)};}
  function update(job,patch){Object.assign(job,patch,{updatedAt:now()});save();}
  function refreshTask(task){
    const fresh=readFolder(task.folder).find(row=>row.id===task.id);
    if(!fresh||fresh.fingerprint!==task.fingerprint)throw new Error('原需求文档已改变，请重新导入后运行');
    if(fresh.errors.length)throw new Error(fresh.errors.join('；'));
    return{...fresh,override:task.override,sentPromptOverride:task.sentPromptOverride};
  }
  function checkOutputFolder(folder){
    const real=fs.realpathSync(folder),out=path.join(real,'AI');
    fs.mkdirSync(out,{recursive:true});
    if(!contained(real,fs.realpathSync(out)))throw new Error('AI 目录不能指向需求文件夹外部');
    fs.accessSync(out,fs.constants.W_OK);return out;
  }
  async function execute(job){
    try{
      const key=await getKey(job);if(!key)throw new Error('请保存共享 RunningHub API Key 后重新执行');
      if(!job.remoteId&&!job.output){
        const task=state.tasks[job.taskId];if(!task)throw new Error('原任务已移除');
        refreshTask(task);checkOutputFolder(job.folder);
        update(job,{status:'uploading',error:''});
        const result=await submit(job.baseUrl,job.provider,job.plan,key,job.folder,hashes=>{
          if(closed||(state.paused&&!priority.has(job.id)))return false;
          update(job,{status:'submitting',inputHashes:hashes,submittedAt:now(),submissionCount:(job.submissionCount||0)+1});
        });
        if(!result){update(job,{status:'queued'});return;}
        update(job,{remoteId:result.remoteId,status:'polling',pollStarted:Date.now()});
      }
      let failures=0;
      while(!job.output&&!closed){
        update(job,{status:'polling'});
        let result;
        try{result=await poll(job.baseUrl,job.provider,job.remoteId,key);failures=0;}
        catch(e){if(/任务失败|指定输出|错误码/.test(e.message)||++failures>=3)throw e;await new Promise(r=>setTimeout(r,pollInterval));continue;}
        if(result.done){update(job,{output:result.output,resultCount:result.resultCount,generatedAt:now(),status:'saving'});break;}
        if(Date.now()-(job.pollStarted||Date.now())>24*60*60*1000)throw new Error('查询超过 24 小时，可稍后继续查询原任务');
        await new Promise(r=>setTimeout(r,pollInterval));
      }
      if(closed)return;
      update(job,{status:'saving'});
      const image=await outputBytes(job.output),out=checkOutputFolder(job.folder);
      const temp=path.join(out,`.${job.id}.tmp`);
      if(fs.existsSync(temp)){
        if(fs.lstatSync(temp).isSymbolicLink()||!fs.lstatSync(temp).isFile())throw new Error('临时输出位置异常');
        fs.unlinkSync(temp);
      }
      let target;
      try{
        fs.writeFileSync(temp,image.bytes,{flag:'wx'});
        target=null;
        if(job.replaceResultPath){
          try{
            const file=fs.realpathSync(job.replaceResultPath);
            if(contained(out,file)){
              if(path.extname(file).slice(1).toLowerCase()===String(image.ext).toLowerCase()){fs.renameSync(temp,file);target=file;}
              else fs.unlinkSync(file);
            }
          }catch{/* 旧结果已不可用，退回版本号命名 */}
        }
        if(!target){
          for(let version=1;version<100000;version++){
            const candidate=path.join(out,`${job.taskNumber}_${String(version).padStart(2,'0')}.${image.ext}`);
            try{fs.linkSync(temp,candidate);target=candidate;break;}catch(e){if(e.code!=='EEXIST')throw e;}
          }
          if(!target)throw new Error('结果版本过多');
        }
      }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
      if(currentResult(job.taskId)?.id!==job.id)delete reviews[job.taskId];
      forgetResult(job.replaceResultPath||'');forgetResult(target);
      update(job,{status:'completed',resultPath:target,savedAt:now(),savedCount:1,error:''});
    }catch(e){update(job,{status:e instanceof UncertainError?'uncertain':'failed',error:e.message,remoteTerminal:/RunningHub 任务失败/.test(e.message)});}
  }
  function tick(){
    if(closed||active.size>=state.concurrency||(state.paused&&!priority.size))return;
    const queued=state.jobs.filter(job=>job.status==='queued'&&(!state.paused||priority.has(job.id)));
    queued.sort((a,b)=>Number(priority.has(b.id))-Number(priority.has(a.id)));
    for(const job of queued){
      if(active.size>=state.concurrency)break;
      if(job.status!=='queued'||active.has(job.id)||[...active].some(id=>state.jobs.find(j=>j.id===id)?.taskId===job.taskId))continue;
      active.add(job.id);execute(job).finally(()=>{priority.delete(job.id);active.delete(job.id);tick();});
    }
  }
  const timer=setInterval(tick,500);timer.unref();
  const send=(res,status,data)=>{
    const body=Buffer.from(JSON.stringify(data));
    const acceptsGzip=/\bgzip\b/.test(String(res.req?.headers?.['accept-encoding']||''));
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
    // 状态快照可达数十 MB：大响应压缩后再发，避免本地回环也传十几秒
    if(acceptsGzip&&body.length>65536){
      zlib.gzip(body,(error,gz)=>{
        if(error||res.writableEnded){res.writeHead(status,{...headers,'Content-Length':body.length});res.end(body);return;}
        res.writeHead(status,{...headers,'Content-Encoding':'gzip','Content-Length':gz.length,'Vary':'Accept-Encoding'});
        res.end(gz);
      });
      return;
    }
    res.writeHead(status,{...headers,'Content-Length':body.length});
    res.end(body);
  };
  const sendImage=(req,res,file)=>{
    let stat;try{stat=fs.statSync(file);}catch{send(res,404,{error:'图片不存在'});return;}
    const etag='W/"'+stat.size.toString(16)+'-'+Math.round(stat.mtimeMs).toString(16)+'"';
    const headers={'ETag':etag,'Cache-Control':'private, no-cache'};
    if(req.headers['if-none-match']===etag){res.writeHead(304,headers);res.end();return;}
    let mime='application/octet-stream';
    try{const fd=fs.openSync(file,'r'),head=Buffer.alloc(32);fs.readSync(fd,head,0,32,0);fs.closeSync(fd);mime=imageType(head).mime;}catch{mime='application/octet-stream';}
    res.writeHead(200,{...headers,'Content-Type':mime,'Content-Length':stat.size});
    const stream=fs.createReadStream(file);
    stream.on('error',()=>res.destroy());
    stream.pipe(res);
  };
  async function readBody(req){let text='';for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>2*1024*1024)throw new Error('请求过大');}return text?JSON.parse(text):{};}
  const server=http.createServer(async(req,res)=>{
    try{
      const address=server.address(),authority=`127.0.0.1:${address.port}`;
      if(![authority,`localhost:${address.port}`].includes(req.headers.host)){send(res,403,{error:'仅允许本机访问'});return;}
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
      const url=new URL(req.url,`http://${authority}`),route=url.pathname;
      if(req.method==='GET'&&route==='/api/launcher'){
        const desktop=await interactiveDesktop();
        send(res,200,{appName:'local-image-workbench',apiRevision:API_REVISION,root:ROOT,pid:process.pid,desktop,active:active.size,queueCount:state.jobs.filter(j=>j.status==='queued').length,token});return;
      }
      if(req.method==='GET'&&route==='/api/state'){send(res,200,snapshot(url.searchParams.get('modelChoice')||'auto'));return;}
      if(req.method==='GET'&&route==='/api/history'){const result=reportJobs(state.jobs,state.batches,url.searchParams);send(res,200,{...result,jobs:result.jobs.map(publicJob)});return;}
      if(req.method==='GET'&&route==='/api/dashboard'){const params=url.searchParams;send(res,200,{...dashboard(state.jobs,params,state.minutesPerImage??10),preparation:preparationReport(preparation,params),quality:qualityReport(Object.values(state.tasks),state.jobs,{...preparation,reviews},params,resultAvailable)});return;}
      if(req.method==='GET'&&route==='/api/job'){const job=state.jobs.find(j=>j.id===url.searchParams.get('id'));if(!job)throw new Error('记录不存在');send(res,200,publicJob(job));return;}
      if(req.method==='GET'&&route==='/api/rhtv'){
        const job=canvasJob(url.searchParams.get('job'));
        const key=canvasKey(job.folder), binding=canvasBindings[key];
        const progress=canvasStatus(job.canvasTransfer,canvasTransfers.get(key)?.ids.has(job.id),legacyCanvas(job)?null:binding);
        const resultIsCurrent=!!job.resultPath && currentResult(job.taskId)?.id===job.id && resultAvailable(job);
        send(res,200,{...progress,model:canvasModelName,taskNumber:job.taskNumber,
          version:job.resultPath?path.basename(job.resultPath):'',prompt:job.plan?.prompt||'',comparisonAvailable:resultIsCurrent,
          account:await canvasAccount(url.searchParams.get('check')==='1'),
          materials:(job.plan?.mapping??[]).map((row,i)=>({name:path.basename(row.file||row.global||'素材'),role:i?'参考图':'主图'})),
          historical:historicalInputs(job),busy:canvasTransfers.has(key),batch:batchPreview(job)});
        return;
      }
      if(req.method==='GET'&&route==='/viewer'){
        const job=state.jobs.find(j=>j.id===url.searchParams.get('job')),task=state.tasks[url.searchParams.get('task')],image=url.searchParams.get('image');
        if(!job?.resultPath&&!task?.assets?.[image])throw new Error('图片不存在');
        const src=job?.resultPath?`/api/result?job=${encodeURIComponent(job.id)}`:`/api/image?task=${encodeURIComponent(task.id)}&amp;image=${encodeURIComponent(image)}`;
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>图派 · 图片预览</title><link rel="stylesheet" href="/viewer.css"><body><img alt="图片预览" src="${src}"></body></html>`);return;
      }
      if(req.method==='GET'&&route==='/api/job-image'){
        const job=state.jobs.find(j=>j.id===url.searchParams.get('job'));
        const file=job?.plan?.mapping?.find(row=>row.role==='主图')?.file||job?.plan?.mapping?.[0]?.file;
        if(!file||!contained(fs.realpathSync(job.folder),fs.realpathSync(file)))throw new Error('任务主图不可访问');
        sendImage(req,res,file);return;
      }
      if(req.method==='GET'&&(route==='/api/image'||route==='/api/thumbnail')){
        const task=state.tasks[url.searchParams.get('task')],asset=url.searchParams.get('image'),file=task?.assets[asset];
        if(!file||!contained(fs.realpathSync(task.folder),fs.realpathSync(file)))throw new Error('图片不可访问');
        if(route==='/api/thumbnail'){
          try{const small=await thumbnail(file,dataDir);res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private,max-age=3600'});res.end(fs.readFileSync(small));}
          catch{res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'private,max-age=60'});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="#edf3e8"/><text x="36" y="42" text-anchor="middle" font-size="12" fill="#657762">图片</text></svg>');}return;
        }
        sendImage(req,res,file);return;
      }
      if(req.method==='GET'&&route==='/api/result'){
        const job=state.jobs.find(j=>j.id===url.searchParams.get('job'));
        if(!job?.resultPath||!contained(fs.realpathSync(path.join(job.folder,'AI')),fs.realpathSync(job.resultPath)))throw new Error('结果不可访问');
        sendImage(req,res,job.resultPath);return;
      }
      if(req.method==='GET'&&route==='/api/result-thumbnail'){
        const job=state.jobs.find(j=>j.id===url.searchParams.get('job'));
        if(!job||!resultAvailable(job))throw new Error('结果不可访问');
        try{const small=await thumbnail(fs.realpathSync(job.resultPath),dataDir);res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private,max-age=3600'});res.end(fs.readFileSync(small));}
        catch{res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'private,max-age=60'});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><rect width="72" height="72" fill="#edf3e8"/><text x="36" y="42" text-anchor="middle" font-size="12" fill="#657762">结果</text></svg>');}return;
      }
      if(req.method==='GET'&&!route.startsWith('/api/')){
        const allowed={'/':'index.html','/app.js':'app.js','/transport.mjs':'transport.mjs','/style.css':'style.css','/finishing.css':'finishing.css','/viewer.css':'viewer.css','/icon.svg':'icon.svg'},file=allowed[route];
        if(!file){send(res,404,{error:'页面不存在'});return;}
        res.writeHead(200,{'Content-Type':file.endsWith('.svg')?'image/svg+xml':/\.m?js$/.test(file)?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(fs.readFileSync(path.join(ROOT,'public',file)));return;
      }
      if(req.method!=='POST'){send(res,405,{error:'不支持的方法'});return;}
      if(req.headers['x-local-token']!==token || (req.headers.origin&&!['http://'+authority,`http://localhost:${address.port}`].includes(req.headers.origin))){send(res,403,{error:'请从本机工具页面操作'});return;}
      const body=await readBody(req);
      if(route==='/api/import'){
        const report={folders:0,added:0,updated:0,warnings:[]},batchIds=new Set(),scannedFolders=new Set();
        const paths=Array.isArray(body.paths)?body.paths:[];if(!paths.length)throw new Error('请输入文件夹的完整路径');
        for(const input of paths){
          try{
            const discovered=discover(input,body.recursive!==false);report.warnings.push(...discovered.warnings);
            if(!discovered.folders.length)report.warnings.push(`${input}：未找到作图需求.json`);
            for(const folder of discovered.folders){
              try{
                const folderKey=process.platform==='win32'?folder.toLowerCase():folder;if(scannedFolders.has(folderKey))continue;scannedFolders.add(folderKey);
                const tasks=readFolder(folder);report.folders++;
                recordPreparedFolder(folder,now());
                for(const task of tasks){
                  const old=state.tasks[task.id];batchIds.add(task.id);task.createdAt=old?.createdAt||old?.importedAt||task.importedAt;task.resolution=old?.resolution;task.modelChoice=old?.modelChoice;task.ratioChoice=old?.ratioChoice;
                  if(old&&state.jobs.some(j=>j.taskId===task.id&&LIVE.includes(j.status))){report.warnings.push(`${task.data.任务编号} 正在执行，未更新`);continue;}
                  if(old){task.override=old.fingerprint===task.fingerprint?old.override:undefined;task.sentPromptOverride=old.fingerprint===task.fingerprint?old.sentPromptOverride:undefined;report.updated++;}else report.added++;
                  state.tasks[task.id]=task;
                }
                // Earlier batches keep their task records; absent tasks are excluded from this new batch.
              }catch(e){report.warnings.push(`${folder}：${e.message}`);}
            }
          }catch(e){report.warnings.push(`${input}：${e.message}`);}
        }
        if(batchIds.size){const batch={id:crypto.randomUUID(),name:'导入 '+new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),createdAt:now(),paths,taskIds:[...batchIds]};state.batches.push(batch);state.currentBatchId=batch.id;}
        save();send(res,200,report);return;
      }
      if(route==='/api/settings'){
        const concurrency=Number(body.concurrency);
        if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw new Error('并发数必须是 1 至 8 的整数');
        state.concurrency=concurrency;save();tick();send(res,200,{ok:true});return;
      }
      if(route==='/api/resolution'){
        const result=setTaskResolutions(Object.values(state.tasks),state.jobs,body,state.providers,state.bindings);
        if(body.all)state.defaultResolution=body.resolution;
        save();send(res,200,result);return;
      }
      if(route==='/api/task-model'){
        const task=state.tasks[body.id];if(!task)throw new Error('任务不存在');
        if(!state.providers.some(p=>p.id===body.model))throw new Error('请选择有效的生图模型');
        if(state.jobs.some(j=>j.taskId===body.id&&LIVE.includes(j.status)))throw new Error('任务执行中，不能更改模型');
        task.modelChoice=body.model;
        const nextProvider=state.providers.find(p=>p.id===body.model);
        if(task.resolution)task.resolution=normalizeResolution(nextProvider,task.resolution,state.defaultResolution||DEFAULT_RESOLUTION);
        save();send(res,200,{ok:true});return;
      }
      if(route==='/api/task-ratio'){
        const task=state.tasks[body.id];if(!task)throw new Error('任务不存在');
        if(body.ratio!=='auto'&&body.ratio!=='adaptive'&&!/^\d{1,2}:\d{1,2}$/.test(body.ratio||''))throw new Error('请选择有效的输出比例');
        if(state.jobs.some(j=>j.taskId===body.id&&LIVE.includes(j.status)))throw new Error('任务执行中，不能更改输出比例');
        task.ratioChoice=body.ratio;save();send(res,200,{ok:true});return;
      }
      if(route==='/api/account'){
        if(body.apiKey!==undefined&&typeof body.apiKey!=='string')throw new Error('API Key 必须为文字');
        const apiKey=body.apiKey?.trim();
        if(apiKey&&(/[\r\n]/.test(apiKey)||apiKey.length>2048))throw new Error('请填写有效的单行 API Key');
        if(body.clearKey)state.keyCipher='';else if(apiKey)state.keyCipher=await secret(apiKey,false,dataDir);
        if(body.clearKey||apiKey)state.credentialNotice='';
        save();send(res,200,{ok:true});return;
      }
      if(route==='/api/start'){
        const choice=modelChoice(body.modelChoice);
        const ids=Array.isArray(body.ids)?[...new Set(body.ids)]:[];let added=0;const skipped=[];
        const single=body.single===true,hadPending=state.jobs.some(j=>LIVE.includes(j.status));
        if(single&&ids.length!==1)throw new Error('请指定一个单独执行的任务');
        for(const id of ids){
          const task=state.tasks[id];if(!task)continue;
          try{
            if(state.jobs.some(j=>j.taskId===id&&LIVE.includes(j.status)))throw new Error('任务已在队列中');
            const view=viewTask(task,choice);if(view.errors.length||view.configErrors.length)throw new Error([...view.errors,...view.configErrors].join('；'));
            const previous=latest(id);
            if(previous?.status==='failed'&&(previous.remoteId||previous.output)&&!previous.remoteTerminal&&!body.force)throw new Error('原任务可以恢复，请先继续查询 / 下载，或明确选择重新生成');
            if(previous&&previous.fingerprint===task.fingerprint&&previous.override===(task.override||'')&&(previous.sentPromptOverride||'')===(task.sentPromptOverride||'')&&['completed','uncertain'].includes(previous.status)&&!body.force)throw new Error('已完成或提交结果不确定，请在详情中明确选择重新生成');
            refreshTask(task);checkOutputFolder(task.folder);
            const provider=providerFor(task,choice),plan=planTask(task,provider);
            const replaceJob=state.jobs.findLast(j=>j.taskId===id&&j.status==='completed'&&resultAvailable(j));
            const jobId=crypto.randomUUID();
            state.jobs.push({id:jobId,taskId:id,taskNumber:task.data.任务编号,category:task.data.处理分类,batchId:state.currentBatchId,folder:task.folder,replaceResultPath:replaceJob?.resultPath||'',fingerprint:task.fingerprint,override:task.override||'',sentPromptOverride:task.sentPromptOverride||'',provider:structuredClone(provider),credentialCipher:state.keyCipher,baseUrl:state.baseUrl,plan,submissionCount:0,status:'queued',createdAt:now(),updatedAt:now()});
            if(single)priority.add(jobId);
            added++;
          }catch(e){skipped.push(`${task.data.任务编号}：${e.message}`);}
        }
        if(added&&!single&&!hadPending)state.paused=false;
        if(added){save();tick();}
        send(res,200,{added,skipped});return;
      }
      if(route==='/api/pause'){
        state.paused=body.paused!==false;
        if(state.paused)priority.clear();
        save();tick();send(res,200,{ok:true});return;
      }
      if(route==='/api/queued-task'){
        const job=state.jobs.find(j=>j.id===body.id);
        if(!waiting(job))throw new Error('任务已开始或退出队列，请刷新详情');
        if(body.action==='prioritize'){
          priority.add(job.id);tick();
        }else if(body.action==='cancel'){
          if(job.remoteId||job.output)throw new Error('此任务已有远程记录，请继续查询或下载');
          priority.delete(job.id);update(job,{status:'cancelled',error:''});
        }else throw new Error('无效的排队任务操作');
        send(res,200,{ok:true});return;
      }
      if(route==='/api/resume-job'){
        const job=state.jobs.find(j=>j.id===body.id);
        if(!job||job.remoteTerminal||!['failed','uncertain'].includes(job.status)||(!job.remoteId&&!job.output))throw new Error('此记录没有可恢复的远程任务');
        if(liveJob(job.taskId))throw new Error('同一任务已有排队或运行记录，请等待该记录结束');
        priority.add(job.id);update(job,{status:'queued',error:''});tick();send(res,200,{ok:true});return;
      }
      if(route==='/api/preview-prompt'){
        const task=state.tasks[body.id];if(!task)throw new Error('任务不存在');
        const {plan}=draftPrompt(task,body);send(res,200,{plan:publicPlan(plan)});return;
      }
      if(route==='/api/override'){
        const task=state.tasks[body.id];if(!task)throw new Error('任务不存在');
        if(state.jobs.some(j=>j.taskId===body.id&&LIVE.includes(j.status)))throw new Error('请等待本任务结束再编辑');
        const {draft,plan}=draftPrompt(task,body);task.override=draft.override;task.sentPromptOverride=draft.sentPromptOverride;
        save();send(res,200,{ok:true,plan:publicPlan(plan)});return;
      }
      if(route==='/api/rhtv'){
        if(closed)throw Error('图派正在关闭，请重启后继续。');
        const job=canvasJob(body.jobId);
        const key=canvasKey(job.folder);
        const batch=body.scope==='folder';
        const shared=canvasBindings[key]??={};
        const binding=!batch&&legacyCanvas(job)?job.canvasTransfer:shared;
        const running=canvasTransfers.get(key);
        if(running){
          if(running.ids.has(job.id)||batch){send(res,202,canvasStatus(job.canvasTransfer,running.ids.has(job.id),binding));return;}
          throw Error('该需求正在转入其他任务，完成后即可继续。');
        }
        if(!batch&&job.canvasTransfer?.done){send(res,200,canvasStatus(job.canvasTransfer,false,binding));return;}
        const preview=batch?batchPreview(job):null;
        if(batch&&body.selection!==preview.selection)throw Error('需求任务已变化，请重新打开批量确认。');
        const ids=batch?new Set(preview.rows.filter(row=>row.status==='eligible').map(row=>row.id)):null;
        const items=batch?canvasCandidates(job).filter(row=>ids.has(row.id)):[job];
        if(!items.length)throw Error('该需求没有待转入的任务。');
        const prepared=[];
        for(const item of items){
          const transfer=item.canvasTransfer;
          const includeResult=transfer?.includeResult??(!batch&&body.includeResult===true);
          try{
            if(includeResult&&(!resultAvailable(item)||currentResult(item.taskId)?.id!==item.id))throw Error('该版本的对照成品已不可用。');
            if(!transfer){
              const files=canvasInputs(item,includeResult);
              if(!item.versionLabel&&files.some(file=>!file.comparison&&!file.historical)&&body.acceptUnverified!==true)throw Error('请先确认按现有原文件交接。');
              prepared.push([item,{shared:true,includeResult,hashes:files.map(file=>file.hash),media:[],stage:'等待交接'}]);
            }else prepared.push([item,transfer]);
          }catch(error){throw Error(`${item.taskNumber||'任务'}：${error.message}`);}
        }
        for(const [item,transfer] of prepared){
          item.canvasTransfer=transfer;
          if(item.versionLabel)canvasDrafts[item.id]=item;
        }
        if(batch)binding.batch={status:'running',done:0,total:items.length};
        save();
        const queued={ids:new Set(items.map(item=>item.id))};
        canvasTransfers.set(key,queued);
        queued.promise=(async()=>{
          for(const [item,transfer] of prepared){
            transfer.error='';
            if(batch)binding.batch.task=item.taskNumber;
            try{
              // Older transfers intentionally retain their original project and recovery state.
              if(!transfer.shared)transfer.y??=40;
              if(!transfer.shared)transfer.grouped=true;
              await sendToCanvas(item,transfer,binding,save,rhtv);
              if(batch)binding.batch.done++;
            }catch(error){
              transfer.error=error.message;
              if(batch)Object.assign(binding.batch,{status:'paused',error:error.message});
              save();
              return;
            }
          }
          if(batch)binding.batch.status='ready';
          save();
        })().finally(()=>canvasTransfers.delete(key));
        send(res,202,canvasStatus(job.canvasTransfer,queued.ids.has(job.id),binding));return;
      }
      if(route==='/api/result-review'){
        const job=state.jobs.find(j=>j.id===body.jobId);
        if(!job||currentResult(job.taskId)?.id!==job.id||!resultAvailable(job))throw Error('结果已更新或缺失，请刷新后再评估');
        if(!['unreviewed','usable','unusable','verify'].includes(body.status))throw Error('请选择有效评价');
        if(body.status==='unreviewed')delete reviews[job.taskId];else reviews[job.taskId]={jobId:job.id,status:body.status};
        save();send(res,200,{ok:true});return;
      }
      if(route==='/api/preparation-settings'){
        const {folderMinutes,imageMinutes}=body;
        if(!Array.isArray(body.categories)||body.categories.length>50||body.categories.some(c=>typeof c!=='string'||!c.trim()||c.length>60))throw Error('请输入有效的需求类别');
        if(folderMinutes!==undefined||imageMinutes!==undefined){
          for(const value of [folderMinutes,imageMinutes])if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>1440)throw Error('请输入 0 至 1440 分钟');
          Object.assign(preparation,{folderMinutes,imageMinutes});
        }
        preparation.categories=[...new Set(body.categories.map(c=>c.trim()))];save();send(res,200,{ok:true});return;
      }
      if(route==='/api/preparation-event'){
        if(!['folder','image'].includes(body.kind)||typeof body.folder!=='string'||!path.isAbsolute(body.folder))throw Error('无效的整理记录');
        const folder=fs.realpathSync(body.folder);
        if(!fs.statSync(path.join(folder,'作图需求.json')).isFile())throw Error('缺少作图需求.json');
        let target=folder;
        if(body.kind==='image'){
          if(typeof body.file!=='string'||!path.isAbsolute(body.file))throw Error('请提供图片完整路径');
          target=fs.realpathSync(body.file);
          const originals=fs.realpathSync(path.join(folder,'原图'));
          if(!contained(folder,originals)||path.dirname(target)!==originals||!/^图片[1-9]\d*\.(jpg|jpeg|png|webp)$/i.test(path.basename(target)))throw Error('图片不在需求原图目录或编号无效');
          imageType(fs.readFileSync(target));
        }
        const counted=recordPreparation(body.kind,target);if(counted)save();
        send(res,200,{counted});return;
      }
      if(route==='/api/time-setting'){
        const minutes=Number(body.minutes),{folderSeconds,imageSeconds}=body;
        if(!Number.isFinite(minutes)||minutes<=0||minutes>1440)throw Error('请输入大于 0 且不超过 1440 的分钟数');
        if(folderSeconds!==undefined||imageSeconds!==undefined){
          for(const value of [folderSeconds,imageSeconds])if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>86400)throw Error('请输入 0 至 86400 秒');
          Object.assign(preparation,{folderMinutes:folderSeconds/60,imageMinutes:imageSeconds/60});
        }
        state.minutesPerImage=minutes;save();send(res,200,{ok:true});return;
      }
      if(route==='/api/batch-select'){if(!state.batches.some(b=>b.id===body.id))throw new Error('批次不存在');state.currentBatchId=body.id;save();send(res,200,{ok:true});return;}
      if(route==='/api/batch-remove'){
        if(body.all!==undefined&&typeof body.all!=='boolean')throw new Error('整批移除标记必须为布尔值');
        if(body.ids!==undefined&&(!Array.isArray(body.ids)||body.ids.some(id=>typeof id!=='string')))throw new Error('请选择有效的任务列表');
        const batch=state.batches.find(b=>b.id===body.batchId);if(!batch)throw new Error('批次不存在');
        const ids=body.all?batch.taskIds:(body.ids||[]),blocked=new Set(state.jobs.filter(j=>LIVE.includes(j.status)).map(j=>j.taskId));
        const removed=batch.taskIds.filter(id=>ids.includes(id)&&!blocked.has(id));batch.taskIds=batch.taskIds.filter(id=>!removed.includes(id));save();send(res,200,{removed:removed.length,skipped:ids.filter(id=>batch.taskIds.includes(id)&&blocked.has(id)).length});return;
      }
      if(route==='/api/remove'){
        let removed=0;
        for(const id of body.ids||[]){
          if(state.jobs.some(j=>j.taskId===id&&LIVE.includes(j.status)))continue;
          if(state.tasks[id]){delete state.tasks[id];removed++;}
        }
        save();send(res,200,{removed});return;
      }
      if(route==='/api/shutdown'){
        if(canvasTransfers.size)throw new Error('正在交接 rhTV 画布，请等待当前步骤结束后再关闭工作台。');
        if(active.size)throw new Error('仍有任务正在处理，请先暂停新提交并等待当前任务结束');
        if(body.idleOnly&&state.jobs.some(j=>LIVE.includes(j.status)))throw new Error('还有任务在队列中，请等待任务结束');
        state.paused=true;save();send(res,200,{ok:true});void closeApp();return;
      }
      if(route==='/api/validate-folders'){send(res,200,inspectImportPaths(body.paths));return;}
      if(route==='/api/image-search'){
        if(!Array.isArray(body.paths)||!body.paths.length)throw new Error('请提供候选路径');
        const topN=Math.min(20,Math.max(1,Number(body.topN)||10));
        send(res,200,await search({query:body.query,paths:body.paths,topN,dataDir}));return;
      }
      if(route==='/api/fetch-original'){const result=await fetchOriginal({folder:body.folder,source:body.source,as:body.as,dataDir});if(recordPreparation('image',fs.realpathSync(result.file)))save();send(res,200,result);return;}
      if(route==='/api/clipboard-folders'){const clip=await clipboardReader();send(res,200,inspectImportPaths(clip.paths?.length?clip.paths:clip.text));return;}
      if(route==='/api/cancel-pick-folder'){cancelPicker();send(res,200,{ok:true});return;}
      if(route==='/api/pick-folder'){
        const chosen=await folderPicker(body.initial||state.lastFolderChoice||''),paths=Array.isArray(chosen)?chosen:chosen?[chosen]:[];
        if(paths.length){state.lastFolderChoice=paths.at(-1);save();}send(res,200,{paths,path:paths[0]||'',...inspectImportPaths(paths)});return;
      }
      if(route==='/api/open-folder'){
        const task=state.tasks[body.id];if(!task)throw new Error('任务不存在');
        const folder=body.output?checkOutputFolder(task.folder):task.folder;
        await folderOpener(folder);send(res,200,{ok:true});return;
      }
      send(res,404,{error:'接口不存在'});
    }catch(e){send(res,400,{error:e.message});}
  });
  async function closeApp(){cancelPicker();closed=true;clearInterval(timer);state.paused=true;save();await Promise.allSettled([...canvasTransfers.values()].map(row=>row.promise));await new Promise(r=>server.close(r));}
  return{server,state:()=>state,snapshot,close:closeApp};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const app=createApp();const port=Number(process.env.PORT)||5137;
  app.server.listen(port,'127.0.0.1',()=>console.log(`本地作图工作台已启动：http://127.0.0.1:${port}`));
  app.server.on('error',e=>{console.error(e.code==='EADDRINUSE'?'端口已使用，请打开已有工作台，或设置 PORT 后重启。':e.message);process.exit(1);});
  process.on('SIGINT',async()=>{await app.close();process.exit(0);});
}
