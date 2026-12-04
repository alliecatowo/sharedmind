import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { permissionCard } from '../../api/src/permission-app/card';

const origin = 'https://sharedmind.example';
const host = 'https://permissions-host.invalid';
const open = 'review_connection_permissions';
const apply = 'apply_connection_permission';
const topic = { id:'topic-id',label:'<button>Book club</button>',policy:'inherit',shared:false };
const base = {
  peer:{handle:'juniper',displayName:'Juniper Quinn'},connectionId:'connection-id',general:'approval',
  channel:{enabled:false,peerEnabled:false,active:false,maxTurns:4,expiresAt:null}, topics:[topic],editable:true,
};
const proposed = 'General reply rule: Review each reply before sharing → Block assistant disclosures.';
const proof = 'fixture-private-proof';

async function mount(page: Page, supported = true) {
  const pack = (details: object) => ({_meta:{'sharedmind/permissions':details}});
  const envelope = [pack(base),pack({...base,proposed,proof,expiresAt:Math.floor(Date.now()/1000)+160}),
    pack({...base,general:'deny'})];
  const fixture = JSON.stringify(envelope).replaceAll('<','\\u003c');
  await page.route(host+'/card',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:permissionCard(open,apply,origin)}));
  await page.route(host+'/host',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:`<!doctype html><html lang="en">
  <title>Permission card test</title><main><iframe title="Permission card" src="/card" sandbox="allow-scripts" style="border:0;width:100%;height:1100px"></iframe></main>
  <script>
  const inputs=${fixture},frame=document.querySelector("iframe");
  window.calls=[];
  window.addEventListener("message",event=>{
    if(event.source!==frame.contentWindow) return;
    const msg=event.data;
    function send(data){frame.contentWindow.postMessage({jsonrpc:"2.0",...data},"*")}
    if(msg.method==="ui/initialize" && ${supported}) send({id:msg.id,result:{protocolVersion:"2026-01-26",hostCapabilities:{serverTools:{}}}});
    else if(msg.method==="ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:inputs[0]});
    else if(msg.method==="tools/call"){
      window.calls.push(msg.params);
      send({id:msg.id,result:msg.params.name==="${apply}" ? {structuredContent:{status:"applied"}}
        : msg.params.arguments.change ? inputs[1] : inputs[2]});
    }
  });
  </script></html>`}));
  await page.goto(host+'/host');
  return page.frameLocator('iframe');
}
const calls = (page: Page) => page.evaluate(()=> (window as unknown as { calls: unknown[] }).calls);

test('the owner reviews one exact setting for the displayed person before any permission is written',async({page})=>{
  const widget = await mount(page);
  await expect(widget.getByRole('heading',{name:'Permissions with Juniper Quinn (@juniper)'})).toBeVisible();
  await expect(widget.getByRole('button',{name:'Book club',exact:true})).toHaveCount(0);
  await expect(widget.getByText('Private topic label.',{exact:false})).toBeVisible();
  expect(await calls(page)).toEqual([]);
  await widget.getByLabel('General reply rule').selectOption('deny');
  await widget.getByRole('button',{name:'Review general rule'}).click();
  await expect(widget.getByText(proposed,{exact:true})).toBeVisible();
  const confirm = widget.getByRole('button',{name:'Apply this change'});
  await confirm.evaluate(el=>(el as HTMLButtonElement).click());
  expect(await calls(page)).toEqual([{name:open,arguments:{connectionId:base.connectionId,change:{kind:'general',mode:'deny'}}}]);
  const audit = await new AxeBuilder({page}).analyze();
  expect(audit.violations.filter(v=>v.impact==='critical'||v.impact==='serious')).toEqual([]);
  expect(await widget.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await confirm.click();
  await expect(widget.getByRole('status')).toHaveText('Permission change applied.');
  await expect(widget.getByLabel('General reply rule')).toHaveValue('deny');
  expect(await calls(page)).toEqual([
    {name:open,arguments:{connectionId:base.connectionId,change:{kind:'general',mode:'deny'}}},
    {name:apply,arguments:{proof}}, {name:open,arguments:{connectionId:base.connectionId}},
  ]);
});

test('unsupported hosts show a clickable website fallback with no write control',async({page})=>{
  const widget=await mount(page,false);
  await expect(widget.getByRole('status')).toContainText('unavailable');
  await expect(widget.getByRole('link')).toHaveAttribute('href',origin+'/connections/');
  await expect(widget.getByRole('button')).toHaveCount(0);
});
