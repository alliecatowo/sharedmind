import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { projectReviewCard } from '../../api/src/project-app/card';

const origin = 'https://sharedmind.example';
const host = 'https://project-review.invalid';
const tool = 'publish_reviewed_project_update';
const text = 'Use the north entrance.\n<em>Exact wording</em>';
const result = {
  structuredContent: { status: 'ready', projectUrl: origin + '/projects/?id=fixture' },
  _meta: { 'sharedmind/project-update': {
    projectTitle: 'Field notes', ownerHandle: 'juniper', kind: 'decision', text, proof: 'signed-action',
    expiresAt: Math.floor(Date.now() / 1000) + 300,
  } },
};

test('reviews the exact destination and wording before a trusted click can publish', async ({ page }) => {
  await page.route(host + '/card', route => route.fulfill({
    contentType: 'text/html;charset=utf-8', body: projectReviewCard(tool, origin),
  }));
  await page.route(host + '/host', route => route.fulfill({
    contentType: 'text/html;charset=utf-8', body: `<!doctype html><html lang="en"><title>Project review test</title>
    <main><iframe title="Project review" sandbox="allow-scripts" src="/card" style="width:100%;height:440px;border:0"></iframe></main>
    <script>
    const frame=document.querySelector("iframe");window.calls=[];
    window.addEventListener("message",event=>{
      if(event.source!==frame.contentWindow)return;
      const message=event.data,send=data=>frame.contentWindow.postMessage({jsonrpc:"2.0",...data},"*");
      if(message.method==="ui/initialize")send({id:message.id,result:{protocolVersion:"2026-01-26",hostCapabilities:{serverTools:{}}}});
      if(message.method==="ui/notifications/initialized")send({method:"ui/notifications/tool-result",params:${JSON.stringify(result)}});
      if(message.method==="tools/call"){
        window.calls.push(message.params);
        send({id:message.id,result:{structuredContent:{entryId:"entry",version:1,revision:2}}});
      }
    });
    </script></html>`,
  }));
  await page.goto(host + '/host');
  const card = page.frameLocator('iframe');
  await expect(card.getByText('Decision for Field notes (owned by @juniper)')).toBeVisible();
  await expect(card.locator('blockquote')).toHaveText(text);
  await expect(card.getByText('Current and future members, their connected assistants, and anyone with an active project reader key can read this entry.')).toBeVisible();
  await expect(card.getByRole('link')).toHaveAttribute('href', result.structuredContent.projectUrl);
  const add = card.getByRole('button', { name: 'Add to project' });
  await add.evaluate(el => (el as HTMLButtonElement).click());
  const calls = () => page.evaluate(() => (window as unknown as { calls: unknown[] }).calls);
  expect(await calls()).toEqual([]);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await card.getByRole('button', { name: 'Keep private' }).click();
  await expect(card.getByRole('status')).toHaveText('Kept private. The project did not change.');
  expect(await calls()).toEqual([]);
  await page.reload();
  await add.click();
  await expect(card.getByRole('status')).toHaveText('Added to the project.');
  expect(await calls()).toEqual([{ name: tool, arguments: { proof: 'signed-action', text } }]);
  await expect(card.getByRole('button')).toHaveCount(0);
});

const projectId='17bf7890-672e-4eeb-9a88-e98cecd72e6f';
const entryId='418ed147-c618-4bee-b6c9-ee21705525fc';
const source=origin+'/projects/?id='+projectId+'#entry-'+entryId;
type CardCall={name:string;arguments:Record<string,unknown>};
function reviewed(version:number,text:string) {
  return {structuredContent:{status:'ready',projectUrl:source},_meta:{'sharedmind/project-update':{
    operation:'edit',projectId,entryId,expectedVersion:version,kind:'decision',projectTitle:'Field notes',ownerHandle:'juniper',
    authorHandle:'juniper',editorHandle:version===1?'juniper':'moss',previousText:version===1?'North entrance.':'East entrance.',
    text,proof:'proof-'+version,expiresAt:Math.floor(Date.now()/1000)+300,
  }}};
}
async function mountRevision(page:import('@playwright/test').Page, callback:(call:CardCall)=>object) {
  await page.exposeFunction('performTool',callback);
  await page.route(host+'/card',route=>route.fulfill({contentType:'text/html',body:projectReviewCard(tool,origin)}));
  await page.route(host+'/host',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><title>Review fixture</title><iframe sandbox="allow-scripts" title="Review" style="width:100%;height:680px" src="/card"></iframe>
    <script>const frame=document.querySelector('iframe'); window.addEventListener('message',async e=>{
      if(e.source!==frame.contentWindow)return;
      const m=e.data;const send=data=>frame.contentWindow.postMessage({jsonrpc:'2.0',...data},'*');
      if(m.method==='ui/initialize')send({id:m.id,result:{protocolVersion:'2026-01-26',hostCapabilities:{serverTools:{}}}});
      if(m.method==='ui/notifications/initialized')send({method:'ui/notifications/tool-result',params:${JSON.stringify(reviewed(1,'South entrance.'))}});
      if(m.method==='tools/call')send({id:m.id,result:await window.performTool(m.params)});
    });</script>`}));
  await page.goto(host+'/host');
  return page.frameLocator('iframe');
}

test('a standalone revision keeps the draft across a stale confirmation and requires a fresh review and new click', async({page})=>{
  const calls:CardCall[]=[];
  const card=await mountRevision(page,call=>{
    calls.push(call);
    if(call.name==='get_project_context'){
      const latest={id:entryId,version:2,kind:'decision',text:'East entrance.',author:{handle:'juniper'},updatedBy:{handle:'moss'}};
      const cursor={atRevision:5,beforeRevision:3};
      return {structuredContent:{projectId,role:'owner',revision:5,entries:call.arguments.cursor?[latest]:[],nextCursor:call.arguments.cursor?null:cursor}};
    }
    if(call.name==='review_project_edit')return reviewed(2,call.arguments.text as string);
    if(call.name===tool)return call.arguments.proof==='proof-1'?{isError:true}:{structuredContent:{entryId,version:3,revision:6}};
    throw new Error('Unexpected tool '+call.name);
  });
  const save=card.getByRole('button',{name:'Save revision'});
  await expect(card.getByText('North entrance.',{exact:true})).toBeVisible();
  await expect(card.getByText('South entrance.',{exact:true})).toBeVisible();
  await expect(card.getByRole('link')).toHaveAttribute('href',source);
  await save.click();
  const draft=card.getByRole('textbox',{name:'Your proposed wording'});
  await expect(draft).toHaveValue('South entrance.');
  await expect(card.getByText('East entrance.',{exact:true})).toBeVisible();
  await expect(card.getByText('Version 2 · Written by @juniper · Last edited by @moss')).toBeVisible();
  await expect(save).toHaveCount(0);
  expect(await card.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(calls.map(c=>c.name)).toEqual([tool,'get_project_context','get_project_context']);
  await draft.fill('South entrance by the fountain.');
  await card.getByRole('button',{name:'Review revision'}).click();
  await expect(save).toBeFocused();
  await expect(card.getByText('South entrance by the fountain.',{exact:true})).toBeVisible();
  expect(calls.at(-1)).toEqual({name:'review_project_edit',arguments:{projectId,entryId,expectedVersion:2,text:'South entrance by the fountain.',idempotencyKey:expect.any(String)}});
  await save.click();
  await expect(card.getByRole('status')).toHaveText('Revision saved as version 3.');
  expect(calls.at(-1)).toEqual({name:tool,arguments:{proof:'proof-2',text:'South entrance by the fountain.'}});
});
test('a standalone revision drops cached wording if a fresh read is refused',async({page})=>{
  const card=await mountRevision(page,()=>({isError:true}));
  await card.getByRole('button',{name:'Save revision'}).click();
  await expect(card.getByRole('status')).toContainText('could not be verified');
  await expect(card.locator('#current')).toBeEmpty();
  await expect(card.locator('#wording')).toBeEmpty();
  await expect(card.locator('#proposal')).toHaveValue('');
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByRole('link')).toHaveAttribute('href',source);
});

test('an access failure from the host clears the open edit even while its confirmation is in flight',async({page})=>{
  let finish:(value:object)=>void=()=>{};
  const calls:CardCall[]=[];
  const card=await mountRevision(page,call=>{
    calls.push(call);
    return new Promise(resolve=>{finish=resolve;});
  });
  await card.getByRole('button',{name:'Save revision'}).click();
  await expect.poll(()=>calls.length).toBe(1);
  const notify=(result:object)=>page.evaluate(result=>document.querySelector('iframe')!.contentWindow!.postMessage({
    jsonrpc:'2.0',method:'ui/notifications/tool-result',params:result,
  },'*'),result);
  await notify({isError:true});
  await expect(card.getByRole('status')).toContainText('review is unavailable');
  await expect(card.locator('#current')).toBeEmpty();
  await expect(card.locator('#wording')).toBeEmpty();
  finish({structuredContent:{entryId,version:2,revision:5}});
  await notify(reviewed(1,'South entrance.'));
  await expect(card.getByRole('status')).toContainText('review is unavailable');
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByRole('link')).toHaveAttribute('href',source);
  expect(calls).toHaveLength(1);
});
