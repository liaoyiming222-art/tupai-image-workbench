const defaultCategories=['场景生成','产品替换','材质替换','换颜色','局部重绘','扩图'];
const normalized=value=>String(value).replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const basename=value=>String(value).split(/[\\/]/).pop();
const inRange=(value,params)=>{if(!value)return !params.get('from')&&!params.get('to');const day=new Date(value).toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});return (!params.get('from')||day>=params.get('from'))&&(!params.get('to')||day<=params.get('to'));};
export function latestResults(jobs){
  const results=new Map();
  for(const job of jobs){
    if(job.status!=='completed'||!job.resultPath)continue;
    const previous=results.get(job.taskId);
    if(!previous||(job.savedAt||job.updatedAt||job.createdAt)>=(previous.savedAt||previous.updatedAt||previous.createdAt))results.set(job.taskId,job);
  }
  return results;
}
export function qualityReport(tasks,jobs,settings,params,available){
  const categories=(settings.categories||defaultCategories).slice().sort((a,b)=>b.length-a.length);
  const totals=()=>({total:0,usable:0,unusable:0,verify:0,unreviewed:0,missing:0});
  const groups=new Map(),folders=new Map(),results=latestResults(jobs);
  const activeFolders=new Set(jobs.filter(j=>inRange(j.createdAt,params)).map(j=>normalized(j.folder)));
  for(const task of tasks){if(inRange(task.importedAt||task.createdAt,params))activeFolders.add(normalized(task.folder));}
  for(const task of tasks){
    const key=normalized(task.folder);
    if(!activeFolders.has(key))continue;
    const name=basename(task.folder),category=categories.find(c=>['_','-',' '].some(sep=>name.endsWith(sep+c))||name===c)||'未分类';
    if(!groups.has(category))groups.set(category,{name:category,...totals(),folders:[]});
    const group=groups.get(category);
    if(!folders.has(key)){const row={name,folder:task.folder,...totals()};folders.set(key,row);group.folders.push(row);}
    const result=results.get(task.id),review=settings.reviews?.[task.id];
    const status=!result||!available(result)?'missing':review?.jobId===result.id?review.status:'unreviewed';
    for(const row of [group,folders.get(key)]){row.total++;row[status]++;}
  }
  return [...groups.values()];
}
export function preparationReport(prep,params){
  const events=Object.values(prep.events||{}).filter(e=>inRange(e.at,params));
  return {folders:events.filter(e=>e.kind==='folder').length,images:events.filter(e=>e.kind==='image').length,folderMinutes:prep.folderMinutes??0,imageMinutes:prep.imageMinutes??0,categories:prep.categories||defaultCategories};
}
