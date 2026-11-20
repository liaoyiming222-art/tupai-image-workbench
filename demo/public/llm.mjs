export const LLM_BASE='https://llm.runninghub.ai';
export const LLM_MODEL='openai/gpt-6.1-sol-saver';
export const DEFAULT_LLM_INSTRUCTION='你是图片生成提示词优化专家。请在不改变原意的前提下，把用户给出的图片编辑提示词改写得更清晰、具体、利于生图模型执行。硬性要求：1) 原样保留所有「@图片N」引用，不得新增、删除或改动编号；2) 保留输出比例等硬性约束；3) 不得虚构原提示词中没有的画面元素，不得更换主体对象；4) 只输出优化后的提示词正文，不要解释、标题或引号。';
const references=text=>[...new Set([...(text.match(/@图片[0-9]+/g)||[]),...(text.match(/第[0-9]+张输入图片/g)||[])])];
export function validateOptimized(original,optimized){
  if(typeof optimized!=='string'||!optimized.trim())throw new Error('LLM 未返回有效提示词');
  const text=optimized.trim();
  if(text.length>20000)throw new Error('LLM 返回提示词超过 20000 字符');
  const before=new Set(references(original));
  for(const token of references(text))if(!before.has(token))throw new Error(`LLM 优化结果引用了不存在的输入：${token}`);
  for(const token of before)if(!text.includes(token))throw new Error(`LLM 优化结果丢失了输入引用：${token}`);
  return text;
}
export async function optimizePrompt({baseUrl=LLM_BASE,apiKey,instruction=DEFAULT_LLM_INSTRUCTION,prompt,timeoutMs=120000}){
  const url=new URL(baseUrl);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('LLM 接口地址无效');
  let response;
  try{
    response=await fetch(baseUrl.replace(/\/$/,'')+'/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({model:LLM_MODEL,stream:false,messages:[{role:'system',content:instruction},{role:'user',content:prompt}]}),signal:AbortSignal.timeout(timeoutMs),redirect:'error'});
  }catch(error){throw new Error(`LLM 连接失败或超时（${error.cause?.code||error.name}）`);}
  if(!response.ok)throw new Error(`LLM 返回 HTTP ${response.status}，请检查 Key 权限与余额`);
  let data;try{data=await response.json();}catch{throw new Error('LLM 没有返回有效 JSON');}
  return validateOptimized(prompt,data.choices?.[0]?.message?.content);
}