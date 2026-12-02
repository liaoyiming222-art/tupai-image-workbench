const validDate=value=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const date=new Date(value+'T00:00:00Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;};
const day=value=>new Date(value).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
const demandCategories=['材质替换','场景生成','产品替换','人物替换','局部重绘（尺寸、样式调整）','图片：卖点生成对应图片','排版','白底图生成','其他生成类'];
const demandSuffixAliases=new Map([
  ['局部重绘（尺寸、样式调整）',['局部重绘']],
  ['图片：卖点生成对应图片',['卖点生成对应图片','卖点生成']]
]);
function matchesDemandCategory(folder,category){
  if(!demandCategories.includes(category))return false;
  const name=String(folder||'').split(/[\\/]/).filter(Boolean).at(-1)?.normalize('NFKC').trim();
  return [category,...(demandSuffixAliases.get(category)||[])].some(value=>{
    const suffix=value.normalize('NFKC');
    return name===suffix||['_','-',' '].some(separator=>name?.endsWith(separator+suffix));
  });
}
export function filterJobs(jobs,batches,params){
  const from=params.get('from'),to=params.get('to'),model=params.get('model'),q=(params.get('q')||'').toLowerCase(),batch=params.get('batch'),category=params.get('category'),demandCategory=params.get('demandCategory');
  if((from&&!validDate(from))||(to&&!validDate(to))||(from&&to&&from>to))throw new Error('请选择有效时间范围，开始日期不能晚于结束日期');
  return jobs.filter(j=>{
    const date=day(j.createdAt);
    return (!from||date>=from)&&(!to||date<=to)&&(!model||j.provider.id===model)
      &&(!category||j.category===category)&&(!demandCategory||matchesDemandCategory(j.folder,demandCategory))
      &&(!batch||(j.batchId?j.batchId===batch:batches.find(b=>b.id===batch)?.taskIds.includes(j.taskId)))
      &&(!q||[j.taskNumber,j.folder,j.remoteId].join(' ').toLowerCase().includes(q));
  });
}
export function reportJobs(jobs,batches,params){const filtered=filterJobs(jobs,batches,params),counts={all:filtered.length,live:0,completed:0,failed:0,uncertain:0};for(const j of filtered){if(['queued','optimizing','uploading','submitting','polling','saving'].includes(j.status))counts.live++;else if(j.status in counts)counts[j.status]++;}const status=params.get('status'),rows=filtered.filter(j=>!status||(status==='live'?['queued','optimizing','uploading','submitting','polling','saving'].includes(j.status):j.status===status)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),pages=Math.max(1,Math.ceil(rows.length/50)),page=Math.min(pages,Math.max(1,Number(params.get('page'))||1));return{jobs:rows.slice((page-1)*50,page*50),counts,total:rows.length,page,pages,demandCategories};}
const saved=j=>j.savedCount??(j.resultPath?1:0);
const folderKey=value=>{if(typeof value!=='string'||!value.trim())return '';const windows=/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(value);return windows?value.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():value.replace(/\/+$/,'')||'/';};
function metrics(jobs){const done=jobs.filter(j=>j.status==='completed').length,failed=jobs.filter(j=>j.status==='failed').length;return{folders:new Set(jobs.map(j=>folderKey(j.folder)).filter(Boolean)).size,images:jobs.reduce((n,j)=>n+saved(j),0),submissions:jobs.reduce((n,j)=>n+(j.submissionCount??(j.remoteId||j.output?1:0)),0),successRate:done+failed?Math.round(done*100/(done+failed)):null};}
export function dashboard(jobs,params,minutes){const selected=filterJobs(jobs,[],params),models=[...new Set(selected.map(j=>j.provider.id))].map(id=>({id,name:selected.find(j=>j.provider.id===id).provider.name,...metrics(selected.filter(j=>j.provider.id===id))}));const monthly=new Map();const today=day(Date.now());for(let i=11;i>=0;i--){const d=new Date(Date.UTC(Number(today.slice(0,4)),Number(today.slice(5,7))-1-i,1,4));monthly.set(day(d).slice(0,7),0);}for(const j of jobs){const month=day(j.createdAt).slice(0,7);if(monthly.has(month))monthly.set(month,monthly.get(month)+saved(j));}const trend=new Map();for(const j of selected){const d=day(j.createdAt);trend.set(d,(trend.get(d)||0)+saved(j));}return{...metrics(selected),minutes,models,trend:[...trend].sort(([a],[b])=>a.localeCompare(b)),months:[...monthly].map(([month,images])=>({month,images,minutes:images*minutes})),estimatedHistory:selected.some(j=>j.submissionCount===undefined)};}
