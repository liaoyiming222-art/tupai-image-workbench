import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildPicker,thumbnail} from './folder-picker.mjs';
import {contained,imageType} from './core.mjs';
const exec=promisify(execFile);
const IMAGE_EXT=new Set(['.jpg','.jpeg','.png','.webp']);
const cleanPath=value=>String(value??'').trim().replace(/^"(.*)"$/,'$1');

// 路径枚举：文件直取（L1）或文件夹列图（L2）；只读，不改动源。
export function enumerateCandidates(paths,{maxFiles=400}={}){
  const candidates=[],warnings=[];let skipped=0;const seen=new Set();
  for(const raw of Array.isArray(paths)?paths:[paths]){
    const p=cleanPath(raw);if(!p)continue;
    let stat;try{stat=fs.statSync(p);}catch{warnings.push(`${p}：路径不存在或无法读取`);continue;}
    const files=[];
    if(stat.isFile()){
      if(IMAGE_EXT.has(path.extname(p).toLowerCase()))files.push(p);else skipped++;
    }else if(stat.isDirectory()){
      let entries;try{entries=fs.readdirSync(p,{withFileTypes:true});}catch(e){warnings.push(`${p}：${e.message}`);continue;}
      entries.sort((a,b)=>a.name.localeCompare(b.name,'zh',{numeric:true}));
      for(const entry of entries){
        if(!entry.isFile())continue;
        if(IMAGE_EXT.has(path.extname(entry.name).toLowerCase()))files.push(path.join(p,entry.name));else skipped++;
      }
    }else continue;
    for(const file of files){
      const key=process.platform==='win32'?file.toLowerCase():file;
      if(seen.has(key))continue;seen.add(key);
      if(candidates.length>=maxFiles){warnings.push(`候选超过 ${maxFiles} 个，已截断`);break;}
      const st=fs.statSync(file);
      candidates.push({file,name:path.basename(file),size:st.size,mtimeMs:st.mtimeMs});
    }
  }
  return {candidates,warnings,skipped};
}

// 哈希缓存：size+mtime 变化即失效；串行解码避免内存峰值（与缩略图同一约定）。
let cache=null,cacheFile='';
const pending=new Map();let tail=Promise.resolve();
function loadCache(dataDir){
  cacheFile=path.join(dataDir,'image-search-cache.json');
  try{cache=JSON.parse(fs.readFileSync(cacheFile,'utf8'));}catch{cache={};}
}
function saveCache(){
  try{fs.mkdirSync(path.dirname(cacheFile),{recursive:true});fs.writeFileSync(cacheFile,JSON.stringify(cache));}catch{}
}
export async function hashImage(file,dataDir){
  if(!cache)loadCache(dataDir);
  const stat=fs.statSync(file);
  const id=crypto.createHash('sha256').update(file+':'+stat.size+':'+stat.mtimeMs).digest('hex');
  if(cache[id])return cache[id];
  if(pending.has(id))return pending.get(id);
  const work=tail.catch(()=>{}).then(async()=>{
    const binary=await buildPicker();
    const {stdout}=await exec(binary,['--phash',file],{windowsHide:true,timeout:60000,encoding:'utf8',maxBuffer:1024*1024});
    const hashes=JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
    cache[id]=hashes;saveCache();return hashes;
  }).finally(()=>pending.delete(id));
  tail=work;pending.set(id,work);return work;
}
export function distances(a,b){
  const hamming=(x,y)=>{let v=BigInt('0x'+x)^BigInt('0x'+y),n=0;while(v){n+=Number(v&1n);v>>=1n;}return n;};
  return {phash4:hamming(a.phash4,b.phash4),phash8:hamming(a.phash8,b.phash8),dhash:hamming(a.dhash,b.dhash)};
}

// 检索：查询图 + 候选路径 → 汉明距离排序 + 顶部缩略图（dataURL）。灰区不自动判定，交调用方裁决。
export async function search({query,paths,topN=10,dataDir}){
  const q=cleanPath(query);
  if(!q||!fs.existsSync(q))throw new Error('查询图不存在');
  const queryHashes=await hashImage(q,dataDir);
  const {candidates,warnings,skipped}=enumerateCandidates(paths);
  const rows=[];
  for(const candidate of candidates){
    try{
      const hashes=await hashImage(candidate.file,dataDir);
      rows.push({...candidate,distances:distances(queryHashes,hashes)});
    }catch(e){warnings.push(`${candidate.name}：${e.message}`);}
  }
  rows.sort((a,b)=>a.distances.phash4-b.distances.phash4||a.distances.phash8-b.distances.phash8||a.distances.dhash-b.distances.dhash||a.name.localeCompare(b.name,'zh',{numeric:true}));
  const results=rows.slice(0,topN);
  for(const row of results){
    try{const small=await thumbnail(row.file,dataDir);row.thumbnail='data:image/jpeg;base64,'+fs.readFileSync(small).toString('base64');}
    catch{row.thumbnail='';}
  }
  return {query:{file:q,...queryHashes},results,scanned:candidates.length,skipped,warnings};
}

// 落盘：选定源图 → 转 jpg（≤2048、q85、EXIF 摆正）写入需求文件夹 原图/图片N.jpg；不覆盖、越界校验。
export async function fetchOriginal({folder,source,as,dataDir}){
  const root=fs.realpathSync(cleanPath(folder));
  if(!fs.existsSync(path.join(root,'作图需求.json')))throw new Error('目标不是需求文件夹（缺少作图需求.json）');
  const src=cleanPath(source);
  if(!fs.existsSync(src))throw new Error('源图不存在');
  const fd=fs.openSync(src,'r');const header=Buffer.alloc(32);
  try{fs.readSync(fd,header,0,32,0);imageType(header);}finally{fs.closeSync(fd);}
  const imageDir=path.join(root,'原图');
  fs.mkdirSync(imageDir,{recursive:true});
  if(!contained(root,fs.realpathSync(imageDir)))throw new Error('原图目录不能指向需求文件夹外部');
  const existing=new Set(fs.readdirSync(imageDir).map(f=>path.parse(f).name));
  let asset=as;
  if(asset!==undefined&&asset!==null){
    if(typeof asset!=='string'||!/^图片[1-9]\d*$/.test(asset))throw new Error('编号格式不正确，应为 图片N');
  }else{
    let n=1;while(existing.has('图片'+n))n++;
    asset='图片'+n;
  }
  if(existing.has(asset))throw new Error(`${asset} 已存在，不覆盖`);
  const target=path.join(imageDir,asset+'.jpg');
  const binary=await buildPicker();
  const {stdout}=await exec(binary,['--tojpg',src,target,'2048','85'],{windowsHide:true,timeout:120000,encoding:'utf8',maxBuffer:1024*1024});
  const info=JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
  return {file:target,asset,...info};
}