export const isDemo=false;
export async function request(route,body,token){
  const response=await fetch(route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':token||''},body:JSON.stringify(body)});
  const data=await response.json();if(!response.ok)throw new Error(response.status===404&&data.error==='接口不存在'?'后台服务不支持此操作，可能仍运行旧版本。请等待任务结束，再双击桌面上的图派。':data.error||'操作失败');return data;
}
export const thumbnailUrl=t=>`/api/thumbnail?task=${encodeURIComponent(t.id)}&image=${encodeURIComponent(t.data.要处理的图片)}&v=${encodeURIComponent(t.fingerprint)}`;
export const resultThumbnailUrl=job=>`/api/result-thumbnail?job=${encodeURIComponent(job.id)}&v=${encodeURIComponent(job.updatedAt||job.id)}`;
export const viewerUrl=(t,job=false)=>job?`/viewer?job=${encodeURIComponent(t.id)}`:`/viewer?task=${encodeURIComponent(t.id)}&image=${encodeURIComponent(t.data.要处理的图片)}`;
export const resultImageUrl=job=>'/api/result?job='+encodeURIComponent(job.id);
export const comparisonImageUrl=job=>'/api/job-image?job='+encodeURIComponent(job.id);
export const sourceImageUrl=(task,image)=>'/api/image?task='+encodeURIComponent(task.id)+'&image='+encodeURIComponent(image);
