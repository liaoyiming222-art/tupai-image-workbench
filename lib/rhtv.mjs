import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {contained} from './core.mjs';
import {loadInputs} from './providers.mjs';

export const canvasModel = 'image-image-rhart-image-g-2.6-official-token-sunburst-edit';
export const canvasModelName = '全能图片 G2.6 高品质版';
const execute = promisify(execFile);
const committed = new Set(['CREATED', 'ATTACHED', 'APPLIED', 'NOOP']);
const rejected = new Set(['FAILED', 'REJECTED', 'CANCELLED']);
const numericId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const nodeId = value => typeof value === 'string' && /^[\w-]+$/.test(value);
export const canvasUrl = id => numericId(id) ? `https://rhtv.runninghub.cn/projects/canvas/${id}` : null;

function operationId() {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 15) | 112;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
}

const nodeHooks = ['NODE_OPTIONS', 'NODE_PATH', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE', 'NODE_TLS_REJECT_UNAUTHORIZED'];
export function cliEnvironment(source = process.env) {
  const env = {...source};
  // Windows PowerShell must resolve its own modules for rhTV's ACL and credential scripts.
  for (const name of Object.keys(env)) {
    if (nodeHooks.includes(name.toUpperCase()) || name.toUpperCase() === 'PSMODULEPATH') delete env[name];
  }
  return env;
}
// First meaningful stderr line, bounded for inline display.
export function cliStderrDetail(stderr) {
  const line = String(stderr || '').replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)
    .map(row => row.trim()).find(Boolean) || '';
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

export async function canvasCli(args, {timeout = 660_000} = {}) {
  const entry = path.join(os.homedir(), '.runninghub-canvas', 'bin', 'rhtvcli.mjs');
  if (!fs.existsSync(entry)) throw Error('未找到 rhTV CLI，请先安装官方 Windows 客户端。');
  const env = cliEnvironment();
  let output, stderr = '', failed = false;
  try {
    ({stdout:output} = await execute(process.execPath, [entry, ...args], {
      env, windowsHide:true, encoding:'utf8', timeout, maxBuffer:2*1024*1024
    }));
  } catch (error) {
    output = error.stdout;
    stderr = String(error.stderr || '');
    failed = true;
  }
  const records = String(output || '').split(/\r?\n/).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const record = records.at(-1);
  const detail = cliStderrDetail(stderr);
  if (!record || (failed && !record.error && !record.status)) {
    const hint = stderr.includes('INSTALLED_RELEASE_CHANGED')
      ? 'rhTV CLI 启动校验失败。请检查用户目录下 .runninghub-canvas 是否仅当前用户可访问，以及官方客户端是否完整。'
      : 'rhTV CLI 未返回可确认的结果。';
    const error = Error(detail ? `${hint} CLI 原始输出：${detail}` : hint);
    error.stderr = stderr;
    throw error;
  }
  const code = record.error?.code || record.data?.error?.code;
  if (code) {
    const messages = {
      AUTH_REQUIRED:'请先在 rhTV CLI 登录并完成浏览器授权。',
      ACCOUNT_AUTHORIZATION_REQUIRED:'rhTV 授权已失效，请重新登录。',
      SYSTEM_CREDENTIALS_UNAVAILABLE:'rhTV 无法读写 Windows 凭据，请检查 PowerShell 和系统凭据服务。',
      FEATURE_DISABLED:'当前 rhTV 站点未开放此画布能力。',
      SERVER_OWNED_FIELD:'rhTV 拒绝修改由服务端管理的模型参数。'
    };
    const error = Error(messages[code] ?? `rhTV 操作未通过（${/^[A-Z_0-9]+$/.test(code) ? code : 'CLI_ERROR'}）${detail ? `：${detail}` : ''}`);
    error.code = code;
    error.stderr = stderr;
    throw error;
  }
  return record;
}

export function canvasInputs(job, includeResult, maxImages = 16) {
  const mapping = job.plan?.mapping;
  if (!mapping?.length || typeof job.plan?.prompt !== 'string' || !job.plan.prompt.trim()) {
    throw Error('该版本没有可用的历史素材或发送提示词。');
  }
  // Check files one at a time so large references do not accumulate in memory.
  const files = mapping.map((row, index) => {
    const name = path.basename(row.file || row.global || '素材');
    const expected = job.inputHashes?.find(item => item.local === row.local)?.hash;
    let found;
    try { [found] = loadInputs({mapping:[row]}, 1, job.folder); }
    catch { throw Error(`找不到可上传的素材「${name}」，请检查原文件及其路径。`); }
    if (expected && expected !== found.hash) throw Error(`素材「${name}」与该次生成时不同。请恢复原素材后重试。`);
    return {file:row.file, name, hash:found.hash, historical:!!expected,
      label:`${String(index+1).padStart(2,'0')} ${index ? '参考图' : '主图'} · ${name}`};
  });
  if (files.length > maxImages) throw Error(`当前画布模型最多接受 ${maxImages} 张输入图片。`);
  if (includeResult) {
    try {
      const root = fs.realpathSync(job.folder);
      const resultDir = fs.realpathSync(path.join(root,'AI'));
      const file = fs.realpathSync(job.resultPath);
      if (!contained(root,resultDir) || !contained(resultDir,file) || files.some(row=>row.file===file)) throw Error();
      if (!fs.statSync(file).isFile()) throw Error();
      const {hash} = loadInputs({mapping:[{file}]},1,root)[0];
      files.push({file, name:path.basename(file), hash, label:'对照 · 当前成品', comparison:true});
    } catch { throw Error('当前成品不可读取，取消勾选附带成品后可继续。'); }
  }
  return files;
}

export function canvasStatus(handoff, running, binding) {
  if (!handoff) return {status:'new',url:canvasUrl(binding?.project)};
  return {
    status:running ? 'running' : handoff.done ? 'ready' : 'paused',
    stage:handoff.stage, uploaded:handoff.media.length, total:handoff.hashes.length,
    includeResult:handoff.includeResult, error:handoff.error, url:canvasUrl(binding?.project ?? handoff.project)
  };
}

export async function sendToCanvas(job, handoff, binding, save, cli) {
  const projectArgs = () => ['--project', binding.project];
  const account = (await cli(['account','--json'])).data;
  if (account?.site !== 'cn' || !numericId(account.actor?.userId)) throw Error('请在 rhTV CLI 登录 RunningHub 国内站后重试。');
  if (binding.actor && binding.actor !== account.actor.userId) throw Error('请切回创建这张画布时使用的 rhTV 账号。');
  binding.actor = account.actor.userId;
  const model = await cli(['model','get',canvasModel,'--type','image']);
  const max = model.schema?.properties?.imageUrls?.maxNum;
  if (!model.available || !Number.isInteger(max) || !model.schema?.properties?.prompt) throw Error('国内站当前无法使用所选图生图模型。');
  const files = canvasInputs(job,handoff.includeResult,max);
  if (files.some((file,i)=>file.hash!==handoff.hashes[i]) || files.length!==handoff.hashes.length) {
    throw Error('素材在确认后发生变化。请恢复最初确认的文件再继续。');
  }
  const prompt = job.plan.prompt.replace(/@图片(\d+)/g,'第$1张输入图片');
  const promptLimit = model.schema.properties.prompt.maxLength;
  if (Number.isInteger(promptLimit) && prompt.length > promptLimit) throw Error('该版本的提示词超过画布模型长度限制。');
  save();

  async function step(key, stage, args, accept, operation = false, audit = handoff) {
    handoff.stage = stage;
    const pending = audit.pending;
    if (pending && pending.key !== key) throw Error('交接记录不一致，请检查原画布。');
    const id = pending?.id || operationId();
    audit.pending = {id,key};
    save();
    let record;
    if (pending) {
      record = operation
        ? await cli(['operation','get','--operation-id',id])
        : (await cli(['command','--canvas-id',binding.project,'--command-id',id,'--json']));
      let status = (record.data ?? record).status;
      if (key.startsWith('upload-') && ['PAUSED','PARTIAL'].includes(status)) {
        record = await cli(['operation','resume','--operation-id',id]);
      }
    } else {
      record = await cli([...args, operation ? '--operation-id' : '--command-id',id]);
    }
    const result = record.data ?? record;
    const status = result.status ?? result._rh?.outcome;
    if (rejected.has(status) && !result.projectUuid && !result.nodeKey && !result.partial) {
      audit.pending = null;
      save();
      throw Error(`rhTV 已确认该步骤未完成（${status}）。可以继续交接。`);
    }
    if (!committed.has(status) || !accept(result)) {
      throw Error('该步骤尚未确认完成。继续时会先查询原操作，避免重复创建。');
    }
    audit.pending = null;
    save();
  }

  if (!binding.project) await step('project','创建需求画布',
    ['project','create',path.basename(job.folder).slice(0,100),'--description','图派需求画布'],
    r => numericId(r.projectUuid) && (binding.project = r.projectUuid), true, binding);

  if (handoff.y === undefined) {
    let cursor;
    let bottom = 0;
    const cursors = new Set();
    do {
      const page = await cli(['node','list','--limit','50',...projectArgs(),...(cursor?['--cursor',cursor]:[])]);
      if (!Array.isArray(page.items)) throw Error('无法读取画布布局，请稍后继续。');
      for (const item of page.items) {
        const y = item.data?.position?.y, height = item.data?.size?.height;
        if (Number.isFinite(y)) bottom = Math.max(bottom,y+(Number.isFinite(height)?height:290));
      }
      cursor = page.pagination?.hasMore ? page.pagination.nextCursor : null;
      if (page.pagination?.hasMore && (!cursor || cursors.has(cursor))) throw Error('画布布局分页不完整，请稍后继续。');
      cursors.add(cursor);
    } while (cursor);
    handoff.y = Math.max(bottom+80,binding.nextY??40);
    binding.nextY = handoff.y+files.length*290+120;
    save();
  }

  for (let i=handoff.media.length; i<files.length; i++) {
    const file = files[i];
    await step(`upload-${i}`,'上传素材',
      ['upload',file.label,'--file',file.file,'--type','image','--x','40','--y',String(handoff.y+i*290),...projectArgs()],
      r => nodeId(r.nodeKey) && handoff.media.push(r.nodeKey), true);
  }

  if (!handoff.node) await step('node','创建图生图节点',
    ['node','create','图生图 · 继续编辑','--type','image','--x','560','--y',String(handoff.y),...projectArgs()],
    r => nodeId(r.nodeKey ?? r.results?.[0]?.nodeKey) && (handoff.node = r.nodeKey ?? r.results[0].nodeKey));

  const inputs = handoff.media.filter((_,i)=>!files[i].comparison);
  const target = 'id:'+handoff.node;
  if (!handoff.connected) await step('connect','连接素材',
    ['node','connect',target,...inputs.flatMap(id=>['--left','id:'+id]),...projectArgs()],
    () => (handoff.connected=true));

  if (!handoff.configured) await step('configure','写入提示词',
    ['node','update',target,'--model',canvasModel,'--prompt='+prompt,...projectArgs()],
    () => (handoff.configured=true));

  handoff.stage = '核对画布';
  save();
  const node = await cli(['node','get',target,'--include','inputs,params',...projectArgs()]);
  const data = node.items?.[0]?.data ?? node.data;
  const linked = data?.inputs?.map(edge=>edge.sourceNodeKey);
  if (data?.model?.modelCode !== canvasModel || data?.params?.prompt !== prompt ||
      data?.status !== 'idle' || JSON.stringify(linked) !== JSON.stringify(inputs)) {
    throw Error('画布回读时发现模型、提示词或图片顺序不一致。请打开画布核对。');
  }
  if (!handoff.grouped) await step('group','归入任务分组',
    ['group','create',`${job.taskNumber || '任务'} · ${job.versionLabel || job.id.slice(0,8)}`,
      '--x','20','--y',String(handoff.y-30),'--width','960','--height',String(files.length*290+40),
      ...[...handoff.media,handoff.node].flatMap(id=>['--node','id:'+id]),...projectArgs()],
    () => (handoff.grouped=true));
  handoff.done = true;
  save();
}
