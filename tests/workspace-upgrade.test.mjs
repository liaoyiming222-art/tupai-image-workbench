import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createApp} from '../server.mjs';
import {writeFixture,png} from '../scripts/fixtures.mjs';
import {reportJobs,dashboard} from '../lib/reporting.mjs';

test('旧需求按首次导入日补录，重复导入仅登记新增原图',async t=>{
 const dir=fs.mkdtempSync(path.resolve('test-output/preparation-')),folder=path.join(dir,'需求'),dataDir=path.join(dir,'data');
 writeFixture(folder);
 fs.writeFileSync(path.join(folder,'原图','未引用.png'),png());
 fs.mkdirSync(dataDir);
 const createdAt='2026-11-01T17:00:00Z';
 const task={id:'historic',folder,data:{任务编号:'T001'},errors:[],createdAt};
 fs.writeFileSync(path.join(dataDir,'state.json'),JSON.stringify({version:4,tasks:{historic:task},jobs:[]}));
 const app=createApp({dataDir});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 t.after(()=>app.close());
 const base='http://127.0.0.1:'+app.server.address().port;
 const report=async(params='')=>(await (await fetch(base+'/api/dashboard'+params)).json()).preparation;
 const historic=await report('?from=2026-11-02&to=2026-11-02');
 assert.deepEqual([historic.folders,historic.images],[1,3]);
 fs.writeFileSync(path.join(folder,'原图','图片4.png'),png());
 fs.writeFileSync(path.join(folder,'原图','损坏.png'),'not an image');
 const importFolder=()=>fetch(base+'/api/import',{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':app.snapshot().token},body:JSON.stringify({paths:[folder]})});
 assert.equal((await importFolder()).status,200);
 assert.equal((await importFolder()).status,200);
 const all=await report();
 assert.deepEqual([all.folders,all.images],[1,4]);
});

test('运行记录以需求目录后缀筛选，并可与模型及状态叠加',()=>{
 const rows=['需求_场景生成','需求_场景生成','其他_局部重绘(尺寸、样式调整)','其他_卖点生成','场景生成/未命名'].map((folder,i)=>({
  id:i,folder,createdAt:'2026-11-25T00:00:00Z',status:i===1?'failed':'completed',
  category:'局部重绘-Gemini',provider:{id:i===0?'gemini':'gpt'}
 }));
 const find=filters=>reportJobs(rows,[],new URLSearchParams(filters));
 assert.equal(find({}).demandCategories.length,9);
 assert.deepEqual(find({demandCategory:'场景生成'}).jobs.map(j=>j.id),[0,1]);
 assert.deepEqual(find({demandCategory:'场景生成',model:'gpt',status:'failed'}).jobs.map(j=>j.id),[1]);
 assert.deepEqual(find({demandCategory:'局部重绘（尺寸、样式调整）'}).jobs.map(j=>j.id),[2]);
 assert.deepEqual(find({demandCategory:'图片：卖点生成对应图片'}).jobs.map(j=>j.id),[3]);
});
async function setup(t){const dir=fs.mkdtempSync(path.resolve('test-output/upgrade-'));const app=createApp({dataDir:path.join(dir,'data')});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port; t.after(()=>app.close());const post=async(route,body)=>{const res=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':app.snapshot().token},body:JSON.stringify(body)});return{status:res.status,body:await res.json()};};return{dir,app,post,base};}
test('最新批次、失败导入保留当前批次、跨页清空保护队列及保留历史',async t=>{const {dir,app,post}=await setup(t);const a=path.join(dir,'A'),b=path.join(dir,'B');const doc=writeFixture(a);doc.作图需求=Array.from({length:61},(_,i)=>({...doc.作图需求[0],任务编号:'T'+i}));fs.writeFileSync(path.join(a,'作图需求.json'),JSON.stringify(doc));await post('/api/import',{paths:[a]});const first=app.snapshot().currentBatchId,task=app.snapshot().tasks[0],created=task.createdAt;writeFixture(b);await post('/api/import',{paths:[b]});assert.notEqual(app.snapshot().currentBatchId,first);const second=app.snapshot().currentBatchId;await post('/api/import',{paths:[path.join(dir,'missing')]});assert.equal(app.snapshot().currentBatchId,second);await post('/api/import',{paths:[a]});assert.equal(app.snapshot().tasks.find(x=>x.id===task.id).createdAt,created);const batch=app.snapshot().currentBatchId;app.state().jobs.push({id:'queued',taskId:task.id,folder:a,status:'queued',provider:{id:'gemini',name:'Nano'},plan:{mapping:[]},createdAt:'2026-11-02T00:00:00Z'});const removed=await post('/api/batch-remove',{batchId:batch,all:true});assert.equal(removed.body.removed,60);assert.equal(removed.body.skipped,1);assert.equal(app.state().tasks[task.id].id,task.id);assert.equal(app.state().jobs.length,1);assert.equal(app.state().batches.find(b=>b.id===first).taskIds.length,61);});
test('全量历史分页、筛选计数、产出和时间估算不受300条及文件位置影响',()=>{const jobs=Array.from({length:325},(_,i)=>({id:String(i),taskId:'t',taskNumber:'T'+i,folder:'A',provider:{id:i%2?'gpt':'gemini',name:'model'},status:i%2?'failed':'completed',createdAt:'2026-11-01T17:00:00Z',resultPath:i%2?'':'missing.png',submissionCount:1}));const params=new URLSearchParams('from=2026-11-02&to=2026-11-02&page=7');const r=reportJobs(jobs,[],params);assert.equal(r.total,325);assert.equal(r.jobs.length,25);params.set('status','completed');assert.equal(reportJobs(jobs,[],params).counts.all,325);const report=dashboard(jobs,params,12);assert.equal(report.images,163);assert.equal(report.submissions,325);assert.equal(report.images*report.minutes,1956);assert.equal(report.models.length,2);assert.equal(report.months.length,12);});
test('节约时间设置校验与持久化，GET明细能读取300条以前的执行',async t=>{const {app,post,base}=await setup(t);assert.equal((await post('/api/time-setting',{minutes:-1})).status,400);assert.equal((await post('/api/time-setting',{minutes:15})).status,200);assert.equal((await(await fetch(base+'/api/dashboard')).json()).minutes,15);app.state().jobs.push({id:'old',taskId:'t',taskNumber:'T',folder:'A',provider:{id:'gpt',name:'GPT'},status:'failed',createdAt:'2025-01-01T00:00:00Z',plan:{mapping:[]}});assert.equal((await(await fetch(base+'/api/job?id=old')).json()).id,'old');});

test('执行需求按完整文件夹去重，保留排队失败，日期筛选和全量历史正确',()=>{
 const make=(folder,status='completed',date='2026-11-02T01:00:00Z')=>({folder,status,provider:{id:'gemini',name:'Nano'},createdAt:date,submissionCount:1});
 const jobs=[make('C:\\需求\\客厅'),make('c:/需求/客厅/','failed'),make('C:\\需求\\客厅','queued'),make('D:\\需求\\客厅','polling'),make('/示例需求/餐厅'),make('/示例需求/餐厅/'),make('/示例需求/餐厅','completed','2026-11-03T01:00:00Z'),make(''),make(undefined),make('   ')];
 assert.equal(dashboard(jobs,new URLSearchParams(),10).folders,3);
 assert.equal(dashboard(jobs,new URLSearchParams('from=2026-11-03&to=2026-11-03'),10).folders,1);
 assert.equal(dashboard(jobs,new URLSearchParams('from=2026-11-04'),10).folders,0);
 assert.equal(dashboard([...Array.from({length:320},()=>make('C:\\需求\\同一目录')),make('D:\\需求\\另一个目录')],new URLSearchParams(),10).folders,2);
 assert.equal(dashboard([make('/demo/Case'),make('/demo/case')],new URLSearchParams(),10).folders,2);
});

test('出图评价只认最新保存结果，整理事件重复提交只统计一次',async t=>{
 const {dir,app,post,base}=await setup(t);
 const folder=path.join(dir,'测试_场景生成');
 const doc=writeFixture(folder);
 doc.作图需求.push({...doc.作图需求[0],任务编号:'T002'});
 fs.writeFileSync(path.join(folder,'作图需求.json'),JSON.stringify(doc));
 await post('/api/import',{paths:[folder]});
 const task=app.snapshot().tasks.find(row=>row.data.任务编号===doc.作图需求[0].任务编号);
 const record=(id,status)=>({id,status,taskId:task.id,taskNumber:task.data.任务编号,folder,createdAt:new Date().toISOString(),provider:{id:'gemini',name:'Nano'},plan:{mapping:[]}});
 const output=path.join(folder,'AI');
 fs.mkdirSync(output,{recursive:true});
 const saved=(id,savedAt)=>{
   const resultPath=path.join(output,id+'.png');
   fs.copyFileSync(path.join(folder,'原图','图片1.png'),resultPath);
   const job={...record(id,'completed'),savedAt,resultPath};
   app.state().jobs.push(job);
   return job;
 };
 const readDashboard=async()=>await (await fetch(base+'/api/dashboard')).json();
 saved('first','2026-11-01T00:00:00Z');
 assert.equal((await post('/api/result-review',{jobId:'first',status:'unusable'})).status,200);
 app.state().jobs.push(record('failed','failed'));
 assert.equal((await readDashboard()).quality[0].unusable,1);
 const second=saved('second','2026-11-02T00:00:00Z');
 assert.equal((await post('/api/result-review',{jobId:'first',status:'usable'})).status,400);
 assert.equal((await readDashboard()).quality[0].unreviewed,1);
 assert.equal((await post('/api/result-review',{jobId:'second',status:'usable'})).status,200);
 const category=(await readDashboard()).quality[0];
 assert.deepEqual([category.name,category.usable,category.total,category.folders[0].missing],['场景生成',1,2,1]);
 fs.unlinkSync(second.resultPath);
 assert.equal((await readDashboard()).quality[0].missing,2);
 const folderEvent={kind:'folder',folder};
 assert.equal((await post('/api/preparation-event',folderEvent)).body.counted,false);
 assert.equal((await post('/api/preparation-event',folderEvent)).body.counted,false);
 const file=path.join(folder,'原图','图片1.png');
 assert.equal((await post('/api/preparation-event',{kind:'image',folder,file})).body.counted,false);
 assert.equal((await post('/api/preparation-settings',{folderMinutes:3,imageMinutes:2,categories:['场景生成']})).status,200);
 assert.deepEqual((await readDashboard()).preparation,{folders:1,images:2,folderMinutes:3,imageMinutes:2,categories:['场景生成']});
 assert.equal((await post('/api/time-setting',{minutes:12,folderSeconds:30,imageSeconds:45})).status,200);
 assert.equal((await post('/api/time-setting',{minutes:13,folderSeconds:90,imageSeconds:-1})).status,400);
 assert.equal((await post('/api/preparation-settings',{categories:['局部重绘']})).status,200);
 const dashboardAfterUpdate=await readDashboard();
 assert.equal(dashboardAfterUpdate.minutes,12);
 assert.deepEqual(dashboardAfterUpdate.preparation,{folders:1,images:2,folderMinutes:0.5,imageMinutes:0.75,categories:['局部重绘']});
});
