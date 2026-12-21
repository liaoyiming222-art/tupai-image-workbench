import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createApp} from '../server.mjs';
import {canvasModel,cliEnvironment,cliStderrDetail} from '../lib/rhtv.mjs';
import {png} from '../scripts/fixtures.mjs';

test('画布交接绑定成品版本，重启后查询原上传并复用画布', async t => {
  fs.mkdirSync('test-output',{recursive:true});
  const dir=fs.mkdtempSync(path.resolve('test-output/rhtv-'));
  const dataDir=path.join(dir,'data');
  fs.mkdirSync(dataDir);
  const image=png();
  const hash=createHash('sha256').update(image).digest('hex');
  const mapping=Array.from({length:3},(_,i)=>{
    const local='图片'+(i+1), file=path.join(dir,local+'.png');
    fs.writeFileSync(file,image);
    return {file,local,global:local};
  });
  const job={id:'version-one',taskId:'task',status:'completed',taskNumber:'T001',folder:dir,provider:{},
    plan:{mapping,prompt:'保留@图片1，参考@图片2和@图片3'},
    inputHashes:mapping.map(({local})=>({local,hash}))};
  const other={...job,id:'version-two',plan:{...job.plan,prompt:'另一版本提示词'}};
  const next={...job,id:'folder-task-two',taskId:'task-two',taskNumber:'T002',resultPath:path.join(dir,'T002.png')};
  const distinctFolder=path.join(dataDir,path.basename(dir));
  fs.mkdirSync(distinctFolder);
  const distinct={...next,id:'other-folder',taskId:'task-three',folder:distinctFolder,taskNumber:'T003',
    plan:{...next.plan,mapping:mapping.map(row=>{
      const file=path.join(distinctFolder,path.basename(row.file));
      fs.writeFileSync(file,image);
      return {...row,file};
    })}};
  fs.writeFileSync(path.join(dataDir,'state.json'),JSON.stringify({jobs:[job,other,next,distinct]}));
  const inputs=['node_first','node_second','node_third'];
  const calls=[];
  let interrupted;
  let projects=0;
  let releaseProject;
  const projectGate=new Promise(resolve=>{releaseProject=resolve;});
  const cli=async args=>{
    calls.push(args);
    switch(args.slice(0,2).join(' ')){
      case 'account --json': return {data:{site:'cn',actor:{userId:'42'}}};
      case 'model get': return {available:true,schema:{properties:{imageUrls:{maxNum:16},prompt:{}}}};
      case 'project create':
        await projectGate;
        return {status:'CREATED',projectUuid:String(12345+projects++)};
      case 'operation get':
        assert.equal(args.at(-1),interrupted);
        return {status:'ATTACHED',nodeKey:inputs[1]};
      case 'node create': return {status:'APPLIED',nodeKey:'node_target'};
      case 'node list': return {items:[]};
      case 'group create': return {status:'APPLIED'};
      case 'node connect':
        assert.deepEqual(args.filter(arg=>arg.startsWith('id:')).slice(1),inputs.map(id=>'id:'+id));
        return {status:'APPLIED'};
      case 'node update': return {status:'APPLIED'};
      case 'node get': return {data:{status:'idle',model:{modelCode:canvasModel},
        params:{prompt:calls.findLast(args=>args[1]==='update').find(arg=>arg.startsWith('--prompt=')).slice(9)},
        inputs:inputs.map(sourceNodeKey=>({sourceNodeKey}))}};
      default:
        assert.equal(args[0],'upload');
        if(args[1].startsWith('02')&&!interrupted){
          interrupted=args.at(-1);
          throw Error('上传连接中断');
        }
        return {status:'ATTACHED',nodeKey:inputs[Number(args[1].slice(0,2))-1]};
    }
  };
  let app;
  t.after(async()=>{if(app)await app.close();fs.rmSync(dir,{recursive:true,force:true});});
  const start=async()=>{
    app=createApp({dataDir,rhtv:cli});
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  };
  const call=(version,post=false,options={})=>fetch('http://127.0.0.1:'+app.server.address().port+'/api/rhtv'+
    (post?'':'?job='+version),post?{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':app.snapshot().token},
      body:JSON.stringify({jobId:version,...options})}:undefined).then(r=>r.json());
  const waitFor=async (status,version=job.id)=>{
    let data;
    for(let attempt=0;attempt<100;attempt++){
      data=await call(version);
      if(data.status===status)return data;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('交接未达到 '+status+' '+JSON.stringify(data));
  };
  await start();
  const opened=await call(other.id);
  assert.equal(opened.prompt,other.plan.prompt);
  assert.equal(opened.account.status,'ok');
  assert.deepEqual(calls.map(args=>args.slice(0,2).join(' ')),['account --json']);
  for(const result of await Promise.all([call(job.id,true),call(job.id,true)])){
    assert.equal(result.status,'running',JSON.stringify(result));
  }
  releaseProject();
  assert.match((await waitFor('paused')).error,/连接中断/);
  await app.close();
  app=null;
  await start();
  assert.equal((await call(job.id)).uploaded,1);
  await call(job.id,true);
  assert.equal((await waitFor('ready')).url,'https://rhtv.runninghub.cn/projects/canvas/12345');
  assert.equal((await call(job.id,true)).status,'ready');
  assert.equal((await call(other.id)).status,'new');
  assert.equal(calls.filter(args=>args[0]==='project').length,1);
  assert.equal(calls.filter(args=>args[0]==='upload').length,3);
  const batch=(await call(job.id)).batch;
  assert.equal(batch.count,1);
  assert.equal(batch.materials,3);
  assert.match((await call(job.id,true,{scope:'folder',selection:'stale'})).error,/已变化/);
  await call(job.id,true,{scope:'folder',selection:batch.selection});
  const added=await waitFor('ready',next.id);
  assert.equal(added.url,(await call(job.id)).url);
  assert.equal(projects,1);
  assert.equal(calls.filter(args=>args[0]==='group').length,2);
  await call(other.id,true);
  assert.equal((await waitFor('ready',other.id)).url,added.url);
  assert.equal(projects,1);
  assert.equal(calls.filter(args=>args[0]==='group').length,3);
  await call(distinct.id,true);
  assert.notEqual((await waitFor('ready',distinct.id)).url,added.url);
  assert.equal(projects,2);
  assert.ok(!calls.some(args=>args.includes('run')));
});

test('调用 rhTV CLI 前清掉会触发启动器拒绝的环境变量', () => {
  const env=cliEnvironment({PATH:'C:\\Windows',NODE_OPTIONS:'--require x',NODE_PATH:'y',NODE_DEBUG:'z',NODE_DEBUG_NATIVE:'w',NODE_TLS_REJECT_UNAUTHORIZED:'0',KEEP:'1'});
  assert.deepEqual(env,{PATH:'C:\\Windows',KEEP:'1'});
});

test('rhTV 子进程不继承 PowerShell 7 模块路径，保留图派原环境', () => {
  const source=Object.freeze({PSModulePath:'pwsh7',PSMODULEPATH:'pwsh7',Node_Options:'x',SystemRoot:'C:\\Windows'});
  assert.deepEqual(cliEnvironment(source),{SystemRoot:source.SystemRoot});
});

test('CLI 失败时错误里透出首行 stderr', () => {
  assert.equal(cliStderrDetail('\u001b[31m\r\n  INSTALLED_RELEASE_CHANGED: boom  \r\n第二行'),'INSTALLED_RELEASE_CHANGED: boom');
  assert.equal(cliStderrDetail(''),'');
  assert.equal(cliStderrDetail('x'.repeat(300)).length,201);
});

test('画布面板预检把 CLI 故障显示为账号状态', async t => {
  fs.mkdirSync('test-output',{recursive:true});
  const dir=fs.mkdtempSync(path.resolve('test-output/rhtv-preflight-'));
  const dataDir=path.join(dir,'data');
  fs.mkdirSync(dataDir);
  const job={id:'preflight-job',taskId:'task',status:'completed',taskNumber:'T001',folder:dir,provider:{},
    plan:{mapping:[{file:path.join(dir,'a.png'),local:'图片1',global:'图片1'}],prompt:'保留@图片1'}};
  fs.writeFileSync(path.join(dataDir,'state.json'),JSON.stringify({jobs:[job]}));
  const app=createApp({dataDir,rhtv:async()=>{throw Error('rhTV CLI 启动校验失败：CLI 原始输出：INSTALLED_RELEASE_CHANGED: boom');}});
  t.after(async()=>{await app.close();fs.rmSync(dir,{recursive:true,force:true});});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const data=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/rhtv?job='+job.id).then(r=>r.json());
  assert.equal(data.account.status,'error');
  assert.match(data.account.message,/INSTALLED_RELEASE_CHANGED/);
});
