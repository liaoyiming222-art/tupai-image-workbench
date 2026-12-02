export const RESOLUTIONS=['1k','2k','4k'];
export const DEFAULT_RESOLUTION='2k';
export function withResolution(provider,task,defaultResolution=DEFAULT_RESOLUTION){
  if(!provider)return provider;
  return {...provider,params:{...provider.params,resolution:task.resolution||defaultResolution}};
}
export function setTaskResolutions(tasks,jobs,body){
  if(!RESOLUTIONS.includes(body.resolution))throw Error('清晰度只能选择 1K、2K 或 4K');
  if(body.all!==undefined&&typeof body.all!=='boolean')throw Error('批量设置标记必须为布尔值');
  if(!body.all&&(!Array.isArray(body.ids)||!body.ids.length||body.ids.some(id=>typeof id!=='string')))throw Error('请选择需要修改清晰度的任务');
  const ids=new Set(body.all?tasks.map(t=>t.id):body.ids);
  if([...ids].some(id=>!tasks.some(t=>t.id===id)))throw Error('任务不存在，请刷新列表');
  const blocked=new Set(jobs.filter(j=>['queued','optimizing','uploading','submitting','polling','saving'].includes(j.status)).map(j=>j.taskId));
  let updated=0,skipped=0;
  for(const task of tasks)if(ids.has(task.id)){
    if(blocked.has(task.id)){skipped++;continue;}
    task.resolution=body.resolution;updated++;
  }
  return {updated,skipped};
}
