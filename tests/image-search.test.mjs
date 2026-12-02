import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {createApp} from '../server.mjs';
import {writeFixture,png} from '../scripts/fixtures.mjs';
const base=path.resolve('test-output');fs.mkdirSync(base,{recursive:true});

// 带纹理的 PNG（竖纹/横纹），纯色图在感知哈希下不可区分，排序测试需要结构差异。
function patternPng(kind,width=64,height=64){
  function crc(bytes){let n=0xffffffff;for(const b of bytes){n^=b;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;}
  function chunk(type,data){const t=Buffer.from(type),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([len,t,data,sum]);}
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;
  const pixels=Buffer.alloc((width*3+1)*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const on=kind==='vertical'?(x%8<4):kind==='horizontal'?(y%8<4):true;
    const v=on?40:210;const i=y*(width*3+1)+1+x*3;
    pixels[i]=v;pixels[i+1]=v;pixels[i+2]=v;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
async function setup(t){
  const dir=fs.mkdtempSync(path.join(base,'image-search-'));
  const app=createApp({dataDir:path.join(dir,'data'),keyResolver:()=>'shared-test-key'});
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  const url=`http://127.0.0.1:${app.server.address().port}`;
  const call=async(route,body)=>{const state=app.snapshot();const response=await fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':state.token},body:JSON.stringify(body)});return{status:response.status,data:await response.json()};};
  t.after(async()=>{await app.close();assert.ok(dir.startsWith(base+path.sep));fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,app,url,call};
}

test('image-search：鉴权、同图置顶距离0、异图距离>0、L1文件直取、坏路径告警、缩略图与缓存',async t=>{
  const ctx=await setup(t);
  const query=path.join(ctx.dir,'query.png');fs.writeFileSync(query,patternPng('vertical'));
  const candDir=path.join(ctx.dir,'candidates');fs.mkdirSync(candDir);
  fs.writeFileSync(path.join(candDir,'same.png'),patternPng('vertical'));
  fs.writeFileSync(path.join(candDir,'other.png'),patternPng('horizontal'));
  fs.writeFileSync(path.join(candDir,'notes.txt'),'not an image');
  const noToken=await fetch(ctx.url+'/api/image-search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query,paths:[candDir]})});
  assert.equal(noToken.status,403);
  const res=await ctx.call('/api/image-search',{query,paths:[candDir,path.join(ctx.dir,'missing-dir')]});
  assert.equal(res.status,200);
  assert.equal(res.data.scanned,2);assert.equal(res.data.skipped,1);
  assert.ok(res.data.warnings.some(w=>w.includes('missing-dir')));
  assert.equal(res.data.results[0].name,'same.png');
  assert.deepEqual(res.data.results[0].distances,{phash4:0,phash8:0,dhash:0});
  assert.ok(res.data.results[1].distances.phash8>0);
  assert.match(res.data.results[0].thumbnail,/^data:image\/jpeg;base64,/);
  assert.ok(fs.existsSync(path.join(ctx.dir,'data','image-search-cache.json')));
  const again=await ctx.call('/api/image-search',{query,paths:[candDir]});
  assert.deepEqual(again.data.results[0].distances,res.data.results[0].distances);
  const l1=await ctx.call('/api/image-search',{query,paths:[path.join(candDir,'same.png')]});
  assert.equal(l1.status,200);assert.equal(l1.data.scanned,1);
  assert.deepEqual(l1.data.results[0].distances,{phash4:0,phash8:0,dhash:0});
  assert.equal((await ctx.call('/api/image-search',{query,paths:[]})).status,400);
  assert.equal((await ctx.call('/api/image-search',{query:path.join(ctx.dir,'nope.png'),paths:[candDir]})).status,400);
});

test('fetch-original：自动编号跳过已用、转jpg不覆盖、编号与越界校验、非需求文件夹拒绝',async t=>{
  const ctx=await setup(t);
  const folder=path.join(ctx.dir,'需求');writeFixture(folder);
  const jsonBefore=fs.readFileSync(path.join(folder,'作图需求.json'),'utf8');
  const source=path.join(ctx.dir,'source.png');fs.writeFileSync(source,png(203,184,145,3000,2000));
  const first=await ctx.call('/api/fetch-original',{folder,source});
  assert.equal(first.status,200);
  assert.equal(first.data.asset,'图片2');
  assert.equal(path.basename(first.data.file),'图片2.jpg');
  assert.ok(first.data.width<=2048&&first.data.height<=2048);
  const bytes=fs.readFileSync(first.data.file);
  assert.equal(bytes[0],0xff);assert.equal(bytes[1],0xd8);assert.equal(bytes[2],0xff);
  const second=await ctx.call('/api/fetch-original',{folder,source});
  assert.equal(second.data.asset,'图片4');
  assert.equal((await ctx.call('/api/fetch-original',{folder,source,as:'图片1'})).status,400);
  assert.equal((await ctx.call('/api/fetch-original',{folder,source,as:'../evil'})).status,400);
  assert.equal((await ctx.call('/api/fetch-original',{folder,source,as:'图片9'})).status,200);
  const plain=path.join(ctx.dir,'plain');fs.mkdirSync(plain);
  assert.equal((await ctx.call('/api/fetch-original',{folder:plain,source})).status,400);
  const txt=path.join(ctx.dir,'not-image.txt');fs.writeFileSync(txt,'hello');
  assert.equal((await ctx.call('/api/fetch-original',{folder,source:txt})).status,400);
  assert.equal(fs.readFileSync(path.join(folder,'作图需求.json'),'utf8'),jsonBefore);
  assert.ok(fs.existsSync(path.join(folder,'原图','图片1.png')));
});