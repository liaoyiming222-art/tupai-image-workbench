export const RESOLUTIONS=['1k','2k','4k'];
export const DEFAULT_RESOLUTION='2k';
export function taskProvider(task,providers,bindings,choice,lastJob){
  const explicit=task.modelChoice||(choice!=='auto'&&choice);
  const previous=lastJob?.provider?.id;
  const id=explicit||(previous&&providers.some(p=>p.id===previous)?previous:bindings[task.data?.处理分类]);
  return providers.find(p=>p.id===id);
}
export function providerResolutions(provider){return provider?.resolutionValues?.length?provider.resolutionValues:RESOLUTIONS;}
export function normalizeResolution(provider,resolution,fallback=DEFAULT_RESOLUTION){
  if(!provider)return resolution||fallback;
  const values=provider.resolutionValues;
  if(!values||!values.length)return resolution||fallback;
  if(values.includes(resolution))return resolution;
  if(provider.resolutionMap&&provider.resolutionMap[resolution])return provider.resolutionMap[resolution];
  if(provider.resolutionMap&&provider.resolutionMap[fallback])return provider.resolutionMap[fallback];
  return provider.defaultResolution||values[values.length-1];
}
export function withResolution(provider,task,defaultResolution=DEFAULT_RESOLUTION){
  if(!provider)return provider;
  return {...provider,params:{...provider.params,resolution:normalizeResolution(provider,task.resolution,defaultResolution)}};
}
export function setTaskResolutions(tasks,jobs,body,providers=[],bindings={}){
  if(body.all!==undefined&&typeof body.all!=='boolean')throw Error('批量设置标记必须为布尔值');
  if(!body.all&&(!Array.isArray(body.ids)||!body.ids.length||body.ids.some(id=>typeof id!=='string')))throw Error('请选择需要修改清晰度的任务');
  if(typeof body.resolution!=='string'||!body.resolution)throw Error('清晰度只能选择 1K、2K 或 4K');
  if(!RESOLUTIONS.includes(body.resolution)&&!providers.some(p=>providerResolutions(p).includes(body.resolution)))throw Error('清晰度只能选择 1K、2K 或 4K');
  const ids=new Set(body.all?tasks.map(t=>t.id):body.ids);
  if([...ids].some(id=>!tasks.some(t=>t.id===id)))throw Error('任务不存在，请刷新列表');
  const blocked=new Set(jobs.filter(j=>['queued','optimizing','uploading','submitting','polling','saving'].includes(j.status)).map(j=>j.taskId));
  const previous=new Map(jobs.filter(j=>j.status!=='cancelled').map(j=>[j.taskId,j]));
  const providerFor=t=>taskProvider(t,providers,bindings,'auto',previous.get(t.id));
  let updated=0,skipped=0;
  for(const task of tasks)if(ids.has(task.id)){
    if(blocked.has(task.id)){skipped++;continue;}
    if(!RESOLUTIONS.includes(body.resolution)&&!providerResolutions(providerFor(task)).includes(body.resolution)){skipped++;continue;}
    task.resolution=body.resolution;updated++;
  }
  return {updated,skipped};
}
