import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { personalReplyCard } from '../../api/src/personal-reply-app/card';

const host = 'https://personal-reply-host.invalid';
const origin = 'https://sharedmind.example';
const action = 'send_personal_reply';
const text = 'My own words <em>shown literally</em>.';
const start = { structuredContent:{status:'ready',replyUrl:origin+'/conversation/?id=example'}, _meta:{'sharedmind/personal-reply':{
  peer:{handle:'juniper',displayName:'Juniper Quinn'},request:'Will you bring your notebook?',replacesDraft:true,
  proof:'composer-proof',expiresAt:Math.floor(Date.now()/1000)+300,
}} };
test('a personal reply starts blank, requires owner typing and a second click, and sends exactly the reviewed wording',async({page})=>{
  await page.route(host+'/card',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:personalReplyCard(action,origin)}));
  await page.route(host+'/host',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:`<!doctype html><html lang="en">
    <title>Personal reply card test</title><main><iframe title="Personal reply" sandbox="allow-scripts" src="/card" style="width:100%;border:0;height:500px"></iframe></main>
    <script>
    const frame=document.querySelector("iframe");window.calls=[];
    window.addEventListener("message",event=>{
      if(event.source!==frame.contentWindow)return;
      const msg=event.data,send=data=>frame.contentWindow.postMessage({jsonrpc:"2.0",...data},"*");
      if(msg.method==="ui/initialize")send({id:msg.id,result:{protocolVersion:"2026-01-26",hostCapabilities:{serverTools:{}}}});
      else if(msg.method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:${JSON.stringify(start)}});
      else if(msg.method==="tools/call"){
        window.calls.push(msg.params);
        const args=msg.params.arguments;
        const result=args.action==="send"?{structuredContent:{status:"sent"}}:{structuredContent:{status:"review"},_meta:{"sharedmind/personal-reply":{proof:"reviewed-proof",text:args.text,reasons:["A review detail."]}}};
        send({id:msg.id,result});
      }
    });
    </script></html>`}));
  await page.goto(host+'/host');
  const card=page.frameLocator('iframe');
  await expect(card.getByRole('heading',{name:'Reply to Juniper Quinn (@juniper)'})).toBeVisible();
  await expect(card.getByText('Sending your own reply replaces the pending private draft for this message.')).toBeVisible();
  const editor=card.getByRole('textbox',{name:'Your personal reply'});
  await expect(editor).toHaveValue('');
  await expect(card.getByRole('button',{name:'Review my reply'})).toBeDisabled();
  await editor.fill(text);
  await card.getByRole('button',{name:'Review my reply'}).click();
  await expect(card.getByText(text,{exact:true})).toBeVisible();
  await expect(card.getByText('A review detail.')).toBeVisible();
  const send=card.getByRole('button',{name:'Send this wording to @juniper'});
  await send.evaluate(el=>(el as HTMLButtonElement).click());
  const calls=()=>page.evaluate(()=>(window as unknown as { calls: unknown[] }).calls);
  expect(await calls()).toEqual([{name:action,arguments:{action:'review',proof:'composer-proof',text}}]);
  const audit=await new AxeBuilder({page}).analyze();
  expect(audit.violations.filter(v=>v.impact==='serious'||v.impact==='critical')).toEqual([]);
  await send.click();
  await expect(card.getByRole('status')).toHaveText('Personal reply sent to @juniper.');
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(await calls()).toEqual([
    {name:action,arguments:{action:'review',proof:'composer-proof',text}},
    {name:action,arguments:{action:'send',proof:'reviewed-proof',text}},
  ]);
});
