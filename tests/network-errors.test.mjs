import test from 'node:test';
import assert from 'node:assert/strict';
import {uploadImages,requestJson,UncertainError} from '../lib/providers.mjs';
const input={global:'图片1',mime:'image/png',file:'test.png',bytes:Buffer.from('fixture')};
test('上传联网权限拒绝直接说明阶段与原因，不当作超时或重复提交',async()=>{
 const original=globalThis.fetch;let count=0;
 try{globalThis.fetch=async()=>{count++;throw new TypeError('fetch failed',{cause:{code:'EACCES'}});};
  await assert.rejects(uploadImages('https://example.invalid','test-key',[input]),/图片1素材上传失败.*联网权限.*EACCES/);assert.equal(count,1);
 }finally{globalThis.fetch=original;}
});
test('素材上传瞬断可重试，提交模型连接不确定只提交一次',async()=>{
 const original=globalThis.fetch;let count=0;
 try{globalThis.fetch=async()=>{count++;if(count===1)throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}});return new Response(JSON.stringify({code:0,data:{download_url:'https://example.invalid/test.png'}}));};
  assert.equal((await uploadImages('https://example.invalid','test-key',[input])).length,1);assert.equal(count,2);
  count=0;globalThis.fetch=async()=>{count++;throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}});};
  await assert.rejects(requestJson('https://example.invalid/submit',{},1000,true),UncertainError);assert.equal(count,1);
 }finally{globalThis.fetch=original;}
});
