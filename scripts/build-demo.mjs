import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),out=path.join(root,'demo','public'),check=process.argv.includes('--check');
const files=new Map();
for(const file of ['app.js','style.css','finishing.css','icon.svg'])files.set(file,fs.readFileSync(path.join(root,'public',file),'utf8'));
files.set('transport.mjs',fs.readFileSync(path.join(root,'demo/src/transport.mjs'),'utf8').replaceAll('../../lib/','./'));
files.set('demo.css',fs.readFileSync(path.join(root,'demo/src/demo.css'),'utf8'));
files.set('layout.mjs',fs.readFileSync(path.join(root,'demo/src/layout.mjs'),'utf8'));
for(const file of ['task-plan.mjs','catalog.mjs','reporting.mjs','quality.mjs','resolution.mjs'])files.set(file,fs.readFileSync(path.join(root,'lib',file),'utf8'));
let html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
html=html.replace('图派 · 本地作图工作台','图派 · 在线演示版').replace('</head>','<meta name="description" content="图派 AI 批量作图工作台在线演示：使用示例体验导入、图片编号映射、模型选择、队列和结果归档。"><link rel="stylesheet" href="/demo.css"></head>').replace('<body>','<body class="demo-mode">');
html=html.replace(/<div class="sidebar-note">.*?<\/div>/,'<details class="demo-info" open><summary><span class="live-dot"></span><span class="demo-title">在线演示版</span><span class="demo-mobile-title">演示</span><span class="demo-menu-chevron" aria-hidden="true">⌄</span></summary><div class="demo-info-content"><p>使用示例素材与模拟结果，真实作图请使用本地版。</p><a class="button small demo-download" href="https://github.com/liaoyiming222-art/tupai-image-workbench/releases/latest" target="_blank" rel="noopener">获取本地版 ↗</a><button class="demo-reset" data-action="reset-demo">重置演示</button></div></details>');
html=html.replace('</body>','<script type="module" src="/layout.mjs"></script></body>');
html=html.replace('在你的电脑上运行','交互演示 · 模拟执行').replace('读取本地需求<br>结果回存原文件夹','体验作图流程<br>示例素材与模拟结果').replace('素材留在本地 · 生成时发送至 RunningHub','演示素材 · 未调用真实生图接口').replace('图派 · 本地作图工作台','图派 · 在线演示版').replace('本地服务已连接','模拟环境已就绪');
files.set('index.html',html);
function scene(kind,result){
 const wall=kind==='living'?'#eee9dc':'#e5e9df',fabric=result?'#faf8ef':'#a5b7a0',wood='#a47d50';
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640"><defs><linearGradient id="w" x2="0" y2="1"><stop stop-color="${wall}"/><stop offset="1" stop-color="#d9d3c3"/></linearGradient><linearGradient id="f" y2="1" x2="0"><stop stop-color="#d1bea1"/><stop offset="1" stop-color="#b69c7b"/></linearGradient><filter id="s"><feGaussianBlur stdDeviation="7"/></filter></defs><rect width="960" height="640" fill="url(#w)"/><path d="M0 430H960V640H0Z" fill="url(#f)"/><g stroke="#aa9171" opacity=".28"><path d="M0 500H960M0 590H960M120 430L15 640M330 430L290 640M550 430L590 640M780 430L900 640"/></g><rect x="570" y="75" width="290" height="330" rx="3" fill="#bed1cc"/><path d="M570 210H860M715 75V405" stroke="#faf9ef" stroke-width="12"/><path d="M582 75H650L635 410H568ZM790 75H860L867 410H806Z" fill="${fabric}"/><g stroke="#627a62" stroke-width="3" opacity=".18"><path d="M591 85L585 397M615 85L607 398M638 85L627 397M809 85L820 397M833 85L845 397"/></g><ellipse cx="474" cy="537" rx="280" ry="39" fill="#765e42" opacity=".18" filter="url(#s)"/><path d="M160 475L725 473L800 575L108 575Z" fill="#e9e2d3"/><g>${kind==='living'?'<rect x="98" y="290" width="345" height="160" rx="30" fill="#627c66"/><rect x="78" y="370" width="385" height="105" rx="28" fill="#718d73"/><path d="M98 383H444M270 300V382" stroke="#4f6a56" stroke-width="4"/><rect x="112" y="462" width="15" height="34" fill="#64533c"/><rect x="413" y="462" width="15" height="34" fill="#64533c"/><path d="M120 335L170 318L190 378L135 388Z" fill="#d8c6a5"/>':'<g fill="#687e63"><rect x="195" y="310" width="88" height="130" rx="24"/><rect x="653" y="310" width="88" height="130" rx="24"/></g><path d="M212 430L200 530M268 430L280 530M668 430L655 530M724 430L740 530" stroke="#665846" stroke-width="12"/>'}</g><ellipse cx="490" cy="430" rx="145" ry="45" fill="${wood}"/><path d="M355 428V445C355 505 625 505 625 445V428" fill="#876443"/><path d="M390 456L367 550M588 456L611 550" stroke="#705438" stroke-width="16"/><ellipse cx="490" cy="426" rx="145" ry="43" fill="#bb9463"/><path d="M477 386H507L502 426H482Z" fill="#e6e3d7"/><path d="M492 390V343M492 365Q458 340 463 328Q490 330 492 352M492 371Q523 340 528 348Q527 370 492 383" stroke="#698365" stroke-width="5" fill="#829875"/><rect x="175" y="109" width="178" height="123" rx="3" fill="#a78f6d"/><rect x="183" y="117" width="162" height="107" fill="#f4f0e3"/><path d="M195 203L235 155L275 182L326 138V212H195Z" fill="#91a28c"/><circle cx="292" cy="144" r="14" fill="#c6ad73"/><path d="M80 476V185Q80 156 115 156" stroke="#6c6956" stroke-width="7" fill="none"/><path d="M95 155H143L163 194H76Z" fill="#e3d4b0"/><rect x="18" y="600" width="294" height="26" rx="6" fill="#fff" opacity=".7"/><text x="31" y="618" font-family="sans-serif" font-size="13" fill="#6c7566">TUPAI DEMO · ${result?'PRESET RESULT':'SOURCE ILLUSTRATION'}</text></svg>`;
}
for(const kind of ['living','dining'])for(const result of [false,true])files.set('assets/'+kind+(result?'-result':'-original')+'.svg',scene(kind,result));
let mismatch=0;
for(const [name,content] of files){const dest=path.join(out,name);if(check){if(!fs.existsSync(dest)||fs.readFileSync(dest,'utf8')!==content){console.error('演示产物未同步：'+name);mismatch++;}}else{fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,content);}}
if(check && fs.existsSync(out)){
  for(const entry of fs.readdirSync(out,{recursive:true,withFileTypes:true})){
    if(entry.isDirectory())continue;
    const name=path.relative(out,path.join(entry.parentPath,entry.name)).split(path.sep).join('/');
    if(!files.has(name)){console.error('演示发布目录含多余文件：'+name);mismatch++;}
  }
}
if(mismatch)process.exit(1);
console.log(check?'演示产物与源码一致':`已生成 ${files.size} 个演示静态文件：demo/public`);
