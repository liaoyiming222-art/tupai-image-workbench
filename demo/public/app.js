import {isDemo,request,thumbnailUrl,resultThumbnailUrl,viewerUrl,resultImageUrl,comparisonImageUrl,sourceImageUrl} from './transport.mjs';
const $ = (s, root=document) => root.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels = {ready:'待执行',invalid:'待修正',unconfigured:'待配置',queued:'排队中',optimizing:'优化中',uploading:'上传中',submitting:'提交中',polling:'生成中',saving:'保存中',completed:'已完成',failed:'失败',uncertain:'待核对',missing:'结果缺失',cancelled:'已取消排队'};
const live = ['queued','optimizing','uploading','submitting','polling','saving'];
const statusGroups={ready:['ready'],live,completed:['completed'],attention:['invalid','unconfigured','failed','uncertain','missing']};
const categories = ['局部重绘-Gemini','局部重绘-gpt'];
let state, page='tasks', detail, busy=false, toastTimer, modelChoice='auto', showThumbs=true, lastRows='', reviewBusy=false;
let preview=null, previewSequence=[], previewIndex=-1, previewJobId=null, previewTaskId=null;
const collapsedFolders=new Set();
let selectionView=null;
const visibleCollapsedFolders=()=>selectionView?.collapsed??collapsedFolders;
function groupTasks(list){
  const groups=new Map();
  for(const t of list){
    if(!groups.has(t.folder))groups.set(t.folder,{folder:t.folder,folderName:t.folderName||t.folder,tasks:[]});
    groups.get(t.folder).tasks.push(t);
  }
  return [...groups.values()];
}
const taskDialogPositions=new WeakMap();
function rememberTaskPosition(dialog,opener){
  const row=opener?.closest('tr[data-task-id]');
  const table=row?.closest('#task-list-scroll');
  if(!table)return;
  const selector=opener.matches('.result-thumb-link')?'.result-thumb-link':opener.matches('.thumb-link')?'.thumb-link':'[data-action="detail"]';
  taskDialogPositions.set(dialog,{
    table,taskId:row.dataset.taskId,selector,rowTop:row.getBoundingClientRect().top,
    top:table.scrollTop,left:table.scrollLeft,pageX:window.scrollX,pageY:window.scrollY
  });
}
function restoreTaskPosition(dialog){
  const position=taskDialogPositions.get(dialog);
  taskDialogPositions.delete(dialog);
  if(!position?.table.isConnected)return;
  const {table}=position;
  table.scrollTo({top:position.top,left:position.left,behavior:'instant'});
  window.scrollTo({top:position.pageY,left:position.pageX,behavior:'instant'});
  const row=table.querySelector(`tr[data-task-id="${CSS.escape(position.taskId)}"]`);
  if(!row)return;
  const delta=row.getBoundingClientRect().top-position.rowTop;
  if(table.scrollHeight>table.clientHeight)table.scrollTop+=delta;
  else window.scrollBy({top:delta,behavior:'instant'});
  const opener=row.querySelector(position.selector)||row.querySelector('[data-action="detail"]');
  opener?.focus({preventScroll:true});
}
const modelLabel=()=>modelChoice==='auto'?'按处理分类自动选择':(state?.providers.find(p=>p.id===modelChoice)?.name||modelChoice);
const currentBatch=()=>state.batches?.find(b=>b.id===state.currentBatchId);
const taskNumber=t=>Number(String(t.data.任务编号||'').match(/\d+/)?.[0]??Number.MAX_SAFE_INTEGER);
function sortTasks(list){
  const folderOrder=new Map();
  for(const t of list)if(!folderOrder.has(t.folder)||String(t.createdAt||'')<folderOrder.get(t.folder))folderOrder.set(t.folder,String(t.createdAt||''));
  return list.slice().sort((a,b)=>{
    const fa=folderOrder.get(a.folder),fb=folderOrder.get(b.folder);
    if(fa!==fb)return fa<fb?-1:1;
    return taskNumber(a)-taskNumber(b)||String(a.data.任务编号||'').localeCompare(String(b.data.任务编号||''),'zh-CN');
  });
}
const batchTasks=()=>sortTasks(state.batches?state.tasks.filter(t=>currentBatch()?.taskIds.includes(t.id)):state.tasks);
const selected=new Set();
const promptDrafts=new Map();let promptPreviewTimer;
function promptDraft(task){
  if(!promptDrafts.has(task.id))promptDrafts.set(task.id,{prompt:task.override??task.data.具体要求,manual:!!task.sentPromptOverride,modelPrompt:task.sentPromptOverride||task.plan?.prompt||'',dirty:false,version:0,plan:task.plan,error:''});
  return promptDrafts.get(task.id);
}
function draftState(message,error=false){const el=$('#prompt-draft-status');if(el){el.textContent=message;el.classList.toggle('error',error);}}
async function previewDraft(id){
  clearTimeout(promptPreviewTimer);const d=promptDrafts.get(id);if(!d)return;
  const version=d.version;d.error='';draftState('正在更新发送提示词…');
  try{
    const result=await api('/api/preview-prompt',{id,modelChoice,prompt:d.prompt,modelPrompt:d.manual?d.modelPrompt:null});
    if(promptDrafts.get(id)!==d||d.version!==version)return previewDraft(id);
    d.plan=result.plan;d.error='';
    if(!d.manual)d.modelPrompt=result.plan.prompt;
    if(detail?.id===id&&!detail.jobMode&&$('#model-prompt')){if(!d.manual)$('#model-prompt').value=d.modelPrompt;draftState(d.dirty?'尚未保存；生成时会先保存当前修改。':'已保存，下一次生成将使用此提示词。');}
    return d;
  }catch(error){
    if(promptDrafts.get(id)!==d||d.version!==version)return previewDraft(id);
    d.error=error.message;if(detail?.id===id)draftState('提示词有误：'+error.message,true);throw error;
  }
}
async function savePromptDraft(id){
  const d=promptDrafts.get(id);if(!d)return;
  const controls=detail?.id===id?[$('#model-prompt'),$('#restore-auto-prompt')].filter(Boolean):[];
  const before=controls.map(el=>el.disabled);controls.forEach(el=>el.disabled=true);
  try{await previewDraft(id);await api('/api/override',{id,modelChoice,prompt:d.prompt,modelPrompt:d.manual?d.modelPrompt:null});d.dirty=false;draftState('已保存，下一次生成将使用此提示词。');}
  finally{controls.forEach((el,i)=>{if(el.isConnected)el.disabled=before[i];});}
}
function editPromptDraft(event){
  if(!detail||detail.jobMode||event.target.id!=='model-prompt')return;
  const task=state.tasks.find(t=>t.id===detail.id);if(!task||live.includes(task.status))return;
  const d=promptDraft(task);d.dirty=true;d.version++;d.manual=true;d.modelPrompt=event.target.value;
  const restore=$('#restore-auto-prompt');if(restore)restore.hidden=false;
  clearTimeout(promptPreviewTimer);draftState('尚未保存，正在更新预览…');promptPreviewTimer=setTimeout(()=>previewDraft(task.id).catch(()=>{}),250);
}
function restoreAutoPrompt(){
  if(!detail||detail.jobMode)return;
  const task=state.tasks.find(t=>t.id===detail.id);if(!task||live.includes(task.status))return;
  const d=promptDraft(task);d.manual=false;d.modelPrompt='';d.dirty=true;d.version++;
  const restore=$('#restore-auto-prompt');if(restore)restore.hidden=true;
  draftState('正在恢复自动生成…');
  savePromptDraft(task.id).catch(error=>toast(error.message));
}
document.addEventListener('input',editPromptDraft);
document.addEventListener('click',event=>{if(event.target.id==='restore-auto-prompt'){event.preventDefault();restoreAutoPrompt();}});
let pendingFolders=[],pickerBusy=false;

const reviewOptions=[['unreviewed','未评估'],['usable','可用'],['unusable','不可用'],['verify','待核实']];
function reviewControl(job){
  if(!job?.resultCurrent)return job?.resultPath?'<span class="muted">已被替换</span>':'';
  if(job.resultMissing)return '<span class="muted">结果缺失</span>';
  return '<select class="result-review" aria-label="出图可用性" data-result-review="'+esc(job.id)+'">'+reviewOptions.map(([key,label])=>'<option value="'+key+'" '+((job.resultReview||'unreviewed')===key?'selected':'')+'>'+label+'</option>').join('')+'</select>';
}
function availabilityControl(job){
  return job?.resultCurrent&&!job.resultMissing
    ?reviewControl(job):'<span class="muted">—</span>';
}
// 预览弹窗用分段按钮代替整条下拉：一次点击即可评价，状态一眼可见
function previewReviewControl(job){
  if(!job?.resultCurrent)return job?.resultPath?'<span class="muted">已被替换</span>':'';
  if(job.resultMissing)return '<span class="muted">结果缺失</span>';
  const current=job.resultReview||'unreviewed';
  const options=[['usable','可用'],['unusable','不可用'],['verify','待核实'],['unreviewed','未评估']];
  return '<div class="segmented" role="group" aria-label="出图评价">'+
    options.map(([key,label])=>`<button type="button" class="segment${current===key?' active':''}" data-review-status="${key}" data-review-job="${esc(job.id)}" aria-pressed="${current===key}">${label}</button>`).join('')+
    '</div>';
}
const queueControlsAvailable=()=>isDemo||state?.apiRevision>=12;
const statusBadge = (status,priority=false) => {
  const label=status==='queued'?(priority?'优先排队':state?.paused?'排队已暂停':labels.queued):labels[status]||status;
  return `<span class="status ${esc(status)}">${esc(label)}</span>`;
};
const button = (text, action, id='', cls='') => `<button class="button small ${cls} ${['detail','job','refresh-detail','open-folder','open-output','other-jobs'].includes(action)?'quiet':''}" data-action="${action}" data-id="${esc(id)}">${text}</button>`;
function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),6000);}
function askDialog(message,initial){
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');dialog.className='action-dialog';dialog.setAttribute('aria-label',initial===undefined?'确认操作':'单图节约时间');
    dialog.innerHTML='<form><p class="action-message"></p><label class="action-input" hidden>每张图片节约分钟数<input type="number" min="0.001" max="1440" step="any" required aria-label="每张图片节约分钟数"></label><div class="button-group"><button type="button" class="button" data-cancel>取消</button><button type="submit" class="button primary">确认</button></div></form>';
    dialog.querySelector('.action-message').textContent=message;
    const input=dialog.querySelector('input');if(initial!==undefined){dialog.querySelector('label').hidden=false;input.value=initial;}else input.disabled=true;
    let result=null;dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();dialog.querySelector('form').onsubmit=e=>{e.preventDefault();result=initial===undefined?true:input.value;dialog.close();};
    dialog.addEventListener('close',()=>{dialog.remove();resolve(result);},{once:true});document.body.append(dialog);dialog.showModal();
  });
}
const confirmAction=async message=>!!await askDialog(message);
async function api(route,body){return request(route,body,state?.token||'');}
async function refresh(){
  const choice=modelChoice,next=await api('/api/state?modelChoice='+encodeURIComponent(choice));if(choice!==modelChoice)return;
  if(!isDemo&&![11,12,13,14,15,16,17,18,19,20].includes(next.apiRevision))throw new Error('页面与后台服务版本不一致。请等待任务结束，再双击桌面上的图派并刷新页面。');
  const batchChanged=state&&state.currentBatchId!==next.currentBatchId;
  if(batchChanged){selected.clear();selectionView=null;}
  state=next;$('#connection').textContent=isDemo?'在线演示 · 模拟数据':'本地服务已连接';$('#nav-count').textContent=batchTasks().length;
  $('#account-status').textContent=state.hasKey?(isDemo?'虚拟 Key 已配置':'API Key 已保存'):(isDemo?'演示配置待保存':'API Key 待配置');$('#account-status').classList.toggle('configured',state.hasKey);
  if(page==='tasks'){
    updateTasks();
    if(batchChanged)$('#task-list-scroll')?.scrollTo({top:0,behavior:'instant'});
  }else if(page==='history')updateHistory();else if(page==='dashboard')await updateDashboard();
  if(preview?.open&&previewJobId)refreshPreviewSequence();
  if(detail&&!detail.jobMode&&$('#detail-dialog').open){
    const task=state.tasks.find(t=>t.id===detail.id);
    if(task&&detail.stateKey!==taskDetailKey(task)){
      const scrollTop=$('.detail-scroll')?.scrollTop||0;
      await openDetail(task.id);
      $('.detail-scroll').scrollTop=scrollTop;
    }
  }
}
function go(next){page=next;document.querySelectorAll('.nav').forEach(b=>b.classList.toggle('active',b.dataset.page===page));$('#page-label').textContent={tasks:'批量任务',settings:'API 设置',history:'运行记录',dashboard:'数据看板'}[page];if(page==='tasks')renderTasks();else if(page==='settings')renderSettings();else if(page==='dashboard')renderDashboard().catch(error=>toast(error.message));else renderHistory();window.scrollTo({top:0,left:0});}
const resolutionOptions=(value,provider)=>{const list=(provider&&Array.isArray(provider.resolutionValues)&&provider.resolutionValues.length)?provider.resolutionValues:['1k','2k','4k'];return list.map(r=>`<option value="${r}" ${r===value?'selected':''}>${r.toUpperCase()}</option>`).join('');};
const modelOptions=value=>state.providers.map(p=>`<option value="${p.id}" ${p.id===value?'selected':''}>${esc(p.name)}</option>`).join('');
const ratioOptions=(t,provider,value)=>{
  const ratios=provider?.allowedAspectRatios||[],json=t.data.输出比例;
  const current=value&&value!=='auto'?value:(json||'adaptive');
  const list=[['adaptive','自适应'],...ratios.map(r=>[r,r])];
  if(json&&!ratios.includes(json))list.push([json,json]);
  return list.map(([v,l])=>`<option value="${v}" ${v===current?'selected':''}>${esc(l)}</option>`).join('');
};
function renderTasks(){
  selectionView=null;
  lastRows='';
  $('#main').innerHTML=
    `<section class="panel import-panel" id="folder-dropzone" tabindex="0" role="region" aria-label="文件夹导入区，支持 Ctrl+V 粘贴文件夹"><div class="import-body"><div class="import-row"><div class="import-heading"><strong class="panel-title">导入需求</strong><span id="folder-count" class="count-pill" aria-live="polite" hidden></span></div><div class="import-controls"><div class="button-group">${button('粘贴文件夹','paste-folders')}${button('选择文件夹','pick')}${button('取消目录选择','cancel-picker')}</div></div><div class="import-actions"><label class="scan-option"><input type="checkbox" id="recursive" checked>扫描子文件夹</label>${button('扫描并导入','import','','primary')}</div></div><div id="pending-folders" hidden><div class="pending-heading"><span class="muted">待导入文件夹</span>${button('清空','clear-folders')}</div><div id="folder-list"></div></div><div id="report" aria-live="polite"></div></div></section>
    <section class="panel task-panel"><div class="task-topline"><div class="task-panel-heading"><div class="list-heading"><strong class="panel-title">任务列表</strong></div></div><div class="toolbar task-filters"><div class="filters"><input id="search" placeholder="搜索任务/需求" aria-label="搜索任务"><select id="category-filter" class="category-filter" aria-label="处理分类"><option value="">全部分类</option>${categories.map(c=>`<option value="${c}">${c==='局部重绘-gpt'?'GPT 类':'Gemini 类'}</option>`).join('')}</select><select id="status-filter" aria-label="执行状态"><option value="">全部状态</option>${[['ready','待执行'],['live','执行中'],['completed','已完成'],['attention','需处理']].map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select><select id="review-filter" aria-label="出图可用性"><option value="">全部可用性</option>${[['usable','可用'],['unusable','不可用'],['verify','待核实'],['unreviewed','未评估']].map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select><button type="button" class="button small" id="view-selected" aria-controls="task-rows" disabled>查看选中</button></div><div class="list-utilities"><label class="scan-option"><input id="show-thumbnails" type="checkbox" ${showThumbs?'checked':''}>主图缩略图</label>${button('移除','remove-batch','','danger')}</div></div></div><div class="toolbar execution-toolbar"><div class="execution-settings"><label class="model-control">模型 <select id="model-choice">${[['auto','按分类自动'],...state.providers.map(p=>[p.id,p.name])].map(([id,name])=>`<option value="${id}" ${modelChoice===id?'selected':''}>${esc(name)}</option>`).join('')}</select></label><div class="resolution-group"><label class="resolution-control">清晰度 <select id="global-resolution" aria-label="全部任务清晰度" title="修改全部未排队任务，并用于后续新导入任务">${resolutionOptions(state.defaultResolution||'2k')}</select></label>${button('应用全部','resolution-all')}</div><span id="model-account"></span></div><div class="button-group execution-actions">${button('移除选中','remove')}${button('执行','run-selected','','primary')}</div></div>
    <div id="queue-banner"></div><div class="table-wrap" id="task-list-scroll"><table><thead><tr><th><input id="select-all" type="checkbox" aria-label="选择当前筛选的全部任务"></th><th>任务</th><th>输入素材</th><th>生成结果</th><th>模型</th><th>输出比例</th><th>清晰度</th><th>状态</th><th>可用性</th><th>操作</th></tr></thead><tbody id="task-rows"></tbody></table></div><div id="empty-state"></div><div class="table-footer"><span id="table-summary"></span><span id="queue-controls"></span></div></section>`;
  $('#view-selected').onclick=()=>{
    const table=$('#task-list-scroll');
    if(selectionView){leaveSelectionView();return;}
    if(!selected.size)return;
    selectionView={top:table.scrollTop,left:table.scrollLeft,collapsed:new Set()};
    updateTasks();
    table.scrollTo({top:0,left:0,behavior:'instant'});
  };
  renderFolderList();updateTasks();
}
function leaveSelectionView(){
  const position=selectionView;
  selectionView=null;
  updateTasks();
  $('#task-list-scroll').scrollTo({top:position.top,left:position.left,behavior:'instant'});
}
function filteredTasks(list=batchTasks()){
  if(selectionView)return list.filter(t=>selected.has(t.id));
  const q=$('#search')?.value.toLowerCase()||'',cat=$('#category-filter')?.value||'',s=$('#status-filter')?.value||'',review=$('#review-filter')?.value||'';
  const reviewMatch=t=>{
    if(!review)return true;
    if(!t.resultJob)return false;                       // 没有当前结果，无法评价
    const value=t.resultJob.resultReview||'';
    if(review==='unreviewed')return !value||value==='unreviewed';
    return value===review;
  };
  return list.filter(t=>(!cat||t.data.处理分类===cat)&&(!s||statusGroups[s]?.includes(t.status))&&reviewMatch(t)&&(!q||`${t.folder} ${t.data.任务编号} ${t.data.具体要求}`.toLowerCase().includes(q)));
}
function updateTasks(){
  if(!$('#task-rows'))return;
  const batch=batchTasks(),tasks=filteredTasks(batch),done=batch.filter(t=>t.status==='completed').length,problems=batch.filter(t=>statusGroups.attention.includes(t.status)).length;
  const currentIds=new Set(batch.map(t=>t.id));for(const id of selected)if(!currentIds.has(id))selected.delete(id);
  if(selectionView&&!selected.size)return leaveSelectionView();
  const toggle=$('#view-selected');
  toggle.disabled=!selected.size;
  toggle.textContent=selectionView?'返回列表':'查看选中';
  $('.task-panel .panel-title').textContent=selectionView?'已选任务':'任务列表';
  for(const field of document.querySelectorAll('.task-filters .filters input, .task-filters .filters select'))field.disabled=!!selectionView;
  $('.execution-settings').hidden=!!selectionView;
  if(document.activeElement?.id!=='global-resolution')$('#global-resolution').value=state.defaultResolution||'2k';
  $('#model-account').innerHTML=state.hasKey?'':'<button class="text-button" data-page="settings">请先配置 API Key ↗</button>';
  $('[data-action="remove"]').hidden=!selected.size;
  $('[data-action="run-selected"]').disabled=!selected.size||!state.hasKey;
  $('[data-action="remove-batch"]').hidden=!!selectionView;
  $('[data-action="remove-batch"]').disabled=!batch.length;
  const groups=groupTasks(tasks);
  const rows=groups.map(g=>{
    const collapsed=visibleCollapsedFolders().has(g.folder);
    const allSelected=g.tasks.length>0&&g.tasks.every(t=>selected.has(t.id));
    const head=`<tr class="group-row"><td colspan="10"><div class="group-cell"><button class="group-toggle" data-action="toggle-group" data-folder="${esc(g.folder)}" aria-expanded="${!collapsed}" aria-label="${collapsed?'展开':'折叠'}需求 ${esc(g.folderName)}"><span class="group-arrow${collapsed?' collapsed':''}" aria-hidden="true">▾</span></button><input type="checkbox" data-select-group="${esc(g.folder)}" ${allSelected?'checked':''} aria-label="选中需求 ${esc(g.folderName)} 的全部任务"><span class="group-folder" title="${esc(g.folder)}">${esc(g.folderName)}</span></div></td></tr>`;
    if(collapsed)return head;
    return head+g.tasks.map(t=>{
      const result=t.resultJob,refs=Array.isArray(t.data.参考图编号)?t.data.参考图编号:[],issue=[...t.errors,...t.configErrors,t.latestJob?.error].filter(Boolean).join('；');
      const rowProvider=state.providers.find(p=>p.id===(live.includes(t.status)?t.latestJob?.providerId:t.providerId));
      return `<tr data-task-id="${esc(t.id)}"><td><input type="checkbox" data-select="${t.id}" ${selected.has(t.id)?'checked':''} aria-label="选择 ${esc(t.data.任务编号)}"></td><td><div class="task-cell">${showThumbs&&t.plan?`<a class="thumb-link" href="${esc(viewerUrl(t))}" target="_blank" rel="noopener" aria-label="查看 ${esc(t.data.要处理的图片)}"><img class="task-thumbnail" loading="lazy" decoding="async" width="36" height="36" alt="${esc(t.data.要处理的图片)}" src="${esc(thumbnailUrl(t))}"></a>`:''}<div class="task-number">${esc(t.data.任务编号||'无编号')}</div></div></td><td><div>${esc(t.data.要处理的图片||'未指定')}</div><div class="task-desc">${refs.length?`参考：${refs.map(esc).join('、')}`:'无参考图'}</div></td><td class="result-cell">${result?.resultPath?`<a class="thumb-link result-thumb-link" href="${esc(viewerUrl(result,true))}" aria-label="查看 ${esc(t.data.任务编号)} 完成图片"><img class="result-thumbnail" loading="lazy" decoding="async" width="64" height="64" alt="${esc(t.data.任务编号)} 生成结果" src="${esc(resultThumbnailUrl(result))}"></a>`:'<span class="muted">—</span>'}</td><td><select class="task-model" data-model="${t.id}" aria-label="${esc(t.data.任务编号)} 模型" ${live.includes(t.status)?'disabled':''}>${modelOptions(live.includes(t.status)?t.latestJob?.providerId:t.providerId)}</select></td><td><select class="task-ratio" data-ratio="${t.id}" aria-label="${esc(t.data.任务编号)} 输出比例" ${live.includes(t.status)?'disabled':''}>${ratioOptions(t,rowProvider,t.ratioChoice)}</select></td><td><select class="task-resolution" data-resolution="${t.id}" aria-label="${esc(t.data.任务编号)} 清晰度" ${live.includes(t.status)?'disabled':''}>${resolutionOptions(live.includes(t.status)?t.latestJob?.resolution||t.latestJob?.provider?.params?.resolution||'1k':t.resolution||'2k',rowProvider)}</select></td><td title="${esc(issue)}">${statusBadge(t.status,t.priority)}</td><td class="availability-cell">${availabilityControl(result)}</td><td>${button('详情','detail',t.id)}</td></tr>`;
    }).join('');
  }).join('');
  if(rows!==lastRows){
    const table=$('#task-list-scroll'),{scrollTop,scrollLeft}=table;
    $('#task-rows').innerHTML=rows;
    table.scrollTo({top:scrollTop,left:scrollLeft,behavior:'instant'});
    lastRows=rows;
  }
  for(const box of $('#task-rows').querySelectorAll('input[data-select-group]')){
    const g=groups.find(x=>x.folder===box.dataset.selectGroup);
    if(!g)continue;
    box.indeterminate=g.tasks.some(t=>selected.has(t.id))&&!g.tasks.every(t=>selected.has(t.id));
  }
  $('#empty-state').innerHTML=tasks.length?'':`<div class="empty"><h3>${batch.length?'没有符合筛选条件的任务':'从一个需求文件夹开始'}</h3><p>${batch.length?'调整筛选条件，查看其他任务。':'粘贴或选择文件夹，再点击扫描并导入。'}</p>${batch.length?'':button('载入示例','demo')}</div>`;
  $('#table-summary').textContent=`本批 ${batch.length} 条 · 已完成 ${done} · 需处理 ${problems}${!selectionView&&tasks.length!==batch.length?` · 筛选 ${tasks.length} 条`:''} · 已选 ${selected.size} 条`;
  const queue=state.queueCount??state.jobs.filter(j=>j.status==='queued').length;
  const elsewhere=state.otherBatchActive||0;
  $('#queue-controls').innerHTML=state.active||queue?`${state.active?`正在执行 ${state.active} 条 · `:''}${queue?`等待 ${queue} 条 · `:''}${button(state.paused?'继续队列':'暂停队列','toggle-queue')}`:'';
  const queueNote=state.paused?(queueControlsAvailable()?'队列已暂停。已提交的任务继续查询和保存。':'队列已暂停派发。已启动的任务继续处理。'):`队列运行中，并发上限 ${state.concurrency} 条。`;
  $('#queue-banner').innerHTML=state.active||queue?`<div class="queue-line"><span class="live-dot"></span>${queueNote}${elsewhere?` 其他批次有 ${elsewhere} 条任务。${button('查看运行记录','other-jobs')}`:''}</div>`:'';
  const selectAll=$('#select-all'),selectedMatches=tasks.filter(t=>selected.has(t.id)).length;
  selectAll.checked=tasks.length>0&&selectedMatches===tasks.length;
  selectAll.indeterminate=selectedMatches>0&&!selectAll.checked;
  selectAll.disabled=!tasks.length;
  const selectLabel=`选择当前筛选的全部任务（${tasks.length} 条）`;
  selectAll.title=selectLabel;
  selectAll.setAttribute('aria-label',selectLabel);
}
function renderSettings(){
  const routes=Object.entries(state.bindings||{}).map(([category,id])=>({category,provider:state.providers.find(p=>p.id===id)})).filter(r=>r.provider);
  $('#main').innerHTML=`${state.credentialNotice?`<div class="notice error">${esc(state.credentialNotice)}</div>`:''}
  <div class="account-layout"><section class="panel account-panel"><div class="panel-header"><strong class="panel-title">RunningHub</strong><span class="key-state ${state.hasKey?'saved':''}">${state.hasKey?'已保存':'待填写'}</span></div><div class="form-body"><div class="field"><label for="account-key">API Key</label><div class="key-row"><input id="account-key" ${isDemo?'readonly value="DEMO-ONLY-NOT-A-REAL-KEY"':''} type="password" autocomplete="new-password" spellcheck="false" placeholder="${state.hasKey?'留空保留已保存的 Key':'粘贴 RunningHub API Key'}"><button class="button" data-action="toggle-key" aria-label="显示或隐藏 API Key">显示</button></div></div><div class="account-save"><span class="field-note">${isDemo?'演示版使用虚拟 Key，不接收真实凭据。':'在本机加密保存，保存后不回显。'}</span><div class="button-group"><button class="button small danger" data-action="clear-key" ${state.hasKey?'':'disabled'}>清除已保存的 Key</button>${button('保存 API Key','save-settings','','primary')}</div></div><p class="key-disclaimer">保存不代表已验证可调用，实际可用性在执行任务时确认。</p>
  ${!isDemo?`<div class="field concurrency-field">
    <label for="task-concurrency">任务并发上限</label>
    <div class="key-row"><input id="task-concurrency" type="number" min="1" max="8" step="1" required value="${state.concurrency}">${button('保存并发设置','save-concurrency')}</div>
    <p class="field-note">实际并发受 RunningHub 账号额度和模型排队影响。</p>
  </div>`:''}</div></section>
  <section class="model-routing"><strong class="panel-title">模型对应关系</strong>${routes.map(r=>`<div class="route-row"><span>${esc(r.category)}</span><strong>${esc(r.provider.name)}</strong>${r.provider.docUrl?`<a href="${esc(r.provider.docUrl)}" target="_blank" rel="noopener">调用说明 ↗</a>`:''}</div>`).join('')}<p class="field-note">共 ${state.providers.length} 个模型可选，全部共用一个 Key；「按分类自动」使用上表模型，任务页可手动切换，仅影响新提交的任务。</p></section>
  </div>`;
}
function collectSettings(){
  return isDemo?{}:{apiKey:$('#account-key').value};
}
let historyPage=1,historyStatus='',historySequence=0,historyJobs=[];
const dateToday=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});
function dateFilters(){const today=dateToday();return '<label>时间<select id="range-preset" aria-label="时间范围"><option value="month">本月</option><option value="today">今天</option><option value="week">近7天</option><option value="30">近30天</option><option value="all">全部</option><option value="custom">自定义</option></select></label><label>开始日期<input type="date" id="report-from" aria-label="开始日期" value="'+today.slice(0,7)+'-01"></label><span>至</span><label>结束日期<input type="date" id="report-to" aria-label="结束日期" value="'+today+'"></label>';}
function reportParams(){const params=new URLSearchParams();for(const [key,id] of [['from','report-from'],['to','report-to'],['model','history-model'],['q','history-search'],['batch','history-batch'],['demandCategory','history-category']]){const v=$('#'+id)?.value;if(v)params.set(key,v);}return params;}
function renderHistory(){
  historyPage=1;historyStatus='';
  $('#main').innerHTML=`<section class="panel history-panel"><div class="report-filters"><div class="date-filters">${dateFilters()}</div><div class="history-filter-row"><label>模型<select id="history-model" aria-label="执行模型"><option value="">全部模型</option>${state.providers.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('')}</select></label><label>批次<select id="history-batch" aria-label="导入批次"><option value="">全部批次</option>${(state.batches||[]).slice().reverse().map(b=>'<option value="'+esc(b.id)+'">'+esc(b.name)+'</option>').join('')}</select></label><label>需求分类<select id="history-category" aria-label="需求分类"><option value="">全部分类</option></select></label><label class="history-search">搜索<input id="history-search" placeholder="任务、文件夹或远程编号" aria-label="搜索运行记录"></label></div></div><div class="toolbar" id="history-tabs" aria-label="执行状态筛选"></div><div class="table-wrap"><table><thead><tr><th>任务 / 所属需求</th><th>实际模型</th><th>执行时间</th><th>状态</th><th>可用性</th><th>操作</th></tr></thead><tbody id="history-rows"></tbody></table></div><div class="toolbar" id="history-pagination"></div></section>`;updateHistory();
}
function historyReason(job){
  if(job.resultPath&&!job.resultCurrent)return '已被替换';
  if(job.resultMissing)return '结果缺失';
  return job.error||'';
}
async function updateHistory(){if(!$('#history-rows'))return;const sequence=++historySequence,params=reportParams();params.set('page',historyPage);params.set('status',historyStatus);try{const r=await api('/api/history?'+params);if(sequence!==historySequence||!$('#history-rows'))return;historyJobs=r.jobs;historyPage=r.page;const category=$('#history-category');if(r.demandCategories&&category.options.length===1){for(const name of r.demandCategories)category.add(new Option(name,name));}$('#history-tabs').innerHTML=[['','全部',r.counts.all],['live','进行中',r.counts.live],['completed','已完成',r.counts.completed],['failed','失败',r.counts.failed],['uncertain','待核对',r.counts.uncertain]].map(([value,label,count])=>button(label+' '+count,'history-status',value,historyStatus===value?'primary':'').replace('<button ', '<button aria-pressed="'+(historyStatus===value)+'" ')).join('');$('#history-rows').innerHTML=r.jobs.map(j=>`<tr><td><strong>${esc(j.taskNumber)}</strong><div class="task-desc" title="${esc(j.folder)}">${esc(j.folderName)}</div></td><td>${esc(j.providerName)}</td><td>${new Date(j.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</td><td>${statusBadge(j.status)}${historyReason(j)?`<div class="task-desc history-status-note" title="${esc(historyReason(j))}">${esc(historyReason(j))}</div>`:''}</td><td class="availability-cell">${availabilityControl(j)}</td><td><div class="button-group">${button('详情','job',j.id)}${j.canResume&&['failed','uncertain'].includes(j.status)?button('继续查询 / 下载','resume-job',j.id):''}</div></td></tr>`).join('')||'<tr><td colspan="6">没有符合条件的执行记录</td></tr>';$('#history-pagination').innerHTML=button('上一页','history-prev')+'<span>共 '+r.total+' 条 · 第 '+r.page+' / '+r.pages+' 页</span>'+button('下一页','history-next');$('[data-action="history-prev"]').disabled=r.page<=1;$('[data-action="history-next"]').disabled=r.page>=r.pages;}catch(error){toast(error.message);}}
let reportGrain='day',dashboardSequence=0,savingsSettings;
function renderQuality(r){
  if(!r.preparation)return '';
  const p=r.preparation;
  const rate=row=>row.total?(Math.round(row.usable/row.total*1000)/10)+'%':'—';
  const summary=row=>`<span class="quality-rate">${rate(row)}</span><span class="quality-count">${row.usable} / ${row.total} 张可用</span>`;
  const breakdown=row=>`${row.unusable} 不可用 · ${row.verify??0} 待核实 · ${row.unreviewed} 未评估 · ${row.missing} 结果缺失`;
  return '<section class="panel report-panel quality-panel"><div class="panel-title">需求出图可用率</div><p class="field-note">可用任务数 ÷ 应出图任务数。按所选期间导入或执行过的需求汇总，每个任务按最新结果统计。</p>'+((r.quality||[]).map(group=>'<details class="quality-category"><summary><strong>'+esc(group.name)+'</strong>'+summary(group)+'</summary><div class="quality-breakdown">'+breakdown(group)+'</div><ul>'+group.folders.map(folder=>'<li title="'+esc(folder.folder)+'">'+esc(folder.name)+'<div class="field-note">'+summary(folder)+'<span class="quality-folder-breakdown">'+breakdown(folder)+'</span></div></li>').join('')+'</ul></details>').join('')||'<p>当前时间范围没有需求。</p>')+
    '<details><summary>需求类别后缀</summary><form id="preparation-form"><label>每行填写一个类别<textarea name="categories" rows="4">'+esc(p.categories.join('\n'))+'</textarea></label><button class="button primary">保存类别</button></form></details></section>';
}
document.addEventListener('submit',async e=>{
  if(e.target.id!=='preparation-form')return;
  e.preventDefault();
  const data=new FormData(e.target),button=e.submitter;if(button)button.disabled=true;
  try{await api('/api/preparation-settings',{categories:String(data.get('categories')).split(/\r?\n/).map(v=>v.trim()).filter(Boolean)});await updateDashboard();toast('已保存需求类别');}catch(error){toast(error.message);}finally{if(button)button.disabled=false;}
});
document.addEventListener('change',async e=>{
  const control=e.target,jobId=control.dataset.resultReview;
  if(!jobId)return;
  control.disabled=true;
  try{await api('/api/result-review',{jobId,status:control.value});await refresh();toast('已更新出图可用性');}catch(error){toast(error.message);await refresh().catch(()=>{});}finally{control.disabled=false;}
});
document.addEventListener('click',async e=>{
  const segment=e.target.closest('[data-review-status]');
  if(!segment||segment.classList.contains('active')||reviewBusy)return;
  const jobId=segment.dataset.reviewJob,status=segment.dataset.reviewStatus;
  const previous=segment.closest('.segmented')?.querySelector('.segment.active')?.dataset.reviewStatus||'unreviewed';
  const job=findPreviewJob(jobId);
  const listSelect=document.querySelector('select[data-result-review="'+CSS.escape(jobId)+'"]');
  reviewBusy=true;
  if(job)job.resultReview=status;
  if(listSelect)listSelect.value=status;
  preview.querySelector('.preview-review').innerHTML=previewReviewControl(job||{id:jobId,resultCurrent:true,resultReview:status});
  try{
    await api('/api/result-review',{jobId,status});
    toast('已更新出图可用性');
  }catch(error){
    if(job)job.resultReview=previous;
    if(listSelect)listSelect.value=previous;
    if(previewJobId===jobId)preview.querySelector('.preview-review').innerHTML=previewReviewControl(job||{id:jobId,resultCurrent:true,resultReview:previous});
    toast(error.message);
  }finally{reviewBusy=false;}
});
async function renderDashboard(){$('#main').innerHTML='<section class="panel report-filters date-filters">'+dateFilters()+'</section><div id="dashboard-content"></div>';await updateDashboard();}
const duration=minutes=>{
  const units=minutes>=60?[minutes/60,'小时']:minutes>=1?[minutes,'分钟']:[minutes*60,'秒'];
  return units[0].toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+units[1];
};
function renderSavings(r){
  const p=r.preparation||{folders:0,images:0,folderMinutes:0,imageMinutes:0};
  const parts=[
    {label:'生图',count:r.images+' 张',minutes:r.images*r.minutes},
    {label:'创建需求文件夹',count:p.folders+' 个',minutes:p.folders*p.folderMinutes},
    {label:'整理图片',count:p.images+' 张',minutes:p.images*p.imageMinutes}
  ];
  return `<section class="panel savings-panel">
    <div class="savings-header"><div class="savings-total"><h2>预计节约时间</h2><strong>${duration(parts.reduce((total,part)=>total+part.minutes,0))}</strong><p class="savings-footnote">执行需求 <strong>${r.folders} 个文件夹</strong></p>${button('调整基数','time-setting')}</div>
    <dl class="savings-breakdown">${parts.map(part=>`<div><dt>${part.label}<span>${part.count}</span></dt><dd>${duration(part.minutes)}</dd></div>`).join('')}</dl>
    </div>
    ${state.apiRevision>=15?'<p class="field-note savings-basis">整理数据按导入记录统计，历史补录归入首次导入日期。</p>':''}
  </section>`;
}
function openSavingsSettings(){
  const dialog=document.createElement('dialog');
  dialog.className='savings-dialog';
  dialog.setAttribute('aria-labelledby','savings-settings-title');
  dialog.innerHTML=`<form>
    <h2 id="savings-settings-title">调整节约时间</h2>
    <label>生图（分钟／张）<input name="minutes" type="number" min="0" max="1440" step="any" required value="${savingsSettings.minutes}"></label>
    <label>创建需求文件夹（秒／个）<input name="folderSeconds" type="number" min="0" max="86400" step="any" required value="${savingsSettings.folderSeconds}"></label>
    <label>整理图片（秒／张）<input name="imageSeconds" type="number" min="0" max="86400" step="any" required value="${savingsSettings.imageSeconds}"></label>
    <p class="field-note">保存后，历史和当前时段都按新基数计算。</p>
    <p class="savings-error" role="alert" hidden></p>
    <div class="button-group"><button type="button" class="button" data-cancel>取消</button><button class="button primary" type="submit">保存调整</button></div>
  </form>`;
  const form=dialog.querySelector('form'),save=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-cancel]');
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.addEventListener('cancel',e=>{if(save.disabled)e.preventDefault();});
  cancel.addEventListener('click',()=>dialog.close());
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    const values=new FormData(form),errorMessage=form.querySelector('.savings-error');
    const minutes=Number(values.get('minutes'));
    errorMessage.hidden=true;
    save.disabled=cancel.disabled=true;
    try{
      await api('/api/time-setting',{minutes,folderSeconds:Number(values.get('folderSeconds')),imageSeconds:Number(values.get('imageSeconds'))});
      dialog.close();
      toast('已保存节约时间基数');
      await updateDashboard().catch(error=>toast(error.message));
    }catch(error){
      errorMessage.textContent=error.message;
      errorMessage.hidden=false;
    }finally{save.disabled=cancel.disabled=false;}
  });
  document.body.append(dialog);
  dialog.showModal();
}
async function updateDashboard(){
  const target=$('#dashboard-content');
  if(!target)return;
  const sequence=++dashboardSequence,r=await api('/api/dashboard?'+reportParams());
  if(sequence!==dashboardSequence||target!==$('#dashboard-content'))return;
  savingsSettings={minutes:r.minutes,folderSeconds:Number(((r.preparation?.folderMinutes??0)*60).toPrecision(15)),imageSeconds:Number(((r.preparation?.imageMinutes??0)*60).toPrecision(15))};
  const signature=JSON.stringify(r)+reportGrain;
  if(target.dataset.signature===signature)return;
  target.dataset.signature=signature;
  target.innerHTML=renderSavings(r)+'<div class="secondary-metrics"><span>生图提交次数 <strong>'+r.submissions+' 次</strong></span><span>执行成功率 <strong>'+(r.successRate===null?'—':r.successRate+'%')+'</strong></span></div><div class="report-grid"><section class="panel report-panel"><div class="panel-title">出图趋势 <select id="trend-grain" aria-label="趋势粒度"><option value="day">按日</option><option value="month">按月</option></select></div><div id="production-chart"></div></section><section class="panel report-panel"><div class="panel-title">模型使用</div><div class="table-wrap"><table><thead><tr><th>模型</th><th>提交</th><th>出图</th><th>成功率</th></tr></thead><tbody>'+r.models.map(m=>'<tr><td>'+esc(m.name)+'</td><td>'+m.submissions+'</td><td>'+m.images+'</td><td>'+(m.successRate===null?'—':m.successRate+'%')+'</td></tr>').join('')+'</tbody></table></div></section></div>'+renderQuality(r)+'<details class="panel report-panel"><summary>最近12个月产出汇总（全部记录）</summary><table><thead><tr><th>月份</th><th>成功出图</th><th>生图节约时间</th></tr></thead><tbody>'+r.months.slice().reverse().map(m=>'<tr><td>'+m.month+'</td><td>'+m.images+'</td><td>'+duration(m.minutes)+'</td></tr>').join('')+'</tbody></table></details>'+(r.estimatedHistory?'<p class="field-note">旧记录提交次数根据远程编号估算，可能少于真实请求次数。</p>':'');
  $('#trend-grain').value=reportGrain;const aggregated=new Map();for(const [date,count] of r.trend){const key=reportGrain==='month'?date.slice(0,7):date;aggregated.set(key,(aggregated.get(key)||0)+count);}const rows=[...aggregated],max=Math.max(1,...rows.map(x=>x[1]));$('#production-chart').innerHTML=rows.length?'<div class="trend-bars">'+rows.map(([date,count])=>'<div class="trend-item"><span>'+date+'</span><div class="trend-track"><div></div></div><strong>'+count+'</strong></div>').join('')+'</div>':'<div class="empty">所选时间暂无产出记录</div>';document.querySelectorAll('.trend-track div').forEach((el,i)=>el.style.width=(rows[i][1]/max*100)+'%');}
function mappingTable(plan){return `<div class="table-wrap mapping-table"><table><thead><tr><th>模型输入顺序</th><th>文件夹中的素材</th><th>用途</th></tr></thead><tbody>${(plan?.mapping||[]).map(row=>`<tr><td><strong>${esc(row.local)}</strong></td><td>${esc(row.global)}</td><td>${row.role}</td></tr>`).join('')}</tbody></table></div>`;}
function taskDetailKey(task){
  const job=task.latestJob;
  return JSON.stringify([task.status,task.priority,task.canPrioritize,task.canCancelQueued,task.status==='queued'&&state.paused,job?.id,job?.error,task.resultJob?.id]);
}
async function openDetail(id,jobMode=false,opener){
  if(jobMode){try{const j=await api('/api/job?id='+encodeURIComponent(id));state.jobs=state.jobs.filter(x=>x.id!==id);state.jobs.push(j);}catch(error){toast(error.message);return;}}
  detail={id,jobMode};const job=jobMode?state.jobs.find(j=>j.id===id):null,task=jobMode?null:state.tasks.find(t=>t.id===id),item=job||task;
  if(!item){toast('记录不存在，请刷新');return;}
  if(task)detail.stateKey=taskDetailKey(task);
  const executing=task&&live.includes(task.status),last=job||task.latestJob,result=jobMode?(job?.resultPath?job:null):task.resultJob,draft=!jobMode?promptDraft(task):null;
  const plan=job?.plan||(executing?last?.plan:task?.plan),errors=job?[job.error].filter(Boolean):[...task.errors,...task.configErrors,task.latestJob?.error].filter(Boolean);
  $('#detail-title').textContent=`${job?.taskNumber||task.data.任务编号} · ${jobMode?'执行记录':'任务详情'}`;
  $('#detail-body').innerHTML=`<div class="detail-content"><div class="detail-scroll"><div class="detail-meta"><div class="detail-path">${esc(item.folder)}</div><div class="detail-facts">${jobMode||executing?`执行模型：${esc(job?.providerName||(executing?last?.providerName:task.providerName)||'待配置')}`:`新任务模型：<select class="task-model" data-model="${task.id}" aria-label="本任务模型">${modelOptions(task.providerId)}</select>`} · ${statusBadge(item.status,task?.priority)} · 比例：${jobMode||executing?esc(plan?.ratio??'自适应'):`<select class="task-ratio" data-ratio="${task.id}" aria-label="本任务输出比例">${ratioOptions(task,state.providers.find(p=>p.id===task.providerId),task.ratioChoice)}</select>`} · 清晰度：${jobMode||executing?esc((last?.resolution||last?.provider?.params?.resolution||'1k').toUpperCase()):`<select class="task-resolution" data-resolution="${task.id}" aria-label="本任务清晰度">${resolutionOptions(task.resolution||'2k',state.providers.find(p=>p.id===task.providerId))}</select>`}</div></div>
  ${errors.length?`<div class="notice error">${esc([...new Set(errors)].join('\n'))}</div>`:''}
  <div class="detail-section"><div class="prompt-heading-row"><label class="section-label"${jobMode?'':' for="model-prompt"'}>${jobMode?'实际发送提示词（本次记录）':'发送给模型的提示词'}</label>${!jobMode?`<button type="button" id="restore-auto-prompt" class="text-button" ${draft.manual?'':'hidden'}>恢复自动生成</button>`:''}</div>${jobMode?`<div class="prompt-box">${esc(plan?.prompt||'')}</div>`:`<textarea id="model-prompt" rows="10" aria-label="发送给模型的提示词" ${executing?'disabled':''}>${esc(executing?plan?.prompt:draft.modelPrompt)}</textarea><div class="field-note">可直接修改，生成时按此内容发送；编号使用实际输入顺序（见下方映射）。</div>`}</div>
  ${!jobMode?`<p id="prompt-draft-status" role="status" class="field-note ${draft.error?'error':''}">${esc(executing?(task.status==='queued'&&task.canCancelQueued?'本次提示词已固定。取消排队后可以编辑。':'本次执行的提示词已固定。'):draft.error?'提示词有误：'+draft.error:draft.dirty?'尚未保存；生成时会先保存当前修改。':'已保存，下一次生成将使用此提示词。')}</p>`:''}

  <details class="advanced"><summary>图片编号映射 · 按实际发送顺序</summary>${mappingTable(plan)}</details>
  ${!jobMode?`<details class="advanced"><summary>JSON 中的原始要求</summary><div class="prompt-box">${esc(task.data.具体要求)}</div></details>`:''}
  ${last?.remoteId?`<div class="detail-section"><span class="section-label">最近执行 · ${esc(last.providerName)} · 远程任务编号</span><span class="mono">${esc(last.remoteId)}</span></div>`:''}
  ${result?.resultPath?`<div class="detail-section"><span class="section-label">最近完成结果</span><div class="small-path">${esc(result.resultPath)}</div></div>`:''}
  </div><div class="detail-actions"><div class="detail-utilities">${!jobMode?button('打开需求文件夹','open-folder',task.id):''}${!jobMode?button('打开 AI 文件夹','open-output',task.id):''}${button('刷新详情','refresh-detail')}</div><div class="detail-primary-actions">${task?.canCancelQueued?button('取消排队并编辑','cancel-queued',last.id):''}${task?.canPrioritize?button('优先执行','prioritize-queued',last.id,'primary'):''}${result?.resultPath&&!result.resultMissing?`<a class="button small" href="${esc(viewerUrl(result,true))}">打开完整结果</a>`:''}${last?.canResume&&['failed','uncertain'].includes(last.status)?button('继续查询 / 下载原任务','resume-job',last.id,'primary'):''}${!jobMode&&!live.includes(task.status)&&!(task.status==='failed'&&last?.canResume)?button(task.latestJob?.status==='completed'||task.status==='completed'?'重新生成一张':task.latestJob?.status==='uncertain'||task.status==='uncertain'?'核对后重新生成':'执行本任务','run-one',task.id,'primary'):''}${!jobMode&&task.status==='failed'&&last?.canResume?button('重新生成一张','rerun-one',task.id):''}</div></div></div>`;
  const dialog=$('#detail-dialog');
  if(!dialog.open){rememberTaskPosition(dialog,opener);dialog.showModal();}
  if(!jobMode&&!executing){clearTimeout(promptPreviewTimer);previewDraft(id).catch(()=>{});}
}
async function start(ids,force=false,single=false){if(!ids.length)throw new Error('请先选择可执行任务');for(const id of ids)if(promptDrafts.get(id)?.dirty)await savePromptDraft(id);const result=await api('/api/start',{ids,force,modelChoice,single:single&&queueControlsAvailable()});await refresh();toast(`${isDemo?'模拟执行 · ':''}已加入 ${result.added} 条任务 · ${modelLabel()}${result.skipped.length?'\n'+result.skipped.join('\n'):''}`);}
function renderFolderList(){
  const list=$('#folder-list');if(!list)return;
  $('#folder-count').textContent='待导入 '+pendingFolders.length;
  $('#folder-count').hidden=!pendingFolders.length;
  $('#pending-folders').hidden=!pendingFolders.length;
  list.hidden=!pendingFolders.length;
  list.innerHTML=pendingFolders.map((f,i)=>'<div class="folder-entry '+(f.error?'folder-invalid':'')+'"><div><strong>'+esc(f.name)+'</strong><div class="small-path" title="'+esc(f.path)+'">'+esc(f.path)+'</div>'+(f.error?'<div class="history-error">'+esc(f.error)+'</div>':'')+'</div>'+button('移除','remove-folder',String(i))+'</div>').join('');
  $('[data-action="cancel-picker"]').hidden=!pickerBusy;
  $('[data-action="clear-folders"]').disabled=!pendingFolders.length;
  $('[data-action="import"]').disabled=!pendingFolders.some(f=>!f.error);
}
function mergeFolders(result){
  const key=p=>p.replace(/[\\/]+$/,'').toLowerCase();const seen=new Set(pendingFolders.map(f=>key(f.path)));let added=0,duplicates=result.duplicates||0;
  for(const f of result.entries||[]){if(seen.has(key(f.path))){duplicates++;continue;}pendingFolders.push(f);seen.add(key(f.path));added++;}renderFolderList();
  toast('新增 '+added+' 个文件夹'+(duplicates?'，忽略 '+duplicates+' 个重复目录':'')+(result.skipped?'，跳过 '+result.skipped+' 个非目录或无效内容':'')+'。点击扫描并导入开始读取需求');
}
async function pasteFolders(){mergeFolders(await api('/api/clipboard-folders',{}));}
document.addEventListener('paste',e=>{
  if(page!=='tasks'||e.target.closest('input,textarea,[contenteditable]')||document.querySelector('dialog[open]'))return;
  const text=e.clipboardData?.getData('text/uri-list')||e.clipboardData?.getData('text/plain');
  if(!text&&!e.target.closest('#folder-dropzone'))return;
  e.preventDefault();
  if(busy)return;
  busy=true;
  const pending=text?api('/api/validate-folders',{paths:text}).then(mergeFolders):pasteFolders();
  pending.catch(error=>toast(error.message)).finally(()=>busy=false);
});
document.addEventListener('dragover',e=>{if(e.target.closest('#folder-dropzone')){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
document.addEventListener('drop',e=>{if(!e.target.closest('#folder-dropzone')){if(e.dataTransfer.files.length)e.preventDefault();return;}e.preventDefault();if(busy)return;const text=e.dataTransfer.getData('text/uri-list')||e.dataTransfer.getData('text/plain');if(!text){toast('浏览器没有提供文件夹原路径。请在资源管理器复制这些文件夹，再到此处按 Ctrl+V，或点击选择文件夹。');return;}busy=true;api('/api/validate-folders',{paths:text}).then(result=>mergeFolders(result)).catch(error=>toast(error.message)).finally(()=>busy=false);});
async function importPaths(paths){
  selected.clear();
  const result=await api('/api/import',{paths,recursive:$('#recursive')?.checked??true});await refresh();
  pendingFolders=[];renderFolderList();
  if($('#report'))$('#report').innerHTML=result.warnings.length?`<details class="import-warning"><summary>导入完成 · ${result.warnings.length} 条提示，点击查看</summary><div class="notice error">${result.warnings.map(esc).join('\n')}</div></details>`:'';
  toast(`导入完成：${result.added} 条新增任务`);
}
document.addEventListener('input',e=>{
  if(['search','category-filter','status-filter','review-filter'].includes(e.target.id)){
    updateTasks();
    $('#task-list-scroll').scrollTop=0;
  }
});
document.addEventListener('change',e=>{
  if(e.target.id==='global-resolution'||e.target.dataset.resolution){
    if(busy){refresh().catch(error=>toast(error.message));return;}
    const all=e.target.id==='global-resolution',resolution=e.target.value;busy=true;e.target.disabled=true;
    api('/api/resolution',{resolution,...(all?{all:true}:{ids:[e.target.dataset.resolution]})}).then(async result=>{await refresh();if(detail&&!detail.jobMode&&$('#detail-dialog').open)openDetail(detail.id);toast(`清晰度 ${resolution.toUpperCase()} · 已更新 ${result.updated} 条${result.skipped?'，跳过 '+result.skipped+' 条排队或执行中任务':''}`);}).catch(error=>{toast(error.message);refresh().catch(()=>{});}).finally(()=>{busy=false;e.target.disabled=false;});return;
  }
  if(e.target.dataset.model){
    if(busy){refresh().catch(error=>toast(error.message));return;}
    const model=e.target.value;busy=true;e.target.disabled=true;
    api('/api/task-model',{id:e.target.dataset.model,model}).then(async()=>{await refresh();if(detail&&!detail.jobMode&&$('#detail-dialog').open)openDetail(detail.id);toast(`本次模型已更新：${state.providers.find(p=>p.id===model)?.name||model}`);}).catch(error=>{toast(error.message);refresh().catch(()=>{});}).finally(()=>{busy=false;e.target.disabled=false;});return;
  }
  if(e.target.dataset.ratio){
    if(busy){refresh().catch(error=>toast(error.message));return;}
    const ratio=e.target.value;busy=true;e.target.disabled=true;
    api('/api/task-ratio',{id:e.target.dataset.ratio,ratio}).then(async()=>{await refresh();if(detail&&!detail.jobMode&&$('#detail-dialog').open)openDetail(detail.id);toast(`输出比例已更新：${ratio==='adaptive'?'自适应':ratio}`);}).catch(error=>{const t=state.tasks.find(x=>x.id===e.target.dataset.ratio);e.target.value=t?(t.ratioChoice&&t.ratioChoice!=='auto'?t.ratioChoice:(t.data.输出比例||'adaptive')):'adaptive';toast(error.message);refresh().catch(()=>{});}).finally(()=>{busy=false;e.target.disabled=false;});return;
  }
  if(e.target.id==='show-thumbnails'){showThumbs=e.target.checked;updateTasks();}
  if(e.target.id==='model-choice'){
    if(busy){e.target.value=modelChoice;return;}
    const previous=modelChoice;modelChoice=e.target.value;busy=true;
    refresh().then(()=>toast(`新任务模型：${modelLabel()}`)).catch(error=>{modelChoice=previous;e.target.value=previous;toast(error.message);}).finally(()=>{busy=false;});
  }
  if(e.target.dataset.select){if(e.target.checked)selected.add(e.target.dataset.select);else selected.delete(e.target.dataset.select);updateTasks();}
  if(e.target.dataset.selectGroup){const folder=e.target.dataset.selectGroup;for(const task of filteredTasks().filter(t=>t.folder===folder)){if(e.target.checked)selected.add(task.id);else selected.delete(task.id);}updateTasks();}
  if(e.target.id==='select-all'){for(const task of filteredTasks())if(e.target.checked)selected.add(task.id);else selected.delete(task.id);updateTasks();}

});
document.addEventListener('click',async e=>{
  const nav=e.target.closest('[data-page]');if(nav){if(busy){toast('请等待当前操作完成后再切换页面');return;}go(nav.dataset.page);return;}
  const control=e.target.closest('[data-action]');if(!control)return;if(control.dataset.action==='cancel-picker'){await api('/api/cancel-pick-folder',{}).catch(error=>toast(error.message));return;}if(busy)return;
  const {action,id}=control.dataset;
  try{
    busy=true;control.disabled=true;
    if(action==='resolution-all'){const resolution=$('#global-resolution').value;const result=await api('/api/resolution',{resolution,all:true});await refresh();toast(`清晰度 ${resolution.toUpperCase()} · 已更新 ${result.updated} 条${result.skipped?'，跳过 '+result.skipped+' 条排队或执行中任务':''}`);}
    if(action==='reset-demo'){await api('/api/demo-reset',{});promptDrafts.clear();clearTimeout(promptPreviewTimer);selected.clear();modelChoice='auto';await refresh();go('tasks');toast('演示已重置');}
    if(action==='other-jobs'){go('history');$('#range-preset').value='all';$('#report-from').value='';$('#report-to').value='';historyStatus='live';await updateHistory();}
    if(action==='history-status'){historyStatus=id;historyPage=1;await updateHistory();}
    if(action==='history-prev'){historyPage--;await updateHistory();}
    if(action==='history-next'){historyPage++;await updateHistory();}
    if(action==='time-setting')openSavingsSettings();
    if(action==='toggle-group'){const folder=control.dataset.folder,folded=visibleCollapsedFolders();if(folded.has(folder))folded.delete(folder);else folded.add(folder);updateTasks();}
    if(action==='pick'){pickerBusy=true;renderFolderList();try{const result=await api('/api/pick-folder',{initial:pendingFolders.at(-1)?.path||''});mergeFolders(result);}finally{pickerBusy=false;renderFolderList();}}
    if(action==='paste-folders')await pasteFolders();
    if(action==='clear-folders'){pendingFolders=[];renderFolderList();}
    if(action==='remove-folder'){pendingFolders.splice(Number(id),1);renderFolderList();}
    if(action==='toggle-key'){const input=$('#account-key');input.type=input.type==='password'?'text':'password';control.textContent=input.type==='password'?'显示':'隐藏';}
    if(action==='import'){const paths=pendingFolders.filter(f=>!f.error).map(f=>f.path);if(!paths.length)throw new Error('请先粘贴或选择有效的需求文件夹');await importPaths(paths);}
    if(action==='demo')await importPaths([state.examplePath]);
    if(action==='detail')await openDetail(id,false,control);
    if(action==='job')await openDetail(id,true);
    if(action==='refresh-detail'){await refresh();openDetail(detail.id,detail.jobMode);}
    if(action==='run-selected'){const tasks=batchTasks().filter(t=>selected.has(t.id));if(tasks.some(t=>['completed','uncertain'].includes(t.status)))throw new Error('已完成或待核对任务请在详情中单独选择重新生成');await start(tasks.map(t=>t.id));}
    if(action==='rerun-one'){
      if(await confirmAction(isDemo?'模拟重新生成并保存演示版本，是否继续？':'将重新生成并替换原结果图片（同名覆盖），是否继续？'))await start([id],true,true);
    }
    if(action==='run-one'){
      const task=state.tasks.find(t=>t.id===id);let force=false;
      if(['completed','uncertain'].includes(task.latestJob?.status)||['completed','uncertain'].includes(task.status)){if(!await confirmAction(isDemo?'模拟重新生成一张演示结果，是否继续？':(task.status==='uncertain'||task.latestJob?.status==='uncertain')?'请确认已核对 RunningHub 记录。重新生成可能产生新的计费任务，是否继续？':'将重新生成并替换原结果图片（同名覆盖），是否继续？'))return;force=true;}
      if(task.status==='failed'&&task.latestJob?.canResume){throw new Error('请先继续查询 / 下载原任务；需要新生成时可重新导入或修改执行要求。');}
      await start([id],force,true);
    }
    if(action==='cancel-queued'||action==='prioritize-queued'){
      const cancel=action==='cancel-queued';
      await api('/api/queued-task',{id,action:cancel?'cancel':'prioritize'});
      await refresh();
      toast(cancel?'已取消本次排队，可以编辑任务':'已安排本任务优先执行');
    }
    if(action==='save-concurrency'){
      const input=$('#task-concurrency');
      if(!input.reportValidity())return;
      const concurrency=input.valueAsNumber;
      await api('/api/settings',{concurrency});
      await refresh();
      toast(`任务并发上限已设为 ${concurrency} 条`);
    }
    if(action==='toggle-queue'){await api('/api/pause',{paused:!state.paused});await refresh();}
    if(action==='resume-job'){await api('/api/resume-job',{id});await refresh();toast(isDemo?'已恢复模拟任务，未调用真实模型':'已恢复原任务，不重复提交生图');if(detail&&$('#detail-dialog').open)openDetail(detail.id,detail.jobMode);}
    if(action==='open-folder'||action==='open-output'){await api('/api/open-folder',{id,output:action==='open-output'});toast(isDemo?'演示版目录仅作展示，请在本地版打开真实文件夹':'已请求 Windows 打开文件夹');}
    if(action==='remove'){if(!selected.size)throw new Error('请先选择任务');if(await confirmAction('只从工作台移除选中任务，磁盘上的需求和结果保留。继续？')){const r=await api('/api/batch-remove',{batchId:state.currentBatchId,ids:[...selected]});selected.clear();await refresh();toast(`移除 ${r.removed} 条任务，跳过 ${r.skipped} 条排队或执行中任务`);}}
    if(action==='remove-batch'){if(await confirmAction(`移除当前批次全部 ${batchTasks().length} 条任务？筛选外的任务也会移除。保留磁盘文件和执行记录，排队及执行中任务跳过。`)){const r=await api('/api/batch-remove',{batchId:state.currentBatchId,all:true});selected.clear();await refresh();toast(`移除 ${r.removed} 条，跳过 ${r.skipped} 条`);}}
    if(action==='clear-key'){if(await confirmAction('清除本机已保存的 API Key？之后执行新任务需要重新配置。')){await api('/api/account',{clearKey:true});await refresh();renderSettings();toast('API Key 已清除');}}
    if(action==='save-settings'){await api('/api/account',collectSettings());await refresh();if(page==='settings')renderSettings();toast(state.hasKey?'共享 API Key 已保存':'共享 API Key 已清除');}
  }catch(error){toast(error.message);}finally{busy=false;if(control.isConnected)control.disabled=false;if(page==='tasks'){updateTasks();renderFolderList();}}
});
$('#detail-dialog').addEventListener('close',e=>{clearTimeout(promptPreviewTimer);detail=null;restoreTaskPosition(e.currentTarget);});
$('#close-detail').addEventListener('click',()=>{$('#detail-dialog').close();detail=null;});
$('#detail-dialog').addEventListener('click',e=>{if(e.target===$('#detail-dialog')){$('#detail-dialog').close();detail=null;}});
try{await refresh();go('tasks');}catch(e){$('#main').innerHTML=`<div class="notice error">连接本地服务失败：${esc(e.message)}。请启动工作台后刷新页面。</div>`;}
// 有任务在跑时 2.5 秒轮询；空闲时 8 秒一次，减少整表快照对本地服务的压力
const pollDelay=()=>(state?.tasks||[]).some(t=>live.includes(t.status))?2500:8000;
(async function poll(){try{if(!busy&&state)await refresh();}catch(error){$('#connection').textContent=error.message.includes('版本不一致')?error.message:'本地服务暂时断开，请检查启动状态';}setTimeout(poll,pollDelay());})();

// Explicit image dimensions avoid percentage-height cycles in grid layout.
preview=document.createElement('dialog');preview.id='local-preview';preview.setAttribute('aria-label','图片预览');preview.innerHTML='<div class="preview-tools"><div class="tool-group zoom-group"><button data-view="out" aria-label="缩小图片">−</button><span class="preview-zoom" aria-live="polite"></span><button data-view="in" aria-label="放大图片">＋</button><button data-view="fit" class="zoom-fit">适应窗口</button></div><div class="tool-group action-group"><button data-view="detail" class="preview-detail" aria-label="打开该任务详情">任务详情</button><button data-view="close" aria-label="关闭图片预览">×</button></div></div><div class="preview-meta"></div><div class="preview-review"></div><div class="preview-stage"><div class="preview-canvas"><div class="compare-frame"><img class="preview-result" alt="图片预览" decoding="async" draggable="false"><div class="compare-before" hidden><img alt="生成前的任务主图" decoding="async" draggable="false"></div><span class="compare-label before" hidden>生成前 · 主图</span><span class="compare-label after" hidden>生成后 · 结果</span><div class="compare-divider" hidden><button class="compare-handle" role="slider" aria-label="前后图片对比" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100" tabindex="0">↔</button></div></div></div></div><p class="preview-error" role="status" hidden></p><div class="preview-nav" hidden><button data-nav="prev" aria-label="上一个任务的生成结果">‹ 上一张</button><span class="preview-count" aria-live="polite"></span><button data-nav="next" aria-label="下一个任务的生成结果">下一张 ›</button></div>';document.body.append(preview);
let previewScale=1,previewMode='fit',drag,compareDrag=false,comparePosition=100,previewRequest=0,comparisonReady=false,comparisonFailed=false;
const compareFrame=preview.querySelector('.compare-frame'),compareBefore=preview.querySelector('.compare-before'),compareOriginal=compareBefore.querySelector('img'),compareDivider=preview.querySelector('.compare-divider'),compareHandle=preview.querySelector('.compare-handle');
function compareVisible(visible){compareBefore.hidden=!visible;compareDivider.hidden=!visible;preview.querySelectorAll('.compare-label').forEach(el=>el.hidden=!visible);}
function setComparison(value){
  comparePosition=Math.max(0,Math.min(100,value));
  compareBefore.style.clipPath='inset(0 0 0 '+comparePosition+'%)';
  compareDivider.style.left=comparePosition+'%';
  compareHandle.setAttribute('aria-valuenow',Math.round(comparePosition));
  const originalShare=1-comparePosition/100,resultShare=comparePosition/100;
  const originalLabel=preview.querySelector('.compare-label.before'),resultLabel=preview.querySelector('.compare-label.after');
  originalLabel.style.opacity=Math.min(1,originalShare*2);
  resultLabel.style.opacity=Math.min(1,resultShare*2);
  originalLabel.style.visibility=originalShare===0?'hidden':'visible';
  resultLabel.style.visibility=resultShare===0?'hidden':'visible';
  compareHandle.setAttribute('aria-valuetext','原图 '+Math.round(originalShare*100)+'%，结果 '+Math.round(resultShare*100)+'%');
}

const previewImage=preview.querySelector('.preview-result'),previewStage=preview.querySelector('.preview-stage'),previewError=preview.querySelector('.preview-error');
function previewReady(ready){preview.querySelectorAll('[data-view]:not([data-view="close"]):not([data-view="detail"])').forEach(b=>b.disabled=!ready);}
function scalePreview(value){
  if(!previewImage.naturalWidth||previewImage.hidden)return;
  previewMode=value===0?'fit':'manual';
  previewScale=value||Math.min(1,(previewStage.clientWidth-2)/previewImage.naturalWidth,(previewStage.clientHeight-2)/previewImage.naturalHeight);
  previewScale=Math.max(.001,Math.min(8,previewScale));
  previewImage.style.width=Math.max(1,Math.floor(previewImage.naturalWidth*previewScale))+'px';
  previewImage.style.height=Math.max(1,Math.floor(previewImage.naturalHeight*previewScale))+'px';
  compareFrame.style.width=previewImage.style.width;compareFrame.style.height=previewImage.style.height;
  preview.querySelector('.preview-zoom').textContent=previewMode==='fit'?'':Math.round(previewScale*100)+'%';
  previewStage.scrollTop=0;previewStage.scrollLeft=0;
}
function findPreviewJob(jobId){
  // The task list retains its current result even when it falls outside the recent job window.
  return state.tasks.find(task=>task.resultJob?.id===jobId)?.resultJob
    ?? state.jobs.find(job=>job.id===jobId)
    ?? historyJobs.find(job=>job.id===jobId)
    ?? null;
}
function previewSequenceFor(jobId){
  const withResults=list=>list.filter(t=>t.resultJob).map(t=>({task:t,job:t.resultJob}));
  let seq=withResults(filteredTasks());
  if(!seq.some(x=>x.job.id===jobId)){
    const wider=withResults(batchTasks());
    if(wider.some(x=>x.job.id===jobId))seq=wider;
    else{
      const j=findPreviewJob(jobId);
      seq=j?[{task:state.tasks.find(t=>t.id===j.taskId)||null,job:j}]:[];
    }
  }
  return seq;
}
function refreshPreviewSequence(){
  if(!previewJobId)return;
  const seq=previewSequenceFor(previewJobId);
  const index=seq.findIndex(x=>x.job.id===previewJobId);
  if(index>=0){previewSequence=seq;previewIndex=index;}
  else{
    const j=findPreviewJob(previewJobId);
    if(j){previewSequence=[{task:state.tasks.find(t=>t.id===j.taskId)||null,job:j}];previewIndex=0;}
  }
  updatePreviewNav();
}
function updatePreviewNav(){
  const nav=preview.querySelector('.preview-nav');
  const show=!!previewJobId&&previewSequence.length>0;
  nav.hidden=!show;
  if(!show)return;
  const item=previewSequence[previewIndex];
  preview.querySelector('.preview-count').textContent=`${item?.job?.taskNumber||''} · ${previewIndex+1} / ${previewSequence.length}`;
  preview.querySelector('[data-nav="prev"]').disabled=previewIndex<=0;
  preview.querySelector('[data-nav="next"]').disabled=previewIndex>=previewSequence.length-1;
}
function preloadNextResult(){
  const next=previewSequence[previewIndex+1];
  if(next?.job?.resultPath){const image=new Image();image.src=resultImageUrl(next.job);}
}
const canvasButton=document.createElement('button');
canvasButton.type='button';
canvasButton.className='preview-detail';
canvasButton.textContent='转到 rhTV 画布';
canvasButton.setAttribute('aria-expanded','false');
canvasButton.setAttribute('aria-controls','preview-rhtv');
canvasButton.hidden=true;
preview.querySelector('[data-view="detail"]').after(canvasButton);
const canvasPanel=document.createElement('section');
canvasPanel.id='preview-rhtv';
canvasPanel.setAttribute('aria-label','转到 rhTV 画布');
canvasPanel.hidden=true;
const canvasUrlFor=(id,force)=>'/api/rhtv?job='+encodeURIComponent(id)+(force?'&check=1':'');
let canvasPoll;
let canvasFolderMode=false;

function canvasAccountNotice(info) {
  const account=info.account;
  if(!account||account.status==='ok'||account.status==='unavailable')return '';
  return '<p class="rhtv-error" role="status">'+esc(account.message||'rhTV CLI 不可用，请先完成安装与登录。')+'</p>';
}

function renderCanvasBatch(info) {
  const batch=info.batch;
  const link=batch.url?'<a class="button small" href="'+esc(batch.url)+'" target="_blank" rel="noopener">打开需求画布</a>':'';
  const status=batch.run;
  const labels={ready:'已转入',legacy:'已有独立画布',invalid:'缺少可用素材或提示词'};
  canvasPanel.innerHTML='<p><strong>转入整个需求</strong> · '+(batch.url?'加入已有画布':'创建需求画布')+'</p>'+
    '<p>'+batch.count+' 条待转入 · '+batch.materials+' 张素材。每条任务的素材会发送到 RunningHub 国内站。</p>'+
    '<ul>'+batch.rows.map(row=>'<li>'+esc(row.number||'任务')+' · '+(labels[row.status]||row.count+' 张素材')+'</li>').join('')+'</ul>'+
    (status?'<p role="status">'+(status.status==='ready'?'批量转入完成':status.status==='paused'?'批量转入暂停':'正在转入 '+esc(status.task||''))+
      ' · 已完成 '+status.done+'/'+status.total+(status.error?' · '+esc(status.error):'')+'</p>':'')+
    (!info.busy&&batch.unverified?'<label><input type="checkbox" name="rhtv-unverified"> 缺少历史校验信息的记录使用现有原文件</label>':'')+
    canvasAccountNotice(info)+
    '<div class="rhtv-actions">'+(!info.busy&&batch.count?'<button type="button" data-rhtv-submit data-selection="'+esc(batch.selection)+'">'+
      (status?.status==='paused'?'继续转入':batch.url?'加入画布':'创建画布并转入')+'</button>':'')+
    link+'<button type="button" data-rhtv-single>返回单条</button></div>';
}

function renderCanvasPanel(jobId, info) {
  if(info.busy)canvasPoll=setTimeout(()=>loadCanvasPanel(jobId),1800);
  if(canvasFolderMode){renderCanvasBatch(info);return;}
  const bulk='<button type="button" data-rhtv-folder>转入整个需求</button>';
  const link=info.url?'<a class="button small" href="'+esc(info.url)+'" target="_blank" rel="noopener">打开 rhTV 画布</a>':'';
  if(info.status==='ready'){
    canvasPanel.innerHTML='<p role="status">素材、连线和提示词已就绪</p><div class="rhtv-actions">'+link+bulk+'</div>';
    return;
  }
  if(info.status==='running'){
    canvasPanel.innerHTML='<p role="status">'+esc(info.stage)+(info.stage==='上传素材'?' '+info.uploaded+'/'+info.total:'')+'…</p>'+
      (info.batch.run?.status==='running'?'<div class="rhtv-actions">'+bulk+'</div>':'');
    return;
  }
  const continuing=info.status==='paused';
  canvasPanel.innerHTML='<p><strong>'+esc(info.taskNumber||'当前成品')+'</strong> · '+esc(info.model)+'</p>'+
    (info.version?'<p>结果版本 · '+esc(info.version)+'</p>':'')+
    '<p>以下素材将发送到 RunningHub 国内站。</p>'+
    '<ol>'+info.materials.map(row=>'<li>'+esc(row.role)+' · '+esc(row.name)+'</li>').join('')+'</ol>'+
    '<details><summary>查看发送提示词</summary><p>'+esc(info.prompt)+'</p></details>'+
    (!continuing&&info.comparisonAvailable?'<label><input type="checkbox" name="rhtv-result"> 附带当前成品作对照</label>':'')+
    (!continuing&&!info.historical?'<label><input type="checkbox" name="rhtv-unverified"> 该记录缺少历史校验信息，使用现有原文件</label>':'')+
    (continuing&&info.error?'<p class="rhtv-error" role="status">'+esc(info.error)+'</p>':'')+
    canvasAccountNotice(info)+
    '<div class="rhtv-actions"><button type="button" class="primary" data-rhtv-submit'+(info.busy?' disabled':'')+'>'+
    (continuing?'继续交接':info.url?'加入画布':'创建画布并转入') +'</button>'+
    link+bulk+'<button type="button" data-rhtv-close>收起</button></div>';
}

let canvasPanelRequest=0;
async function loadCanvasPanel(jobId, force=false) {
  clearTimeout(canvasPoll);
  const request=++canvasPanelRequest;
  try {
    const result=await api(canvasUrlFor(jobId,force));
    if(request===canvasPanelRequest && previewJobId===jobId && !canvasPanel.hidden)renderCanvasPanel(jobId,result);
  } catch(error) {
    if(request===canvasPanelRequest && previewJobId===jobId && !canvasPanel.hidden)
      canvasPanel.innerHTML='<p class="rhtv-error" role="status">'+esc(error.message)+'</p><button type="button" data-rhtv-refresh>重试查询</button>';
  }
}
function resetCanvasPanel() {
  clearTimeout(canvasPoll);
  canvasPanelRequest++;
  canvasFolderMode=false;
  canvasPanel.hidden=true;
  canvasButton.setAttribute('aria-expanded','false');
}
canvasButton.addEventListener('click',()=>{
  if(!canvasPanel.hidden){resetCanvasPanel();return;}
  canvasPanel.hidden=false;
  canvasButton.setAttribute('aria-expanded','true');
  canvasPanel.innerHTML='<p role="status">正在读取该版本的素材…</p>';
  loadCanvasPanel(previewJobId,true);
});
canvasPanel.addEventListener('click',async event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.hasAttribute('data-rhtv-close')){resetCanvasPanel();canvasButton.focus();return;}
  const jobId=previewJobId;
  if(button.hasAttribute('data-rhtv-folder')||button.hasAttribute('data-rhtv-single')){
    canvasFolderMode=button.hasAttribute('data-rhtv-folder');
    await loadCanvasPanel(jobId);
    canvasPanel.querySelector('button')?.focus();
    return;
  }
  if(button.hasAttribute('data-rhtv-refresh')){await loadCanvasPanel(jobId,true);return;}
  if(!button.hasAttribute('data-rhtv-submit'))return;
  const request=++canvasPanelRequest;
  button.disabled=true;
  try {
    await api('/api/rhtv',{jobId,scope:canvasFolderMode?'folder':'job',selection:button.dataset.selection,
      includeResult:canvasPanel.querySelector('[name="rhtv-result"]')?.checked===true,
      acceptUnverified:canvasPanel.querySelector('[name="rhtv-unverified"]')?.checked===true});
    if(request===canvasPanelRequest)await loadCanvasPanel(jobId);
  } catch(error) {
    if(request!==canvasPanelRequest)return;
    canvasPanel.querySelector('.rhtv-submit-error')?.remove();
    const message=document.createElement('p');
    message.className='rhtv-error rhtv-submit-error';
    message.setAttribute('role','alert');
    message.textContent=error.message;
    button.parentElement.before(message);
    button.disabled=false;
  }
});

function showPreview({jobId,taskId,image},opener){
  resetCanvasPanel();
  const j=jobId?findPreviewJob(jobId):null;
  const t=taskId?state.tasks.find(t=>t.id===taskId):null;
  preview.querySelector('.preview-review').innerHTML=previewReviewControl(j);
  const metaNumber=j?.taskNumber||t?.data.任务编号||'',metaModel=j?.providerName||t?.providerName||'';
  const metaFolder=j?.folderName||t?.folderName||'',metaFile=j?.resultPath||'';
  preview.querySelector('.preview-meta').innerHTML=
    '<div class="preview-heading"><strong>'+esc(metaNumber||'未命名任务')+'</strong>'+(metaModel?'<span class="preview-chip">'+esc(metaModel)+'</span>':'')+'</div>'+
    '<div class="preview-facts">'+
      '<div><span>需求文件夹</span><b>'+esc(metaFolder||'—')+'</b></div>'+
      (metaFile?'<div><span>结果文件</span><b class="mono">'+esc(metaFile)+'</b></div>':'')+
      (!metaFile&&!jobId&&image?'<div><span>查看素材</span><b>'+esc(image)+'</b></div>':'')+
    '</div>';
  const detailTaskId=jobId?(j?.taskId||null):taskId,detailAvailable=!!detailTaskId&&state.tasks.some(task=>task.id===detailTaskId);
  canvasButton.hidden=isDemo||!state?.rhtvAvailable||!j||j.status!=='completed'||!((j.mappingCount??j.plan?.mapping?.length)||0);
  preview.querySelector('.preview-meta').append(canvasPanel);
  const detailButton=preview.querySelector('[data-view="detail"]');
  detailButton.hidden=!detailAvailable;detailButton.disabled=!detailAvailable;previewTaskId=detailAvailable?detailTaskId:null;
  const request=++previewRequest;comparisonReady=false;comparisonFailed=false;compareVisible(false);setComparison(100);compareOriginal.removeAttribute('src');
  previewMode='fit';preview.querySelector('.preview-zoom').textContent='';previewReady(false);previewError.hidden=false;previewError.textContent='正在加载图片…';previewImage.hidden=true;
  previewImage.onload=()=>{if(request!==previewRequest)return;previewImage.hidden=false;previewError.hidden=!comparisonFailed;if(comparisonFailed)previewError.textContent='任务主图不可访问，当前仅显示生成结果。';compareVisible(comparisonReady);previewReady(true);scalePreview(0);preloadNextResult();};
  previewImage.onerror=()=>{if(request!==previewRequest)return;compareVisible(false);previewImage.hidden=true;previewReady(false);previewError.hidden=false;previewError.textContent='图片不可访问，可能已移动、重命名或删除。请检查记录中的原路径与文件是否存在。';};
  if(jobId){const original=new Image();original.onload=()=>{if(request!==previewRequest||!preview.open)return;comparisonReady=true;compareOriginal.src=original.src;if(!previewImage.hidden)compareVisible(true);};original.onerror=()=>{if(request!==previewRequest||!preview.open)return;comparisonFailed=true;compareVisible(false);if(!previewImage.hidden){previewError.hidden=false;previewError.textContent='任务主图不可访问，当前仅显示生成结果。';}};original.src=comparisonImageUrl(j||{id:jobId});}
  if(!preview.open){rememberTaskPosition(preview,opener);preview.showModal();}
  previewImage.src=jobId?resultImageUrl(j||{id:jobId}):sourceImageUrl(t||{id:taskId},image);
  if(jobId){previewJobId=jobId;refreshPreviewSequence();}
  else{previewJobId=null;previewSequence=[];previewIndex=-1;updatePreviewNav();}
}
function navigatePreview(delta){
  if(!previewJobId||!previewSequence.length)return;
  const index=previewIndex+delta;
  if(index<0||index>=previewSequence.length)return;
  showPreview({jobId:previewSequence[index].job.id});
}
document.addEventListener('click',e=>{
  const link=e.target.closest('a[href]');if(!link)return;const url=new URL(link.href,location.href);if(url.origin!==location.origin||url.pathname!=='/viewer')return;e.preventDefault();
  showPreview({jobId:url.searchParams.get('job'),taskId:url.searchParams.get('task'),image:url.searchParams.get('image')},link);
});
preview.addEventListener('click',e=>{const navAction=e.target.closest('[data-nav]')?.dataset.nav;if(navAction==='prev'){navigatePreview(-1);return;}if(navAction==='next'){navigatePreview(1);return;}const action=e.target.closest('[data-view]')?.dataset.view;if(action==='detail'){const id=previewTaskId,opener=id?document.querySelector(`tr[data-task-id="${CSS.escape(id)}"] [data-action="detail"]`):null;preview.close();if(id)openDetail(id,false,opener||undefined).catch(error=>toast(error.message));return;}if(action==='close')preview.close();if(action==='fit')scalePreview(0);if(action==='in'||action==='out')scalePreview(Math.max(.001,Math.min(8,previewScale*(action==='in'?1.25:.8))));});
new ResizeObserver(()=>{if(preview.open&&previewMode==='fit')scalePreview(0);}).observe(previewStage);
preview.addEventListener('close',()=>{resetCanvasPanel();drag=null;compareDrag=false;previewRequest++;previewJobId=null;previewTaskId=null;previewSequence=[];previewIndex=-1;restoreTaskPosition(preview);});
compareHandle.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.stopPropagation();e.preventDefault();compareDrag=true;compareHandle.setPointerCapture(e.pointerId);});
compareHandle.addEventListener('pointermove',e=>{if(!compareDrag)return;e.stopPropagation();const rect=compareFrame.getBoundingClientRect();setComparison((e.clientX-rect.left)/rect.width*100);});
compareHandle.addEventListener('pointerup',e=>{compareDrag=false;e.stopPropagation();});compareHandle.addEventListener('pointercancel',()=>compareDrag=false);
compareHandle.addEventListener('keydown',e=>{let value=comparePosition;if(e.key==='ArrowLeft')value-=e.shiftKey?10:1;else if(e.key==='ArrowRight')value+=e.shiftKey?10:1;else if(e.key==='Home')value=0;else if(e.key==='End')value=100;else return;e.preventDefault();e.stopPropagation();setComparison(value);});
document.addEventListener('keydown',e=>{
  if(!preview?.open||!previewJobId)return;
  if(e.target.closest?.('.compare-handle, #preview-rhtv'))return;
  if(e.key==='ArrowLeft'){e.preventDefault();navigatePreview(-1);}
  else if(e.key==='ArrowRight'){e.preventDefault();navigatePreview(1);}
});
previewStage.addEventListener('pointerdown',e=>{if(e.button!==0||previewImage.hidden)return;drag={x:e.clientX,y:e.clientY,left:previewStage.scrollLeft,top:previewStage.scrollTop};previewStage.setPointerCapture(e.pointerId);e.preventDefault();});
previewStage.addEventListener('pointermove',e=>{if(drag){previewStage.scrollLeft=drag.left+drag.x-e.clientX;previewStage.scrollTop=drag.top+drag.y-e.clientY;}});
previewStage.addEventListener('pointerup',()=>drag=null);previewStage.addEventListener('pointercancel',()=>drag=null);

let reportTimer;
document.addEventListener('input',e=>{if(e.target.id==='history-search'){clearTimeout(reportTimer);reportTimer=setTimeout(()=>{historyPage=1;updateHistory();},250);}});
document.addEventListener('change',e=>{
  if(e.target.id==='trend-grain'){reportGrain=e.target.value;updateDashboard().catch(error=>toast(error.message));}if(e.target.id==='range-preset'){const value=e.target.value,today=dateToday();if(value==='all'){$('#report-from').value='';$('#report-to').value='';}else if(value!=='custom'){const start=new Date(today+'T12:00:00+08:00');if(value==='month')$('#report-from').value=today.slice(0,7)+'-01';else{start.setUTCDate(start.getUTCDate()-(value==='week'?6:value==='30'?29:0));$('#report-from').value=start.toLocaleDateString('en-CA',{timeZone:'Asia/Shanghai'});}$('#report-to').value=today;}}if(['range-preset','report-from','report-to','history-model','history-batch','history-category'].includes(e.target.id)){if(e.target.id.startsWith('report-'))$('#range-preset').value='custom';if(page==='history'){historyPage=1;updateHistory();}else if(page==='dashboard')updateDashboard().catch(error=>toast(error.message));}});
