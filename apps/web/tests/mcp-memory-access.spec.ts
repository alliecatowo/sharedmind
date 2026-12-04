import { expect, test } from '@playwright/test';
import { memoryCard } from '../../api/src/memory-app/card';

const host = 'https://memory-card.invalid';
const wording = 'A note with <b>literal wording</b>.';
test('a freshly saved note stays private until the owner chooses and confirms an exact reader', async ({page}) => {
  const initial = {structuredContent:{deduplicated:false},_meta:{'sharedmind/memory-access':{
    title:'Evening rehearsal',text:wording,pinned:false,expiresAt:Math.floor(Date.now()/1000)+180,shareable:true,
    readers:[
      {recipient:null,allowed:false,proof:'assistant-only'},
      {recipient:{id:'juniper',handle:'juniper',displayName:'Juniper'},allowed:false,proof:'juniper-only'},
    ],
  }}};
  await page.route(host+'/card',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:memoryCard('apply_memory_access','https://sharedmind.example')}));
  await page.route(host+'/host',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:`<!doctype html><html lang="en">
    <title>Memory access test</title><main><iframe title="Memory access" sandbox="allow-scripts" src="/card" style="width:100%;height:550px"></iframe></main>
    <script>const frame=document.querySelector('iframe');window.calls=[];
    window.addEventListener('message',event=>{
      if(event.source!==frame.contentWindow)return;
      const msg=event.data, send=value=>frame.contentWindow.postMessage({jsonrpc:'2.0',...value},'*');
      if(msg.method==='ui/initialize')send({id:msg.id,result:{protocolVersion:'2026-01-26',hostCapabilities:{serverTools:{}}}});
      else if(msg.method==='ui/notifications/initialized')send({method:'ui/notifications/tool-result',params:${JSON.stringify(initial)}});
      else if(msg.method==='tools/call'){
        window.calls.push(msg.params);
        send({id:msg.id,result:{structuredContent:{status:'applied'}}});
      }
    });</script></html>`}));
  await page.goto(host+'/host');
  const card=page.frameLocator('iframe');
  await expect(card.getByText(wording,{exact:true})).toBeVisible();
  await expect(card.getByRole('button',{name:'Confirm change'})).toBeDisabled();
  await expect(card.getByRole('status')).toContainText('Saved privately');
  await card.getByRole('combobox',{name:'Reader'}).selectOption('1');
  await expect(card.getByText(/Access is currently off for Juniper \(@juniper\) and their connected assistant/)).toBeVisible();
  const grant=card.getByRole('button',{name:'Grant this reader access'});
  await grant.evaluate(el=>(el as HTMLButtonElement).click());
  const calls=()=>page.evaluate(()=>(window as unknown as { calls: unknown[] }).calls);
  expect(await calls()).toEqual([]);
  await grant.click();
  await expect(card.getByRole('status')).toContainText('Granted access to Juniper (@juniper)');
  expect(await calls()).toEqual([{name:'apply_memory_access',arguments:{proof:'juniper-only'}}]);
});
