import {latestResults,qualityReport,preparationReport} from '../../lib/quality.mjs';
import {planTask} from '../../lib/task-plan.mjs';
import {defaultProviders,MODEL_BINDINGS} from '../../lib/catalog.mjs';
import {reportJobs,dashboard} from '../../lib/reporting.mjs';
import {DEFAULT_RESOLUTION,withResolution,setTaskResolutions,taskProvider} from '../../lib/resolution.mjs';
export const isDemo=true;
const root='/示例需求',profiles=defaultProviders();
let preparation,reviews;
const priority=new Set();
const runningStates=['uploading','submitting','polling','saving'];
let tasks,jobs,hasKey,paused,serial,batches,currentBatchId,minutes,pickerDialog,defaultResolution;
const names=['客厅_窗帘调整','餐厅_画面扩展'];
function createTask(i){
 const folderName=names[i<2?0:1],category=i%2?'局部重绘-gpt':'局部重绘-Gemini';
 return{id:'demo-task-'+i,folder:root+'/'+folderName,folderName,fingerprint:'demo-'+i,errors:[],assets:{图片1:'演示主图',图片3:'演示参考图'},data:{任务编号:'T00'+(i%2+1),处理分类:category,要处理的图片:'图片1',参考图编号:['图片3'],具体要求:i%2?'扩图，保持@图片1中的桌子在画面中心，窗帘形状参考@图片3。':'保持@图片1的原视角，将窗帘替换为白色，窗帘形状参考@图片3。',输出比例:i%2?'16:9':null}};
}
function provider(t,choice='auto'){return withResolution(taskProvider(t,profiles,MODEL_BINDINGS,choice,jobs.findLast(j=>j.taskId===t.id&&j.status!=='cancelled')),t,defaultResolution);}
function jobFor(t,choice='auto'){
 const p=provider(t,choice),date=new Date().toISOString();
 return{id:'demo-job-'+(++serial),taskId:t.id,taskNumber:t.data.任务编号,folder:t.folder,folderName:t.folderName,category:t.data.处理分类,provider:p,resolution:p.params.resolution,providerName:p.name,batchId:currentBatchId,submissionCount:1,savedCount:0,status:'queued',createdAt:date,updatedAt:date,plan:planTask(t,p),remoteId:'',resultPath:'',resultCount:0,error:'',canResume:false};
}
function reset(){
 jobs=[];
 priority.clear();
 preparation={events:{},categories:['窗帘调整','画面扩展']};reviews={};
 serial=0;defaultResolution=DEFAULT_RESOLUTION;hasKey=true;paused=true;tasks=Array.from({length:4},(_,i)=>createTask(i));
 minutes=10;currentBatchId='demo-initial';batches=[{id:currentBatchId,name:'示例需求',paths:[root],taskIds:tasks.map(t=>t.id)}];
 const done=jobFor(tasks[0]);Object.assign(done,{status:'completed',remoteId:'demo-remote-001',resultPath:tasks[0].folder+'/AI/T001_01.svg',resultCount:1,savedCount:1});
 const failed=jobFor(tasks[3]);Object.assign(failed,{status:'failed',remoteId:'demo-remote-002',canResume:true,error:'演示：结果下载中断，可点击“继续查询 / 下载”体验恢复。'});jobs=[done,failed];
}
reset();
function progress(){
 const now=Date.now();
 for(const j of jobs){
  if(!j.started||!runningStates.includes(j.status))continue;
  const t=now-j.started;
  if(paused&&!priority.has(j.id)&&!j.remoteId&&j.status!=='submitting'&&t>=1200){
   j.status='queued';delete j.started;continue;
  }
  j.status=t<1200?'uploading':t<2400?'submitting':t<6500?'polling':t<7800?'saving':'completed';
  if(t>=2400)j.remoteId||='demo-remote-'+j.id;
  if(j.status==='completed'){j.resultPath=j.folder+'/AI/'+j.taskNumber+'_演示.svg';j.resultCount=1;j.savedCount=1;j.canResume=false;priority.delete(j.id);}
  j.updatedAt=new Date().toISOString();
 }
 if(jobs.some(j=>runningStates.includes(j.status)))return;
 const next=jobs.find(j=>j.status==='queued'&&priority.has(j.id))||(!paused&&jobs.find(j=>j.status==='queued'));
 if(next){next.started=next.canResume?now-6600:now;next.status=next.canResume?'saving':'uploading';}
}
function publicResult(job){
 if(!job)return job;
 const resultCurrent=latestResults(jobs).get(job.taskId)?.id===job.id;
 return {...job,resultCurrent,resultReview:resultCurrent&&reviews[job.taskId]?.jobId===job.id?reviews[job.taskId].status:null};
}
function snapshot(choice){
 progress();
 return{defaultResolution,token:'demo-only',examplePath:root,lastFolderChoice:root,baseUrl:'演示环境',hasKey,credentialNotice:'',batches,currentBatchId,queueCount:jobs.filter(j=>j.status==='queued').length,otherBatchActive:jobs.filter(j=>['queued','uploading','submitting','polling','saving'].includes(j.status)&&!batches.find(b=>b.id===currentBatchId)?.taskIds.includes(j.taskId)).length,concurrency:1,paused,active:jobs.filter(j=>['uploading','submitting','polling','saving'].includes(j.status)).length,providers:profiles,bindings:MODEL_BINDINGS,jobs:[...jobs].reverse().slice(0,300).map(publicResult),tasks:tasks.map(t=>{
  const p=provider(t,choice),plan=planTask(t,p),last=jobs.findLast(j=>j.taskId===t.id&&j.status!=='cancelled'),errors=[];
  if(!hasKey)errors.push('请保存虚拟演示配置后体验执行');
  if(plan.ratio&&!p.allowedAspectRatios.includes(plan.ratio))errors.push(p.name+' 不支持该比例');
  const queued=last?.status==='queued';
  const current=queued||runningStates.includes(last?.status)||last?.plan.effectivePrompt===plan.effectivePrompt&&last?.plan.prompt===plan.prompt?last:null;
  const resultJob=jobs.findLast(j=>j.taskId===t.id&&j.status==='completed'&&j.resultPath)||null;
  return{...t,ratioChoice:t.ratioChoice||'auto',resolution:p.params.resolution,plan,providerName:p.name,providerId:p.id,configErrors:errors,status:current?.status||(errors.length?'unconfigured':'ready'),latestJob:publicResult(last)||null,resultJob:publicResult(resultJob),canPrioritize:queued&&!priority.has(last.id),canCancelQueued:queued&&!last.remoteId,priority:queued&&priority.has(last.id)};
 })};
}
function picker(){
 return new Promise(resolve=>{
  const d=document.createElement('dialog');pickerDialog=d;d.className='demo-picker';
  d.innerHTML='<div class="dialog-header"><div><span class="eyebrow">DEMO FOLDERS</span><h2>选择示例需求</h2></div></div><div class="form-body"><p class="subtitle">在线演示使用虚拟目录，真实文件夹请在本地版选择。</p><button class="demo-folder" data-folder="all"><strong>▱ 全部示例需求</strong><span>2 个目录 · 4 条作图任务</span></button>'+names.map((n,i)=>'<button class="demo-folder" data-folder="'+i+'"><strong>▱ '+n+'</strong><span>2 条作图任务</span></button>').join('')+'<button class="button" data-cancel>取消</button></div>';
  const close=value=>{d.close();d.remove();pickerDialog=null;resolve(folderEntries(value?[value]:[]));};
  d.addEventListener('cancel',e=>{e.preventDefault();close('');});
  d.addEventListener('demo-cancel',()=>close(''));
  d.addEventListener('click',e=>{const folder=e.target.closest('[data-folder]');if(folder)close(folder.dataset.folder==='all'?root:root+'/'+names[Number(folder.dataset.folder)]);else if(e.target.closest('[data-cancel]'))close('');});
  document.body.append(d);d.showModal();
 });
}
function folderEntries(paths){const valid=[...new Set(paths)].filter(p=>p===root||names.some(n=>p===root+'/'+n));return{paths:valid,entries:valid.map(p=>({path:p,name:p.split('/').at(-1)})),duplicates:paths.length-new Set(paths).size,skipped:paths.length-valid.length};}
export async function request(route,body){
 const url=new URL(route,'https://demo.invalid'),action=url.pathname;
 if(action==='/api/state')return structuredClone(snapshot(url.searchParams.get('modelChoice')||'auto'));
 if(action==='/api/demo-reset'){reset();return{ok:true};}
 if(action==='/api/pick-folder')return picker();
 if(action==='/api/cancel-pick-folder'){pickerDialog?.dispatchEvent(new Event('demo-cancel'));return{ok:true};}
 if(action==='/api/clipboard-folders')return folderEntries(names.map(n=>root+'/'+n));
 if(action==='/api/validate-folders')return folderEntries(Array.isArray(body.paths)?body.paths:String(body.paths||'').split(/\r?\n/));
 if(action==='/api/history'){progress();const r=reportJobs(jobs,batches,url.searchParams);return structuredClone({...r,jobs:r.jobs.map(publicResult)});}
 if(action==='/api/job'){const j=jobs.find(j=>j.id===url.searchParams.get('id'));if(!j)throw Error('演示记录不存在');return structuredClone(publicResult(j));}
 if(action==='/api/dashboard'){progress();return structuredClone({...dashboard(jobs,url.searchParams,minutes),preparation:preparationReport(preparation,url.searchParams),quality:qualityReport(tasks,jobs,{...preparation,reviews},url.searchParams,()=>true)});}
 if(action==='/api/preparation-settings'){const {folderMinutes,imageMinutes,categories}=body;if(folderMinutes!==undefined)preparation.folderMinutes=folderMinutes;if(imageMinutes!==undefined)preparation.imageMinutes=imageMinutes;preparation.categories=categories;return{ok:true};}
 if(action==='/api/result-review'){
  progress();const job=jobs.find(j=>j.id===body.jobId);
  if(!job||latestResults(jobs).get(job.taskId)?.id!==job.id||!['unreviewed','usable','unusable'].includes(body.status))throw Error('请选择当前结果与有效评价');
  if(body.status==='unreviewed')delete reviews[job.taskId];else reviews[job.taskId]={jobId:job.id,status:body.status};
  return{ok:true};
 }
 if(action==='/api/time-setting'){
   const n=Number(body.minutes),{folderSeconds,imageSeconds}=body;
   if(!Number.isFinite(n)||n<=0||n>1440)throw Error('请输入有效分钟数');
   if(folderSeconds!==undefined||imageSeconds!==undefined){
     if([folderSeconds,imageSeconds].some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>86400))throw Error('请输入 0 至 86400 秒');
     Object.assign(preparation,{folderMinutes:folderSeconds/60,imageMinutes:imageSeconds/60});
   }
   minutes=n;return{ok:true};
 }
 if(action==='/api/import'){
  const chosen=body.paths||[],ids=new Set(tasks.map(t=>t.id)),members=[];let added=0,updated=0;const folders=new Set();
  for(let i=0;i<4;i++){const t=createTask(i);if(!chosen.some(p=>p===root||p===t.folder))continue;folders.add(t.folder);members.push(t.id);if(ids.has(t.id)){updated++;continue;}tasks.push(t);ids.add(t.id);added++;}
  if(members.length){currentBatchId='demo-import-'+(batches.length+1);batches.push({id:currentBatchId,name:'示例导入 '+batches.length,paths:chosen,taskIds:members});}
  return{folders:folders.size,added,updated,warnings:folders.size?[]:['请选择演示中的示例目录。']};
 }
 if(action==='/api/resolution'){const result=setTaskResolutions(tasks,jobs,body,profiles,MODEL_BINDINGS);if(body.all)defaultResolution=body.resolution;return result;}
 if(action==='/api/task-model'){const t=tasks.find(t=>t.id===body.id);if(!t)throw Error('演示任务不存在');if(!profiles.some(p=>p.id===body.model))throw Error('请选择有效的生图模型');if(jobs.some(j=>j.taskId===t.id&&['queued','uploading','submitting','polling','saving'].includes(j.status)))throw Error('任务执行中，不能更改模型');t.modelChoice=body.model;return{ok:true};}
 if(action==='/api/task-ratio'){const t=tasks.find(t=>t.id===body.id);if(!t)throw Error('演示任务不存在');if(body.ratio!=='auto'&&body.ratio!=='adaptive'&&!/^\d{1,2}:\d{1,2}$/.test(body.ratio||''))throw Error('请选择有效的输出比例');if(jobs.some(j=>j.taskId===t.id&&['queued','uploading','submitting','polling','saving'].includes(j.status)))throw Error('任务执行中，不能更改输出比例');t.ratioChoice=body.ratio;return{ok:true};}
 if(action==='/api/account'){hasKey=!body.clearKey;return{ok:true};}
 if(action==='/api/start'){
  let added=0;const skipped=[];const choice=body.modelChoice||'auto';
  const single=body.single===true,ids=[...new Set(body.ids||[])],hadPending=jobs.some(j=>j.status==='queued'||runningStates.includes(j.status));
  if(single&&ids.length!==1)throw Error('请指定一个单独执行的任务');
  for(const id of ids){const t=tasks.find(t=>t.id===id);if(!t)continue;const last=jobs.findLast(j=>j.taskId===id&&j.status!=='cancelled');
   if(last&&['queued','uploading','submitting','polling','saving'].includes(last.status)){skipped.push(t.data.任务编号+' 已在模拟队列中');continue;}
   if(last?.status==='completed'&&!body.force){skipped.push(t.data.任务编号+' 已完成，请在详情中重新生成');continue;}
   if(last?.canResume&&!body.force){skipped.push(t.data.任务编号+' 请先继续查询 / 下载');continue;}
   if(!hasKey){skipped.push('请保存虚拟配置');continue;}
   const j=jobFor(t,choice);
   jobs.push(j);if(single)priority.add(j.id);added++;
  }
  if(added&&!single&&!hadPending)paused=false;
  if(added)progress();
  return{added,skipped};
 }
 if(action==='/api/pause'){progress();paused=body.paused!==false;if(paused)priority.clear();return{ok:true};}
 if(action==='/api/queued-task'){
  const j=jobs.find(j=>j.id===body.id);
  if(j?.status!=='queued')throw Error('任务已开始或退出队列，请刷新详情');
  if(body.action==='prioritize'){priority.add(j.id);progress();}
  else if(body.action==='cancel'&&!j.remoteId){priority.delete(j.id);j.status='cancelled';j.submissionCount=0;}
  else throw Error('无效的排队任务操作');
  return{ok:true};
 }
 if(action==='/api/resume-job'){
  const j=jobs.find(j=>j.id===body.id);
  if(!j?.canResume||!['failed','uncertain'].includes(j.status))throw Error('没有可恢复的模拟任务');
  if(jobs.some(other=>other.taskId===j.taskId&&(other.status==='queued'||runningStates.includes(other.status))))throw Error('同一任务已有排队或运行记录');
  priority.add(j.id);Object.assign(j,{status:'queued',error:''});progress();return{ok:true};
 }
 if(action==='/api/override'||action==='/api/preview-prompt'){
  const t=tasks.find(t=>t.id===body.id);if(!t)throw Error('演示任务不存在');
  if(action==='/api/override'&&jobs.some(j=>j.taskId===t.id&&['queued','uploading','submitting','polling','saving'].includes(j.status)))throw Error('请等待模拟执行结束');
  if(body.prompt!==undefined&&body.prompt!==null&&typeof body.prompt!=='string')throw Error('执行要求必须为文字');
  if(body.modelPrompt!==undefined&&body.modelPrompt!==null&&typeof body.modelPrompt!=='string')throw Error('发送提示词必须为文字');
  const draft={...t};
  if(Object.hasOwn(body,'prompt'))draft.override=body.prompt||undefined;
  if(Object.hasOwn(body,'modelPrompt'))draft.sentPromptOverride=body.modelPrompt||undefined;
  const plan=planTask(draft,provider(draft,body.modelChoice||'auto'));
  if(action==='/api/preview-prompt')return structuredClone({plan});
  t.override=draft.override;t.sentPromptOverride=draft.sentPromptOverride;return{ok:true};
 }
 if(action==='/api/batch-remove'){const b=batches.find(b=>b.id===body.batchId);if(!b)throw Error('示例批次不存在');const ids=new Set(body.all?b.taskIds:body.ids||[]),blocked=new Set(jobs.filter(j=>['queued','uploading','submitting','polling','saving'].includes(j.status)).map(j=>j.taskId));let removed=0,skipped=0;b.taskIds=b.taskIds.filter(id=>{if(!ids.has(id))return true;if(blocked.has(id)){skipped++;return true;}removed++;return false;});return{removed,skipped};}
 if(action==='/api/remove'){const count=tasks.length;const blocked=new Set(jobs.filter(j=>['queued','uploading','submitting','polling','saving'].includes(j.status)).map(j=>j.taskId));tasks=tasks.filter(t=>!body.ids?.includes(t.id)||blocked.has(t.id));return{removed:count-tasks.length};}
 if(action==='/api/open-folder')return{demo:true};
 throw Error('此操作请在图派本地版使用');
}
export const thumbnailUrl=t=>t.folderName===names[0]?'/assets/living-original.svg':'/assets/dining-original.svg';
export const resultThumbnailUrl=job=>job.folderName===names[0]?'/assets/living-result.svg':'/assets/dining-result.svg';
export const viewerUrl=(t,job=false)=>job?`/viewer?job=${encodeURIComponent(t.id)}`:`/viewer?task=${encodeURIComponent(t.id)}&image=${encodeURIComponent(t.data.要处理的图片)}`;
export const resultImageUrl=resultThumbnailUrl;
export const comparisonImageUrl=thumbnailUrl;
export const sourceImageUrl=thumbnailUrl;
