import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createApp} from '../server.mjs';
import {writeFixture,png} from '../scripts/fixtures.mjs';
import {secret} from '../lib/secrets.mjs';
const base=path.resolve('test-output');fs.mkdirSync(base,{recursive:true});
async function until(fn){for(let i=0;i<250;i++){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,30));}throw new Error('等待任务超时');}
async function setup(t,actualKeys=false){
  const dir=fs.mkdtempSync(path.join(base,'integration-')),requests=[],submits=[],queries=[],downloads=[];
  let root='',failDownload=false,failSubmission=false,pendingQuery=false,uploadGate=null;
  const mock=http.createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);const raw=Buffer.concat(chunks).toString();
    requests.push({url:req.url,key:req.headers.authorization,raw});
    res.setHeader('Content-Type','application/json');
    if(req.url==='/openapi/v2/media/upload/binary'){await uploadGate;res.end(JSON.stringify({code:0,data:{download_url:`${root}/input/${requests.length}`,fileName:`uploads/${requests.length}.png`}}));return;}
    if(req.url==='/openapi/v2/query'){queries.push(JSON.parse(raw));res.end(JSON.stringify(pendingQuery?{status:'RUNNING'}:{status:'SUCCESS',results:[{url:root+'/image.png',outputType:'png'}]}));return;}
    if(req.url==='/image.png'){downloads.push(req.url);if(failDownload){res.writeHead(503);res.end('{}');}else{res.setHeader('Content-Type','image/png');res.end(png());}return;}
    if(req.url.startsWith('/openapi/v2/')){submits.push({url:req.url,key:req.headers.authorization,body:JSON.parse(raw)});if(failSubmission){res.writeHead(503);res.end('{}');}else res.end(JSON.stringify({taskId:String(submits.length),status:'RUNNING'}));return;}
    res.writeHead(404);res.end('{}');
  });
  await new Promise(r=>mock.listen(0,'127.0.0.1',r));root=`http://127.0.0.1:${mock.address().port}`;
  const app=createApp({dataDir:path.join(dir,'data'),baseUrl:root,pollInterval:10,folderPicker:async()=>dir,...(actualKeys?{}:{keyResolver:()=> 'shared-test-key'})});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${app.server.address().port}`;
  const call=async(route,body)=>{const state=app.snapshot();const response=await fetch(url+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':state.token},body:JSON.stringify(body)});return{status:response.status,data:await response.json()};};
  t.after(async()=>{await app.close();await new Promise(r=>mock.close(r));assert.ok(dir.startsWith(base+path.sep));fs.rmSync(dir,{recursive:true,force:true});});
  assert.equal((await call('/api/settings',{concurrency:2})).status,200);
  if(actualKeys)assert.equal((await call('/api/account',{apiKey:'shared-test-key'})).status,200);
  assert.equal(app.snapshot().hasKey,true);
  assert.doesNotMatch(JSON.stringify(app.snapshot()),/shared-test-key|keyCipher|credentialCipher/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'data','state.json'),'utf8'),/shared-test-key/);
  return{dir,app,url,call,submits,queries,requests,downloads,setUploadGate:v=>{uploadGate=v;},setDownloadFailure:v=>{failDownload=v;},setSubmissionFailure:v=>{failSubmission=v;},setPendingQuery:v=>{pendingQuery=v;}};
}

test('旧版未提交的优化任务恢复原提示词，仅调用生图接口',async t=>{
 const ctx=await setup(t),folder=path.join(ctx.dir,'需求');
 writeFixture(folder);
 await ctx.call('/api/import',{paths:[folder]});
 const [task]=ctx.app.snapshot().tasks;
 ctx.app.state().concurrency=0;
 await ctx.call('/api/start',{ids:[task.id]});
 const legacy=structuredClone(ctx.app.state()),job=legacy.jobs[0];
 legacy.concurrency=1;
 legacy.llmEnabled=true;
 legacy.tasks[task.id].llmChoice='on';
 job.status='optimizing';
 job.llmOriginalPrompt=job.plan.prompt;
 job.plan.prompt+='（旧优化结果）';
 const dataDir=path.join(ctx.dir,'legacy');
 fs.mkdirSync(dataDir);
 fs.writeFileSync(path.join(dataDir,'state.json'),JSON.stringify(legacy));
 const app=createApp({dataDir,baseUrl:legacy.baseUrl,keyResolver:()=> 'shared-test-key',pollInterval:10});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port;
 const post=(route,body)=>fetch(base+route,{method:'POST',headers:{'X-Local-Token':app.snapshot().token,'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  const preview=await post('/api/preview-llm',{id:task.id});
  assert.equal(preview.status,404);
  await preview.json();
  assert.equal(app.snapshot().paused,true);
  assert.equal(app.snapshot().queueCount,1);
  const resume=await post('/api/pause',{paused:false});
  assert.equal(resume.status,200);
  await resume.json();
  await until(()=>app.snapshot().jobs[0]?.status==='completed');
  assert.equal(ctx.submits.length,1);
  assert.equal(ctx.submits[0].body.prompt,job.llmOriginalPrompt);
  assert.ok(ctx.requests.every(row=>row.url.startsWith('/openapi/v2/')||row.url==='/image.png'));
 }finally{await app.close();}
});

test('两条任务可并发提交，暂停拦住上传中的提交，单项优先执行保持全局暂停',async t=>{
 const ctx=await setup(t),folders=['A','B','C','D'].map(name=>path.join(ctx.dir,name));
 folders.forEach(folder=>writeFixture(folder));
 await ctx.call('/api/import',{paths:folders});
 const tasks=folders.map(folder=>ctx.app.snapshot().tasks.find(task=>task.folder===folder));
 let releaseUploads;
 ctx.setUploadGate(new Promise(resolve=>{releaseUploads=resolve;}));
 ctx.setPendingQuery(true);
 try{
  await ctx.call('/api/start',{ids:tasks.map(task=>task.id)});
  await until(()=>ctx.requests.filter(row=>row.url.includes('/media/upload')).length===2);
  await ctx.call('/api/pause',{paused:true});
 }finally{releaseUploads();}
 await until(()=>ctx.app.snapshot().active===0);
 assert.equal(ctx.submits.length,0);
 assert.equal(ctx.app.snapshot().queueCount,4);
 const duplicate=await ctx.call('/api/start',{ids:[tasks[0].id]});
 assert.equal(duplicate.data.added,0);
 assert.equal(ctx.app.snapshot().paused,true);
 const cancel=ctx.app.snapshot().tasks.find(task=>task.id===tasks[3].id);
 assert.equal(cancel.canCancelQueued,true);
 await ctx.call('/api/queued-task',{id:cancel.latestJob.id,action:'cancel'});
 assert.equal(ctx.app.snapshot().tasks.find(task=>task.id===cancel.id).status,'ready');
 assert.equal((await ctx.call('/api/override',{id:cancel.id,prompt:'保留@图片1的角度，换成白色窗帘。'})).status,200);
 const first=ctx.app.snapshot().tasks.find(task=>task.id===tasks[0].id);
 await ctx.call('/api/queued-task',{id:first.latestJob.id,action:'prioritize'});
 await ctx.call('/api/start',{ids:[cancel.id],single:true});
 await until(()=>ctx.submits.length===2&&new Set(ctx.queries.map(row=>row.taskId)).size===2);
 assert.equal(ctx.app.snapshot().active,2);
 assert.equal(ctx.app.snapshot().paused,true);
 assert.equal(ctx.app.snapshot().queueCount,2);
 ctx.setPendingQuery(false);
 await until(()=>ctx.app.snapshot().active===0);
 assert.equal(ctx.submits.length,2);
 assert.equal(ctx.app.snapshot().queueCount,2);
 await ctx.call('/api/pause',{paused:false});
 await until(()=>ctx.submits.length===4&&ctx.app.snapshot().active===0);
});

test('默认2K，批量及单独清晰度持久化，两个模型提交真实参数且排队快照不被修改',async t=>{
 const ctx=await setup(t),folders=['A','B','C','D'].map(n=>path.join(ctx.dir,n));
 folders.forEach((folder,i)=>writeFixture(folder,{category:i===1?'局部重绘-gpt':'局部重绘-Gemini'}));
 const json=fs.readFileSync(path.join(folders[0],'作图需求.json'),'utf8');
 await ctx.call('/api/import',{paths:folders.slice(0,3)});
 let rows=ctx.app.snapshot().tasks;assert.ok(rows.every(t=>t.resolution==='2k'));
 const a=rows.find(t=>t.folder===folders[0]).id,b=rows.find(t=>t.folder===folders[1]).id;
 assert.equal((await ctx.call('/api/resolution',{all:true,resolution:'4k'})).data.updated,3);
 assert.equal((await ctx.call('/api/resolution',{ids:[a],resolution:'1k'})).data.updated,1);
 await ctx.call('/api/import',{paths:[folders[0]]});assert.equal(ctx.app.snapshot().tasks.find(t=>t.id===a).resolution,'1k');
 assert.equal((await ctx.call('/api/resolution',{all:true,resolution:'8k'})).status,400);
 assert.equal((await ctx.call('/api/resolution',{ids:[a,'missing'],resolution:'2k'})).status,400);
 assert.equal(ctx.app.snapshot().tasks.find(t=>t.id===a).resolution,'1k');
 ctx.setPendingQuery(true);await ctx.call('/api/start',{ids:[a,b]});
 await until(()=>ctx.submits.length===2&&ctx.app.snapshot().jobs.every(j=>j.status==='polling'));
  assert.equal(ctx.submits.find(s=>s.url.includes('nb21-official')).body.resolution,'1k');
  assert.equal(ctx.submits.find(s=>s.url.includes('image-g-2.5')).body.resolution,'4k');
 const changed=await ctx.call('/api/resolution',{all:true,resolution:'2k'});assert.deepEqual(changed.data,{updated:1,skipped:2});
 assert.deepEqual(ctx.app.snapshot().jobs.map(j=>j.resolution).sort(),['1k','4k']);
 ctx.setPendingQuery(false);await until(()=>ctx.app.snapshot().jobs.every(j=>j.status==='completed'));
 await ctx.call('/api/import',{paths:[folders[3]]});assert.equal(ctx.app.snapshot().tasks.find(t=>t.folder===folders[3]).resolution,'2k');
 const reopened=createApp({dataDir:path.join(ctx.dir,'data'),keyResolver:()=> 'shared-test-key'});
 try{
 assert.equal(reopened.snapshot().defaultResolution,'2k');assert.equal(reopened.snapshot().tasks.find(t=>t.id===a).resolution,'1k');
 assert.deepEqual(reopened.snapshot().jobs.map(j=>j.resolution).sort(),['1k','4k']);
 assert.equal(fs.readFileSync(path.join(folders[0],'作图需求.json'),'utf8'),json);
 }finally{await reopened.close();}
});

test('提示词草稿预览不保存、双编辑原子保存、重生成实际发出新提示词且历史快照独立',async t=>{
 const ctx=await setup(t),folder=path.join(ctx.dir,'微调');writeFixture(folder);
 const original=fs.readFileSync(path.join(folder,'作图需求.json'),'utf8');
 await ctx.call('/api/import',{paths:[folder]});const id=ctx.app.snapshot().tasks[0].id;
 const draft='保持@图片1的原视角，参考@图片3，把窗帘改成白色。';
 const preview=await ctx.call('/api/preview-prompt',{id,prompt:draft,modelPrompt:null,modelChoice:'gpt'});
 assert.equal(preview.status,200);assert.match(preview.data.plan.prompt,/把窗帘改成白色/);assert.match(preview.data.plan.prompt,/@图片2/);
 assert.equal(ctx.app.state().tasks[id].override,undefined);assert.doesNotMatch(JSON.stringify(preview.data),/"file":/);
 const final='保持@图片1，按照@图片2的形状，仅修改白色窗帘。';
 assert.equal((await ctx.call('/api/override',{id,prompt:draft,modelPrompt:final,modelChoice:'gpt'})).status,200);
 assert.equal(ctx.app.snapshot().tasks[0].plan.prompt,final);
 assert.equal((await ctx.call('/api/override',{id,prompt:'参考@图片99',modelPrompt:null})).status,400);
 assert.equal(ctx.app.state().tasks[id].override,draft);assert.equal(ctx.app.state().tasks[id].sentPromptOverride,final);
 assert.equal((await ctx.call('/api/override',{id,modelPrompt:42})).status,400);
 ctx.setPendingQuery(true);await ctx.call('/api/start',{ids:[id],modelChoice:'gpt'});
 await until(()=>ctx.submits.length===1&&ctx.app.snapshot().jobs[0].status==='polling');
 assert.equal(ctx.submits[0].body.prompt,final);
 assert.equal((await ctx.call('/api/override',{id,modelPrompt:'新的@图片1'})).status,400);
 ctx.setPendingQuery(false);await until(()=>ctx.app.snapshot().jobs[0].status==='completed');
 const first=ctx.app.snapshot().jobs[0];assert.equal(first.plan.prompt,final);
 await ctx.call('/api/import',{paths:[folder]});assert.equal(ctx.app.state().tasks[id].sentPromptOverride,final);
 const next='保持@图片1，参考@图片3，把窗帘改成米色。';
 await ctx.call('/api/override',{id,prompt:next});assert.equal(ctx.app.snapshot().tasks[0].plan.prompt,final);
 const cleared=await ctx.call('/api/override',{id,modelPrompt:null});assert.equal(cleared.data.plan.hasModelPromptOverride,false);assert.match(cleared.data.plan.prompt,/米色/);
 await ctx.call('/api/start',{ids:[id],modelChoice:'gpt',force:true});await until(()=>ctx.submits.length===2&&ctx.app.snapshot().jobs[0].status==='completed');
 assert.equal(ctx.submits[1].body.prompt,cleared.data.plan.prompt);assert.match(ctx.submits[1].body.prompt,/@图片2/);
 assert.equal(ctx.app.snapshot().jobs.find(j=>j.id===first.id).plan.prompt,final);
 await ctx.call('/api/import',{paths:[folder]});assert.equal(ctx.app.state().tasks[id].override,next);
 const result=ctx.app.snapshot().tasks[0].resultJob;assert.ok(result);assert.doesNotMatch(JSON.stringify(result),/credentialCipher|keyCipher/);
 assert.equal(fs.readFileSync(path.join(folder,'作图需求.json'),'utf8'),original);
 const thumb=await fetch(ctx.url+'/api/result-thumbnail?job='+result.id);assert.equal(thumb.status,200);assert.match(thumb.headers.get('content-type'),/image\/(jpeg|svg\+xml)/);assert.ok((await thumb.arrayBuffer()).byteLength<20000);
 ctx.app.state().jobs.push({...ctx.app.state().jobs.at(-1),id:'new-failed',status:'failed',resultPath:''});assert.equal(ctx.app.snapshot().tasks[0].resultJob.id,result.id);
 const root=await createApp({dataDir:path.join(ctx.dir,'data'),keyResolver:()=> 'shared-test-key'});try{assert.equal(Object.values(root.state().tasks)[0].override,next);}finally{await root.close();}
});

test('结果缩略图拒绝需求文件夹外的路径与不存在结果，不泄露原始文件',async t=>{
 const ctx=await setup(t),folder=path.join(ctx.dir,'安全结果');writeFixture(folder);
 await ctx.call('/api/import',{paths:[folder]});const task=ctx.app.snapshot().tasks[0];fs.mkdirSync(path.join(folder,'AI'),{recursive:true});
 const outside=path.join(ctx.dir,'outside.png');fs.writeFileSync(outside,png());
 ctx.app.state().jobs.push({id:'outside',taskId:task.id,folder,provider:ctx.app.state().providers[0],plan:task.plan,status:'completed',resultPath:outside});
 assert.equal(ctx.app.snapshot().tasks[0].resultJob,null);
 assert.equal((await fetch(ctx.url+'/api/result-thumbnail?job=outside')).status,400);
 assert.equal((await fetch(ctx.url+'/api/result-thumbnail?job=missing')).status,400);
});
test('完整链路：两类任务共享 Key、编号转换、null 自适应、正确文件夹回存、版本保护',async t=>{
  const ctx=await setup(t,true),a=path.join(ctx.dir,'需求A'),b=path.join(ctx.dir,'需求B');
  writeFixture(a);writeFixture(b,{category:'局部重绘-gpt',ratio:'4:5'});
  const original=fs.readFileSync(path.join(a,'作图需求.json'),'utf8');
  for(const provider of ctx.app.state().providers)provider.params={...provider.params,aspectRatio:'1:1',aspect_ratio:'16:9',ratio:'3:4'};
  await ctx.call('/api/import',{paths:[a,b]});
  const tasks=ctx.app.snapshot().tasks;assert.equal(tasks.length,2);
  assert.equal((await ctx.call('/api/start',{ids:tasks.map(t=>t.id)})).data.added,2);
  await until(()=>ctx.app.snapshot().jobs.length===2&&ctx.app.snapshot().jobs.every(j=>j.status==='completed')).catch(error=>{error.message+=' '+JSON.stringify(ctx.app.snapshot().jobs.map(j=>({status:j.status,error:j.error})));throw error;});
  assert.equal(ctx.submits.length,2);
  const nano=ctx.submits.find(r=>r.url==='/openapi/v2/rhart-image-n-nb21-official/image-to-image'),gpt=ctx.submits.find(r=>r.url==='/openapi/v2/rhart-image-g-2.5/sunburst/image-to-image');assert.ok(nano);assert.ok(gpt);
  assert.ok(ctx.submits.every(row=>row.key==='Bearer shared-test-key'));
  assert.ok(ctx.submits.every(row=>row.body.resolution==='2k'));
  assert.ok(ctx.requests.filter(row=>row.url.startsWith('/openapi/v2/')).every(row=>row.key==='Bearer shared-test-key'));
  assert.equal(nano.body.imageUrls.length,2);assert.match(nano.body.prompt,/@图片2/);assert.doesNotMatch(nano.body.prompt,/@图片3/);
  for(const field of ['aspectRatio','aspect_ratio','ratio'])assert.equal(field in nano.body,false);
  assert.equal(gpt.body.aspectRatio,'4:5');assert.equal('ratio' in gpt.body,false);
  assert.ok(fs.existsSync(path.join(a,'AI','T001_01.png')));assert.ok(fs.existsSync(path.join(b,'AI','T001_01.png')));
  assert.equal(fs.readFileSync(path.join(a,'作图需求.json'),'utf8'),original);
  const first=tasks.find(t=>t.folder===a);
  assert.equal((await ctx.call('/api/start',{ids:[first.id]})).data.added,0);
  assert.equal((await ctx.call('/api/start',{ids:[first.id],force:true})).data.added,1);
  await until(()=>ctx.app.snapshot().jobs[0].status==='completed'&&ctx.submits.length===3);
  assert.ok(fs.existsSync(path.join(a,'AI','T001_01.png')));
  assert.equal(fs.existsSync(path.join(a,'AI','T001_02.png')),false);
  assert.equal(path.basename(ctx.app.snapshot().jobs[0].resultPath),'T001_01.png');
  const page=await(await fetch(ctx.url)).text();assert.doesNotMatch(page,/<img\b/);assert.match(page,/app.js/);
  assert.equal((await fetch(ctx.url+'/app.js')).status,200);
  const picked=await ctx.call('/api/pick-folder',{});
  assert.equal(picked.status,200);
  assert.equal(picked.data.path,ctx.dir);
});
test('下载失败只重试下载，不再次提交；远程任务编号持久保存',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'需求');writeFixture(folder);await ctx.call('/api/import',{paths:[folder]});ctx.setDownloadFailure(true);
  await ctx.call('/api/start',{ids:ctx.app.snapshot().tasks.map(t=>t.id)});
  const failed=await until(()=>ctx.app.snapshot().jobs.find(j=>j.status==='failed'));
  assert.ok(failed.remoteId);assert.ok(failed.canResume);assert.equal(ctx.submits.length,1);
  assert.equal((await ctx.call('/api/start',{ids:ctx.app.snapshot().tasks.map(t=>t.id)})).data.added,0);
  ctx.setDownloadFailure(false);await ctx.call('/api/resume-job',{id:failed.id});
  await until(()=>ctx.app.snapshot().jobs[0].status==='completed');assert.equal(ctx.submits.length,1);assert.equal(ctx.queries.length,1);assert.equal(ctx.downloads.length,2);
});
test('提交结果不确定不会自动重发，重复导入也保持该状态',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'需求');writeFixture(folder);await ctx.call('/api/import',{paths:[folder]});ctx.setSubmissionFailure(true);
  const id=ctx.app.snapshot().tasks[0].id;await ctx.call('/api/start',{ids:[id]});
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='uncertain');
  await ctx.call('/api/import',{paths:[folder]});assert.equal(ctx.app.snapshot().tasks[0].status,'uncertain');
  assert.equal((await ctx.call('/api/start',{ids:[id]})).data.added,0);assert.equal(ctx.submits.length,1);
});
test('写入 API 需要本机令牌',async t=>{
  const ctx=await setup(t);const response=await fetch(ctx.url+'/api/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(response.status,403);
});
test('本机 API Key 加密往返且篡改会被拒绝',async t=>{
  const dir=fs.mkdtempSync(path.join(base,'secret-'));t.after(()=>{assert.ok(dir.startsWith(base+path.sep));fs.rmSync(dir,{recursive:true,force:true});});
  const cipher=await secret('runninghub-test-key-only',false,dir);assert.notEqual(cipher,'runninghub-test-key-only');assert.equal(await secret(cipher,true,dir),'runninghub-test-key-only');
  await assert.rejects(secret(cipher.slice(0,-4)+'AAAA',true,dir),/无法解密/);
});
test('仅填写一个账户 Key，空值保留、主动清除，接口与分类保持内置配置',async t=>{
  const ctx=await setup(t,true);
  const original=ctx.app.snapshot(),result=await ctx.call('/api/account',{apiKey:'new-shared-key',baseUrl:'https://example.invalid',providers:[]});
  assert.equal(result.status,200);
  const snapshot=ctx.app.snapshot();
  assert.equal(snapshot.baseUrl,original.baseUrl);
  assert.equal(snapshot.hasKey,true);
  const nano=snapshot.providers.find(p=>p.id==='gemini'),gpt=snapshot.providers.find(p=>p.id==='gpt');
  assert.equal(nano.submitPath,'/openapi/v2/rhart-image-n-g31-flash/image-to-image');
  assert.equal(gpt.submitPath,'/openapi/v2/rhart-image-g-2/image-to-image');
  assert.deepEqual(nano.params,{resolution:'2k'});assert.deepEqual(gpt.params,{resolution:'2k'});
  const nano21=snapshot.providers.find(p=>p.id==='gemini21'),gpt25=snapshot.providers.find(p=>p.id==='gpt25');
  assert.equal(nano21.submitPath,'/openapi/v2/rhart-image-n-nb21-official/image-to-image');
  assert.equal(gpt25.submitPath,'/openapi/v2/rhart-image-g-2.5/sunburst/image-to-image');
  assert.deepEqual(nano21.params,{resolution:'2k',thinkingLevel:'medium'});
  assert.equal(nano21.allowedAspectRatios.length,21);assert.ok(nano21.allowedAspectRatios.includes('16:1'));assert.ok(nano21.allowedAspectRatios.includes('4:5'));
  assert.deepEqual(gpt25.allowedAspectRatios,nano21.allowedAspectRatios);
  assert.equal(snapshot.providers.length,5);
  assert.equal(snapshot.bindings['局部重绘-Gemini'],'gemini21');assert.equal(snapshot.bindings['局部重绘-gpt'],'gpt25');
  assert.equal(await secret(ctx.app.state().keyCipher,true,path.join(ctx.dir,'data')),'new-shared-key');
  for(const provider of ctx.app.state().providers)assert.equal(Object.hasOwn(provider,'keyCipher'),false);
  assert.doesNotMatch(JSON.stringify(snapshot),/new-shared-key|keyCipher|credentialCipher/);
  const cipher=ctx.app.state().keyCipher;
  assert.equal((await ctx.call('/api/account',{apiKey:''})).status,200);
  assert.equal(ctx.app.state().keyCipher,cipher);
  assert.equal(ctx.app.snapshot().hasKey,true);
  assert.equal((await ctx.call('/api/account',{clearKey:true})).status,200);
  assert.equal(ctx.app.snapshot().hasKey,false);
  assert.equal(ctx.app.state().keyCipher,'');
  assert.deepEqual(ctx.app.snapshot().providers,snapshot.providers);
});

test('手选模型覆盖分类，状态预览与实际调用一致且不改原需求文档',async t=>{
  const ctx=await setup(t,true),a=path.join(ctx.dir,'Gemini分类'),b=path.join(ctx.dir,'gpt分类');
  writeFixture(a);writeFixture(b,{category:'局部重绘-gpt'});
  const originals=[a,b].map(folder=>fs.readFileSync(path.join(folder,'作图需求.json'),'utf8'));
  await ctx.call('/api/import',{paths:[a,b]});
  const tasks=ctx.app.snapshot().tasks,first=tasks.find(task=>task.folder===a),second=tasks.find(task=>task.folder===b);
  assert.equal(first.providerId,'gemini21');assert.equal(second.providerId,'gpt25');
  const preview=await ctx.call('/api/state?modelChoice=gpt');
  assert.equal(preview.status,200);assert.ok(preview.data.tasks.every(task=>task.providerId==='gpt'));
  const inverse=await ctx.call('/api/state?modelChoice=gemini');
  assert.equal(inverse.status,200);assert.ok(inverse.data.tasks.every(task=>task.providerId==='gemini'));
  assert.equal((await ctx.call('/api/state?modelChoice=unknown')).status,400);
  assert.equal((await ctx.call('/api/start',{ids:[first.id],modelChoice:'gpt'})).data.added,1);
  assert.equal((await ctx.call('/api/start',{ids:[second.id],modelChoice:'gemini'})).data.added,1);
  await until(()=>ctx.app.snapshot().jobs.length===2&&ctx.app.snapshot().jobs.every(job=>job.status==='completed'));
  assert.equal(ctx.app.state().jobs.find(job=>job.taskId===first.id).provider.id,'gpt');
  assert.equal(ctx.app.state().jobs.find(job=>job.taskId===second.id).provider.id,'gemini');
  assert.deepEqual(new Set(ctx.submits.map(row=>row.url)),new Set(['/openapi/v2/rhart-image-g-2/image-to-image','/openapi/v2/rhart-image-n-g31-flash/image-to-image']));
  assert.ok(ctx.submits.every(row=>row.key==='Bearer shared-test-key'));
  for(const [index,folder] of [a,b].entries())assert.equal(fs.readFileSync(path.join(folder,'作图需求.json'),'utf8'),originals[index]);
});

test('切换到不支持需求比例的模型，在上传前拒绝并提供预览错误',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'超宽比例需求');writeFixture(folder,{ratio:'8:1'});
  await ctx.call('/api/import',{paths:[folder]});const id=ctx.app.snapshot().tasks[0].id;
  const auto=await ctx.call('/api/state?modelChoice=auto');
  assert.equal(auto.data.tasks[0].providerId,'gemini21');assert.deepEqual(auto.data.tasks[0].configErrors,[]);
  const preview=await ctx.call('/api/state?modelChoice=gpt');
  assert.equal(preview.data.tasks[0].providerId,'gpt');assert.ok(preview.data.tasks[0].configErrors.some(error=>/比例/.test(error)));
  const rejected=await ctx.call('/api/start',{ids:[id],modelChoice:'gpt'});
  assert.equal(rejected.data.added,0);assert.ok(rejected.data.skipped.some(error=>/比例/.test(error)));
  assert.equal(ctx.app.snapshot().jobs.length,0);assert.equal(ctx.requests.length,0);
  assert.equal((await ctx.call('/api/start',{ids:[id],modelChoice:'auto'})).data.added,1);
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='completed');
  assert.equal(ctx.submits[0].url,'/openapi/v2/rhart-image-n-nb21-official/image-to-image');
  assert.equal(ctx.submits[0].body.aspectRatio,'8:1');
});

test('自动模式沿用上次批量执行的 Seedream，允许手动改选',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'模型记忆');
  writeFixture(folder);
  await ctx.call('/api/import',{paths:[folder]});
  const {id}=ctx.app.snapshot().tasks[0];
  assert.equal((await ctx.call('/api/start',{ids:[id],modelChoice:'seedream'})).data.added,1);
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='completed');
  assert.equal((await ctx.call('/api/state?modelChoice=auto')).data.tasks[0].providerId,'seedream');
  assert.equal((await ctx.call('/api/resolution',{ids:[id],resolution:'1.5K'})).data.updated,1);
  assert.equal((await ctx.call('/api/start',{ids:[id],force:true})).data.added,1);
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='completed');
  assert.equal(ctx.app.snapshot().jobs[0].providerId,'seedream');
  await ctx.call('/api/task-model',{id,model:'gpt25'});
  assert.equal(ctx.app.snapshot().tasks[0].providerId,'gpt25');
});

test('Seedream V5.5 按比例换算 width/height 且不发 aspectRatio/resolution，无比例时用 resolution',async t=>{
  const ctx=await setup(t),withRatio=path.join(ctx.dir,'SD比例'),noRatio=path.join(ctx.dir,'SD自适应');
  writeFixture(withRatio,{ratio:'4:5'});writeFixture(noRatio);
  await ctx.call('/api/import',{paths:[withRatio,noRatio]});
  const tasks=ctx.app.snapshot().tasks,ratioTask=tasks.find(x=>x.folder===withRatio),autoTask=tasks.find(x=>x.folder===noRatio);
  assert.ok(ctx.app.snapshot().providers.some(p=>p.id==='seedream'));
  assert.equal((await ctx.call('/api/task-model',{id:ratioTask.id,model:'seedream'})).status,200);
  assert.equal((await ctx.call('/api/task-model',{id:autoTask.id,model:'seedream'})).status,200);
  assert.equal(ctx.app.snapshot().tasks.find(x=>x.id===ratioTask.id).resolution,'2K');
  assert.equal((await ctx.call('/api/resolution',{ids:[ratioTask.id],resolution:'1.5K'})).data.updated,1);
  assert.equal((await ctx.call('/api/resolution',{ids:[ratioTask.id],resolution:'8k'})).status,400);
  assert.equal((await ctx.call('/api/start',{ids:[ratioTask.id,autoTask.id]})).data.added,2);
  await until(()=>ctx.app.snapshot().jobs.length===2&&ctx.app.snapshot().jobs.every(j=>j.status==='completed'));
  const seedreams=ctx.submits.filter(r=>r.url==='/openapi/v2/seedream-v5.5/image-to-image');assert.equal(seedreams.length,2);
  const sized=seedreams.find(r=>'width'in r.body),plain=seedreams.find(r=>!('width'in r.body));
  assert.ok(sized,'带比例任务应发 width/height');assert.ok(plain,'无比例任务应发 resolution');
  for(const field of ['aspectRatio','aspect_ratio','ratio'])assert.equal(field in sized.body,false);
  assert.equal('resolution'in sized.body,false,'用宽高时不再发 resolution');
  const ar=sized.body.width/sized.body.height;assert.ok(Math.abs(ar-4/5)<0.02,`宽高原比例接近 4:5，实际 ${ar}`);
  assert.ok(sized.body.width*sized.body.height>=921600&&sized.body.width*sized.body.height<=8294400,'像素乘积在文档区间内');
  assert.equal('width'in plain.body,false);assert.equal('aspectRatio'in plain.body,false);
  for(const row of seedreams){assert.equal(row.body.watermark,'false');assert.equal(row.body.outputFormat,'png');assert.equal(row.body.background,'auto');assert.equal(row.body.optimizePromptMode,'standard');assert.ok(Array.isArray(row.body.imageUrls)&&row.body.imageUrls.length>=1);}
  assert.equal(plain.body.resolution,'2K');assert.equal(sized.body.width%1,0);
});

test('任务级模型覆盖分类绑定与全局选择，执行中禁止修改',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'模型覆盖');
  writeFixture(folder);
  await ctx.call('/api/import',{paths:[folder]});
  const id=ctx.app.snapshot().tasks[0].id;
  assert.equal(ctx.app.snapshot().tasks[0].providerId,'gemini21');
  assert.equal((await ctx.call('/api/task-model',{id,model:'错误的模型'})).status,400);
  assert.equal((await ctx.call('/api/task-model',{id:'missing',model:'gpt'})).status,400);
  assert.equal((await ctx.call('/api/task-model',{id,model:'gpt'})).status,200);
  assert.equal(ctx.app.snapshot().tasks[0].providerId,'gpt');
  assert.equal((await ctx.call('/api/task-model',{id,model:'gpt25'})).status,200);
  assert.equal(ctx.app.snapshot().tasks[0].providerId,'gpt25');
  assert.equal((await ctx.call('/api/task-model',{id,model:'gemini21'})).status,200);
  assert.equal(ctx.app.snapshot().tasks[0].providerId,'gemini21');
  assert.equal((await ctx.call('/api/task-model',{id,model:'gpt'})).status,200);
  assert.equal((await ctx.call('/api/state?modelChoice=gemini')).data.tasks[0].providerId,'gpt');
  ctx.setPendingQuery(true);
  assert.equal((await ctx.call('/api/start',{ids:[id]})).data.added,1);
  await until(()=>ctx.submits.length===1&&ctx.app.snapshot().jobs[0].status==='polling');
  assert.ok(ctx.submits[0].url.includes('image-g-2'));
  assert.equal((await ctx.call('/api/task-model',{id,model:'gemini'})).status,400);
  ctx.setPendingQuery(false);
  await until(()=>ctx.app.snapshot().jobs[0].status==='completed');
});

test('已入队任务保留当时模型与 Key，之后切换和更新 Key 只影响新任务',async t=>{
  const ctx=await setup(t,true),a=path.join(ctx.dir,'先入队'),b=path.join(ctx.dir,'后入队');
  writeFixture(a);writeFixture(b,{category:'局部重绘-gpt'});
  await ctx.call('/api/import',{paths:[a,b]});
  const first=ctx.app.snapshot().tasks.find(task=>task.folder===a),second=ctx.app.snapshot().tasks.find(task=>task.folder===b);
  ctx.app.state().concurrency=0;
  assert.equal((await ctx.call('/api/start',{ids:[first.id],modelChoice:'gpt'})).data.added,1);
  const queued=ctx.app.state().jobs[0],oldCipher=queued.credentialCipher;
  assert.equal(queued.status,'queued');assert.equal(queued.provider.id,'gpt');
  assert.equal(await secret(oldCipher,true,path.join(ctx.dir,'data')),'shared-test-key');
  assert.equal((await ctx.call('/api/account',{apiKey:'updated-shared-key'})).status,200);
  const changedPreview=await ctx.call('/api/state?modelChoice=gemini');
  assert.ok(changedPreview.data.tasks.every(task=>task.providerId==='gemini'));
  assert.equal((await ctx.call('/api/start',{ids:[second.id],modelChoice:'gemini'})).data.added,1);
  assert.equal(queued.provider.id,'gpt');assert.equal(queued.credentialCipher,oldCipher);
  assert.equal(ctx.requests.length,0);
  const later=ctx.app.state().jobs.find(job=>job.taskId===second.id);
  assert.equal(later.provider.id,'gemini');assert.equal(await secret(later.credentialCipher,true,path.join(ctx.dir,'data')),'updated-shared-key');
  assert.doesNotMatch(JSON.stringify(ctx.app.snapshot()),/shared-test-key|updated-shared-key|keyCipher|credentialCipher/);
  ctx.app.state().concurrency=2;
  assert.equal((await ctx.call('/api/pause',{paused:false})).status,200);
  await until(()=>ctx.app.snapshot().jobs.every(job=>job.status==='completed'));
  assert.equal(ctx.submits.length,2);
  const originalSubmit=ctx.submits.find(row=>row.url==='/openapi/v2/rhart-image-g-2/image-to-image');
  const laterSubmit=ctx.submits.find(row=>row.url==='/openapi/v2/rhart-image-n-g31-flash/image-to-image');
  assert.equal(originalSubmit.key,'Bearer shared-test-key');assert.equal(laterSubmit.key,'Bearer updated-shared-key');
  const queryRequests=ctx.requests.filter(row=>row.url==='/openapi/v2/query');
  assert.equal(queryRequests.find(row=>JSON.parse(row.raw).taskId===String(ctx.submits.indexOf(originalSubmit)+1)).key,'Bearer shared-test-key');
  assert.equal(queryRequests.find(row=>JSON.parse(row.raw).taskId===String(ctx.submits.indexOf(laterSubmit)+1)).key,'Bearer updated-shared-key');
});

test('任务级输出比例覆盖需求，自适应与跟随可恢复，执行中禁改且重导入保留',async t=>{
  const ctx=await setup(t),folder=path.join(ctx.dir,'比例');writeFixture(folder,{ratio:'16:9'});
  await ctx.call('/api/import',{paths:[folder]});const id=ctx.app.snapshot().tasks[0].id;
  assert.equal(ctx.app.snapshot().tasks[0].plan.ratio,'16:9');
  assert.equal((await ctx.call('/api/task-ratio',{id,ratio:'21:9'})).status,200);
  let task=ctx.app.snapshot().tasks[0];
  assert.equal(task.ratioChoice,'21:9');assert.equal(task.plan.ratio,'21:9');assert.match(task.plan.prompt,/输出图片比例：21:9/);
  await ctx.call('/api/task-ratio',{id,ratio:'adaptive'});
  task=ctx.app.snapshot().tasks[0];assert.equal(task.plan.ratio,null);assert.doesNotMatch(task.plan.prompt,/输出图片比例/);
  assert.equal((await ctx.call('/api/task-ratio',{id,ratio:'abc'})).status,400);
  assert.equal((await ctx.call('/api/task-ratio',{id:'missing',ratio:'1:1'})).status,400);
  await ctx.call('/api/task-ratio',{id,ratio:'auto'});
  assert.equal(ctx.app.snapshot().tasks[0].plan.ratio,'16:9');
  await ctx.call('/api/task-ratio',{id,ratio:'2:1'});
  await ctx.call('/api/start',{ids:[id]});
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='completed');
  assert.equal(ctx.submits[0].body.aspectRatio,'2:1');
  await ctx.call('/api/import',{paths:[folder]});
  assert.equal(ctx.app.state().tasks[id].ratioChoice,'2:1');
  await ctx.call('/api/task-ratio',{id,ratio:'16:1'});
  await ctx.call('/api/task-model',{id,model:'gpt'});
  task=ctx.app.snapshot().tasks[0];
  assert.ok(task.configErrors.some(e=>/比例/.test(e)));
  await ctx.call('/api/task-model',{id,model:'gemini21'});
  ctx.setPendingQuery(true);
  await ctx.call('/api/start',{ids:[id],force:true});
  await until(()=>ctx.app.snapshot().jobs[0]?.status==='polling');
  assert.equal((await ctx.call('/api/task-ratio',{id,ratio:'1:1'})).status,400);
  ctx.setPendingQuery(false);
  await until(()=>ctx.app.snapshot().jobs[0].status==='completed');
});
