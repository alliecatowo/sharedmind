import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { projectTaskPrompt } from '../../../shared/project-follow';
import { workspaceCard } from '../../api/src/project-workspace/card';

const host = 'https://workspace-harness.invalid';
const origin = 'https://sharedmind.example';
const projectId = '17bf7890-672e-4eeb-9a88-e98cecd72e6f';
const entryId = '418ed147-c618-4bee-b6c9-ee21705525fc';
const url = origin + '/projects/?id=' + projectId;
const author = { displayName: 'Juniper', handle: 'juniper', agentId: 'juniper-id' };
const entry = { id: entryId, kind: 'decision', text: 'Print the field guide on recycled stock.', version: 1, author, updatedBy: author };
const project = {
  projectId, url, title: 'Field guide', role: 'editor', revision: 3,
  entries: [entry, { ...entry, id: 'brief-id', kind: 'brief', text: 'A pocket edition for the walk.' }],
  nextCursor: { atRevision: 3, beforeRevision: 2 }, omittedCount: 1,
};
const directory = { view: 'directory', writeScope: true, projects: [{ id: projectId, title: project.title, revision: project.revision, role: project.role }], url: origin + '/projects/' };
type Call = { name: string; arguments: Record<string, unknown> };
type Result = { structuredContent: object; _meta?: object } | { isError: true };

async function hostWorkspace(page: Page, initial: object, call: (params: Call) => Result | Promise<Result>, serverTools = true, hostContext: object = {}) {
  const messages: { text: string; options: object }[] = [];
  await page.exposeFunction('workspaceHostCall', call);
  await page.exposeFunction('workspaceHostMessage', (text: string, options: object) => { messages.push({ text, options }); return {}; });
  await page.route(host + '/card', route => route.fulfill({ contentType: 'text/html', body: workspaceCard(origin) }));
  await page.route(host + '/host', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Project workspace</title>
    <style>body{margin:0}iframe{display:block;border:0;width:100%;height:860px}</style>
    <main><iframe title="SharedMind project workspace" sandbox="allow-scripts" src="/card"></iframe></main>
    <script>
    const frame = document.querySelector("iframe");
    const send = data => frame.contentWindow.postMessage({jsonrpc:"2.0",...data},"*");
    window.addEventListener("message", async event => {
      if(event.source !== frame.contentWindow) return;
      const m = event.data;
      if (m.method === "ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostContext:${JSON.stringify(hostContext)},hostCapabilities:${serverTools ? '{serverTools:{},message:{text:{}},experimental:{"openai/message":{}}}' : '{}'}}});
      if (m.method === "ui/notifications/initialized") send({method:"ui/notifications/tool-result",params:{structuredContent:${JSON.stringify(initial)}}});
      if (m.method === "tools/call") send({id:m.id,result:await window.workspaceHostCall(m.params)});
      if (m.method === "ui/message") send({id:m.id,result:await window.workspaceHostMessage(m.params.content[0].text, m.params._meta)});
    });
    </script></html>` }));
  await page.goto(host + '/host');
  return { card: page.frameLocator('iframe'), messages };
}

test('browse, search, discuss and review a project entry with the host', async ({ page }, testInfo) => {
  const wording = 'Bring two copies.\n<em>Keep this literal.</em>';
  let published = false;
  const calls: Call[] = [];
  const { card, messages } = await hostWorkspace(page, directory, params => {
    calls.push(params);
    const args = params.arguments;
    if (params.name === 'get_project_context') {
      if (args.cursor) return { structuredContent: { ...project, entries: [{ ...entry, kind: 'task', text: 'Reserve the press.' }], nextCursor: null, omittedCount: 0 } };
      return { structuredContent: published ? { ...project, revision: 4, entries: [{ ...entry, kind: 'note', text: wording }, ...project.entries] } : project };
    }
    if (params.name === 'search_project_entries') return { structuredContent: {
      results: [{ id: entryId, kind: 'decision', text: 'recycled stock', version: 2, url: url + '#entry-' + entryId, authorHandle: 'juniper', editorHandle: 'moss' }],
      method: 'keyword', projectRevision: 3,
    } };
    if (params.name === 'review_project_update') return {
      structuredContent: { status: 'ready', projectUrl: url }, _meta: { 'sharedmind/project-update': {
        projectTitle: project.title, ownerHandle: 'juniper', kind: args.kind, text: args.text, proof: 'private-proof',
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      } },
    };
    if (params.name === 'publish_reviewed_project_update') {
      published = true;
      return { structuredContent: { entryId: 'published-id', revision: 4, version: 1 } };
    }
    return { isError: true };
  });
  await card.getByRole('button', { name: /Field guide/ }).click();
  await expect(card.getByRole('heading', { name: project.title })).toBeVisible();
  await expect(card.getByText('Juniper (@juniper)', { exact: false }).first()).toBeVisible();
  await expect(card.locator('article').first().getByRole('link', { name: 'Open source' })).toHaveAttribute('href', url + '#entry-' + entryId);
  await card.getByRole('button', { name: 'Decisions', exact: true }).click();
  await expect(card.locator('article')).toHaveCount(1);
  await card.getByRole('button', { name: 'Discuss in chat' }).click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]!.text).toContain(entryId);
  expect(messages[0]!.text).not.toContain(entry.text);
  expect(messages[0]!.options).toEqual({ "openai/message": { target: "active", send: false } });
  await card.getByRole('button', { name: 'Search project' }).click();
  await card.getByRole('searchbox').fill('paper');
  await card.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(card.getByRole('link', { name: 'Open source' })).toHaveAttribute('href', url + '#entry-' + entryId);
  await expect(card.getByText('Decision · @juniper · v2 · edited by @moss')).toBeVisible();
  await card.getByRole('button', { name: 'Tasks', exact: true }).click();
  await card.getByRole('button', { name: 'Load older entries' }).click();
  await expect(card.getByText('Reserve the press.')).toBeVisible();
  await card.getByRole('button', { name: 'Add entry' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill('Private idea.');
  await card.getByRole('button', { name: 'Review entry' }).click();
  await expect(card.locator('#exact')).toHaveText('Private idea.');
  await card.getByRole('button', { name: 'Edit wording' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill(wording);
  await card.getByRole('button', { name: 'Review entry' }).click();
  await expect(card.locator('#exact')).toHaveText(wording);
  await expect(card.getByText('Note for Field guide (owned by @juniper)')).toBeVisible();
  await card.getByRole('button', { name: 'Add to project' }).evaluate(el => (el as HTMLButtonElement).click());
  expect(published).toBe(false);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('workspace-review.png') });
  await card.getByRole('button', { name: 'Keep private' }).click();
  expect(published).toBe(false);
  await expect(card.locator('#exact')).toBeEmpty();
  await card.getByRole('button', { name: 'Add entry' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill(wording);
  await card.getByRole('button', { name: 'Review entry' }).click();
  await card.getByRole('button', { name: 'Add to project' }).click();
  await expect(card.getByRole('status')).toHaveText('Entry added at revision 4.');
  await expect(card.locator('article').first()).toContainText(wording);
  expect(calls.filter(c => c.name === 'publish_reviewed_project_update')).toEqual([
    { name: 'publish_reviewed_project_update', arguments: { proof: 'private-proof', text: wording } },
  ]);
  expect(calls.filter(c => c.name === 'search_project_entries')).toEqual([
    { name: 'search_project_entries', arguments: { projectId, query: 'paper', limit: 8 } },
  ]);
});

test('following a project drafts a scoped task request without changing subscriptions', async ({ page }) => {
  const data = { view: 'project', writeScope: false, project: { ...project, role: 'viewer' }, url };
  const { card, messages } = await hostWorkspace(page, data, () => { throw new Error('unexpected tool call'); });
  const follow = card.getByRole('button', { name: 'Follow changes' });
  await follow.evaluate(el => (el as HTMLButtonElement).click());
  expect(messages).toHaveLength(0);
  await follow.click();
  await expect(card.getByRole('status')).toHaveText('Review the project task request in your chat draft.');
  expect(messages).toHaveLength(1);
  expect(messages[0]!.options).toEqual({ 'openai/message': { target: 'active', send: false } });
  expect(messages[0]!.text).toBe(projectTaskPrompt('SharedMind', projectId, project.revision));
  expect(messages[0]!.text).not.toContain(project.title);
  expect(messages[0]!.text).not.toContain(entry.text);
});

test('a viewer can inspect their own project notice without starting a task', async ({ page }) => {
  const data = { view: 'project', writeScope: false, project: { ...project, role: 'viewer' }, url };
  const calls: Call[] = [];
  let access = true;
  const { card, messages } = await hostWorkspace(page, data, params => {
    calls.push(params);
    if (!access) return { isError: true };
    return { structuredContent: { projectId, active: true, checkedAt: '2026-12-06T04:00:00Z',
      latestDelivery: { state: 'acknowledged', revision: 3, occurredAt: '2026-12-06T03:59:00Z', acknowledgedAt: '2026-12-06T03:59:04Z' } } };
  });
  await card.getByRole('button', { name: 'Check delivery' }).click();
  await expect(card.getByRole('status')).toContainText('Revision 3 reached a subscribed endpoint');
  expect(calls).toEqual([{ name: 'get_project_follow_status', arguments: { projectId } }]);
  expect(messages).toHaveLength(0);
  access = false;
  await card.getByRole('button', { name: 'Check delivery' }).click();
  await expect(card.getByRole('status')).toContainText('unavailable');
  await expect(card.getByText(entry.text)).toHaveCount(0);
  await expect(card.getByText(/Revision 3 reached/)).toHaveCount(0);
});

test('a host without server tool calls renders attributed entries and a website fallback', async ({ page }) => {
  const data = { view: 'project', writeScope: false, project: { ...project, role: 'viewer' }, url };
  const { card } = await hostWorkspace(page, data, () => { throw new Error('unexpected tool call'); }, false);
  await expect(card.locator('article').first()).toContainText(entry.text);
  await expect(card.getByRole('link', { name: 'Open on SharedMind' })).toHaveAttribute('href', url);
  await expect(card.getByRole('button', { name: 'Add entry' })).toHaveCount(0);
  await expect(card.getByRole('button', {name:/^Revise /})).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Search project' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Follow changes' })).toHaveCount(0);
});

test('a revoked or changed project removes its former entries and private draft', async ({ page }) => {
  const { card } = await hostWorkspace(page, { view: 'project', writeScope: true, project, url }, () => ({ isError: true }));
  await card.getByRole('button', { name: 'Add entry' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill('A local draft.');
  await card.getByRole('button', { name: 'Refresh' }).click();
  await expect(card.getByRole('status')).toContainText('unavailable');
  await expect(card.locator('article')).toHaveCount(0);
  await expect(card.locator('#draft')).toHaveValue('');
  await expect(card.getByRole('link')).toHaveAttribute('href', origin + '/projects/');
});

test('the legacy host opens the same website and accepts project navigation without a JSON-RPC bridge', async ({ page }) => {
  const calls: string[] = [];
  await page.exposeFunction('legacyOpen', (href: string) => { calls.push(href); });
  const shim = '<script>window.openai={theme:"dark",toolOutput:' + JSON.stringify(directory)
    + ',openExternal:({href})=>window.legacyOpen(href),callTool:async(name)=>name==="get_project_context"?{structuredContent:'
    + JSON.stringify(project) + '}:{isError:true}};</script>';
  await page.route(host + '/card', route => route.fulfill({ contentType: 'text/html', body: workspaceCard(origin).replace('<body>', '<body>' + shim) }));
  await page.route(host + '/host', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><html lang="en"><title>Legacy host</title><iframe title="Workspace" sandbox="allow-scripts" style="width:100%;height:650px" src="/card"></iframe></html>',
  }));
  await page.goto(host + '/host');
  const card = page.frameLocator('iframe');
  await card.getByRole('button', { name: /Field guide/ }).click();
  await expect(card.locator('article').first()).toContainText(entry.text);
  await expect(card.locator('html')).toHaveAttribute('data-theme', 'dark');
  await card.getByRole('link', { name: 'Open on SharedMind' }).click();
  await expect.poll(() => calls).toEqual([url]);
});

test('a first-time user can create a private project, retry safely and add its first entry', async ({ page }) => {
  const creates: Call[] = [];
  const privateProject = { ...project, entries: [], nextCursor: null, omittedCount: 0, role: 'owner' };
  const { card } = await hostWorkspace(page, { ...directory, projects: [] }, params => {
    if (params.name === 'create_project') {
      creates.push(params);
      if (creates.length === 1) return { isError: true };
      return { structuredContent: { project: { id: projectId }, url } };
    }
    return { structuredContent: privateProject };
  });
  await card.getByRole('button', { name: 'New project' }).click();
  const name = card.getByRole('textbox', { name: 'Project name' });
  await expect(name).toBeFocused();
  await name.fill(project.title);
  const create = card.getByRole('button', { name: 'Create project' });
  await create.evaluate(el => (el as HTMLButtonElement).click());
  expect(creates).toEqual([]);
  await create.click();
  await expect(card.getByRole('status')).toContainText('Retry with the same name');
  await name.press('Enter');
  await expect(card.getByRole('heading', { name: project.title })).toBeFocused();
  expect(creates).toHaveLength(2);
  expect(creates[0]).toEqual(creates[1]);
  await card.getByRole('button', { name: 'Add entry' }).click();
  await expect(card.getByRole('textbox', { name: 'Wording' })).toBeFocused();
});

test('a read-only, empty directory offers an actionable website link', async ({ page }) => {
  const { card } = await hostWorkspace(page, { ...directory, projects: [], writeScope: false }, () => { throw new Error('unexpected call'); });
  await expect(card.getByRole('button', { name: 'New project' })).toHaveCount(0);
  await expect(card.getByRole('link', { name: 'Create a project on SharedMind' })).toHaveAttribute('href', origin + '/projects/');
});

test('native deep links open a permitted project, ignore external paths and recheck a changed selection', async ({ page }) => {
  const visited: Call[] = [];
  const { card } = await hostWorkspace(page, directory, params => {
    visited.push(params);
    return params.arguments.projectId === projectId ? { structuredContent: project } : { isError: true };
  }, true, { 'openai/deepLink': { url: '/projects/?id=' + projectId } });
  await expect(card.getByRole('heading', { name: project.title })).toBeVisible();
  expect(visited.map(c => c.name)).toEqual(['get_project_context']);
  const route = (url: string) => page.evaluate(url => {
    document.querySelector('iframe')!.contentWindow!.postMessage({
      jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { 'openai/deepLink': { url } },
    }, '*');
  }, url);
  await route('//unrelated.invalid/projects/?id=' + projectId);
  await route('/projects/?id=' + projectId + '&extra=1');
  await route('/projects/?id=' + entryId);
  await expect(card.getByRole('status')).toContainText('unavailable');
  expect(visited).toHaveLength(2);
  await expect(card.locator('article')).toHaveCount(0);
});

test('the narrow dark workspace preserves entry text, readable content and keyboard actions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const longText = 'Proofread the index. '.repeat(270);
  const data = { view: 'project', writeScope: false, project: { ...project, entries: [{ ...entry, text: longText }] }, url };
  const { card } = await hostWorkspace(page, data, () => ({ isError: true }), false, { theme: 'dark' });
  await expect(card.locator('html')).toHaveAttribute('data-theme', 'dark');
  const expand = card.getByRole('button', { name: 'Read full entry' });
  await expand.focus();
  await expand.press('Enter');
  await expect(card.locator('article p')).toHaveText(longText);
  await expect(card.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  expect(await card.locator('html').evaluate(el => el.scrollWidth <= window.innerWidth)).toBe(true);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

test('cold project search can finish after 18 seconds while ordinary reads keep their deadline', async ({ page }) => {
  await page.clock.install();
  const data = { view: 'project', writeScope: false, project, url };
  let finish: ((value: Result) => void) | undefined;
  let currentTool = '';
  const { card } = await hostWorkspace(page, data, async params => {
    currentTool = params.name;
    return new Promise<Result>(resolve => { finish = resolve; });
  });
  await card.getByRole('button', { name: 'Search project' }).click();
  await card.getByRole('searchbox').fill('paper');
  await card.getByRole('button', { name: 'Search', exact: true }).click();
  await expect.poll(() => currentTool).toBe('search_project_entries');
  await page.clock.fastForward(19000);
  finish!({ structuredContent: { results: [], projectRevision: project.revision, method: 'keyword' } });
  await expect(card.getByRole('status')).toHaveText('Searched project wording.');
  await card.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => currentTool).toBe('get_project_context');
  await page.clock.fastForward(12500);
  await expect(card.getByRole('status')).toContainText('This view is unavailable');
  finish!({ structuredContent: project });
  await expect(card.locator('article')).toHaveCount(0);
});

test('a temporary keyword fallback keeps the query and lets the person retry semantic search', async ({ page }) => {
  let queries = 0;
  const { card } = await hostWorkspace(page, { view: 'project', writeScope: false, project, url }, async params => {
    expect(params.name).toBe('search_project_entries');
    expect(params.arguments.query).toBe('paper');
    queries++;
    return { structuredContent: { projectRevision: project.revision, results: [], searchedCount: 2,
      method: queries === 1 ? 'keyword' : 'hybrid', semanticCount: queries === 1 ? 0 : 2,
      ...(queries === 1 ? { semanticFallback: 'timed_out' } : {}) } };
  });
  await card.getByRole('button', {name:'Search project'}).click();
  await card.getByRole('searchbox').fill('paper');
  await card.getByRole('button', {name:'Search', exact:true}).click();
  await expect(card.getByRole('status')).toContainText('Semantic search took too long');
  expect(queries).toBe(1);
  await card.getByRole('button', {name:'Retry search'}).click();
  await expect(card.getByRole('status')).toHaveText('Matched project wording and meaning.');
  await expect(card.getByRole('searchbox')).toHaveValue('paper');
  expect(queries).toBe(2);
});

test('an editor compares a collaborator’s later version and confirms the same source before saving a revision', async ({page}) => {
  const proposed = 'Use warm white stock for the full print run.';
  const changed = 'Use blue stock for the first run.';
  const secondEditor = {agentId:'moss',displayName:'Moss',handle:'moss'};
  let version = 1;
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page,{view:'project',writeScope:true,project,url}, params => {
    calls.push(params);
    if (params.name === 'get_project_context') return {structuredContent:{...project,revision:version + 2,entries:[{
      ...entry,version,text:version===2?changed:proposed,updatedBy:secondEditor,
    }]}};
    if (params.name === 'review_project_edit') return {structuredContent:{status:'ready',projectUrl:url+'#entry-'+entryId},
      _meta:{'sharedmind/project-update':{operation:'edit',projectId,entryId,expectedVersion:version,projectTitle:project.title,ownerHandle:'juniper',
        authorHandle:'juniper',editorHandle:version===1?'juniper':'moss',kind:'decision',previousText:version===1?entry.text:changed,text:params.arguments.text,
        expiresAt:Math.floor(Date.now()/1000)+300,proof:'proof-'+version}}};
    if (params.name === 'publish_reviewed_project_update') {
      if (version===1) {version=2;return {isError:true};}
      version=3;return {structuredContent:{entryId,version:3,revision:5}};
    }
    throw new Error('Unexpected tool '+params.name);
  });
  await card.getByRole('button',{name:'Revise decision'}).click();
  const draft=card.getByRole('textbox',{name:'Your proposed wording'});
  await expect(draft).toHaveValue(entry.text);
  await draft.fill(proposed);
  await card.getByRole('button',{name:'Review revision'}).click();
  const reviewed=card.getByRole('region',{name:'Review revision'});
  await expect(reviewed).toContainText('Version 1');
  await expect(reviewed).toContainText(entry.text);
  await expect(reviewed).toContainText(proposed);
  const save=card.getByRole('button',{name:'Save revision'});
  await save.evaluate(el=>(el as HTMLButtonElement).click());
  expect(calls.map(c=>c.name)).toEqual(['review_project_edit']);
  await save.click();
  await expect(draft).toHaveValue(proposed);
  await expect(card.getByRole('status')).toContainText('Someone revised this entry');
  await expect(card.locator('#compose')).toContainText(changed);
  await expect(card.locator('#compose')).toContainText('Last edited by @moss');
  await expect(save).toHaveCount(0);
  expect(calls.map(c=>c.name)).toEqual(['review_project_edit','publish_reviewed_project_update','get_project_context']);
  await card.getByRole('button',{name:'Review revision'}).click();
  await expect(reviewed).toContainText('Version 2');
  await expect(reviewed).toContainText('Written by @juniper');
  expect(await card.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  const audit=await new AxeBuilder({page}).analyze();
  expect(audit.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);
  await expect(reviewed).toContainText(changed);
  await save.click();
  await expect(card.getByRole('status')).toHaveText('Entry revised at revision 5.');
  await expect(card.locator('article')).toContainText(proposed);
  await expect(card.locator('article').getByRole('link',{name:'Open source'})).toHaveAttribute('href',url+'#entry-'+entryId);
  const reviewArgs=calls.filter(c=>c.name==='review_project_edit').map(c=>c.arguments);
  expect(reviewArgs).toEqual([1,2].map(expectedVersion=>({projectId,entryId,expectedVersion,text:proposed,idempotencyKey:expect.any(String)})));
  expect(reviewArgs[0]?.idempotencyKey).not.toBe(reviewArgs[1]?.idempotencyKey);
  expect(calls.filter(c=>c.name==='publish_reviewed_project_update').map(c=>c.arguments)).toEqual([
    {proof:'proof-1',text:proposed},{proof:'proof-2',text:proposed},
  ]);
});

test('losing the project role during revision clears the comparison and keeps a link to its source', async ({page})=>{
  const calls:Call[]=[];
  const {card}=await hostWorkspace(page,{view:'project',writeScope:true,project,url},params=>{
    calls.push(params);
    return params.name==='get_project_context' ? {structuredContent:{...project,role:'viewer'}} : {isError:true};
  });
  await card.getByRole('button',{name:'Revise decision'}).click();
  await card.getByRole('textbox',{name:'Your proposed wording'}).fill('Unsent private fixture.');
  await card.getByRole('button',{name:'Review revision'}).click();
  await expect(card.getByRole('status')).toContainText('could not be verified');
  await expect(card.locator('#draft')).toHaveValue('');
  await expect(card.locator('#composeCurrent')).toBeEmpty();
  await expect(card.locator('article')).toHaveCount(0);
  await expect(card.getByRole('button',{name:'Save revision'})).toHaveCount(0);
  await expect(card.getByRole('link',{name:'Open on SharedMind'})).toHaveAttribute('href',url+'#entry-'+entryId);
  expect(calls.map(x=>x.name)).toEqual(['review_project_edit','get_project_context']);
});

test('a refreshed host view invalidates an open proof while preserving the unsent proposal in the same editable entry', async({page})=>{
  const second={...entry,version:2,text:'The other contributor’s revision.',updatedBy:{...author,handle:'moss'}};
  const revisedProject={...project,revision:4,entries:[second]};
  const calls:Call[]=[];
  const {card}=await hostWorkspace(page,{view:'project',project,url,writeScope:true},call=>{
    calls.push(call);
    if(call.name==='get_project_context')return {structuredContent:revisedProject};
    if(call.name==='review_project_edit')return {structuredContent:{status:'ready',projectUrl:url+'#entry-'+entryId},_meta:{
      'sharedmind/project-update':{projectId,entryId,expectedVersion:1,operation:'edit',proof:'first',expiresAt:Math.floor(Date.now()/1000)+300,
        previousText:entry.text,text:call.arguments.text,authorHandle:'juniper',editorHandle:'juniper',projectTitle:project.title,ownerHandle:'juniper',kind:'decision'},
    }};
    throw new Error('Unexpected write');
  });
  await card.getByRole('button',{name:'Revise decision'}).click();
  const draft=card.getByRole('textbox',{name:'Your proposed wording'});
  await draft.fill('My unsent change.');
  await card.getByRole('button',{name:'Review revision'}).click();
  await expect(card.getByRole('button',{name:'Save revision'})).toBeVisible();
  await page.evaluate((next)=>document.querySelector('iframe')!.contentWindow!.postMessage({jsonrpc:'2.0',
    method:'ui/notifications/tool-result',params:{structuredContent:next}},'*'),
    {view:'project',project:revisedProject,url,writeScope:true});
  await expect(draft).toHaveValue('My unsent change.');
  await expect(card.locator('#composeCurrent')).toHaveText(second.text);
  await expect(card.getByRole('button',{name:'Save revision'})).toHaveCount(0);
  expect(calls.map(c=>c.name)).toEqual(['review_project_edit','get_project_context']);
});

test('an expired revision checks access before showing any earlier wording again',async({page})=>{
  await page.clock.install();
  const expiresAt=Math.floor(Date.now()/1000)+20;
  const calls:Call[]=[];
  const {card}=await hostWorkspace(page,{view:'project',project,url,writeScope:true},call=>{
    calls.push(call);
    if(call.name==='review_project_edit')return {structuredContent:{status:'ready',projectUrl:url+'#entry-'+entryId},_meta:{
      'sharedmind/project-update':{operation:'edit',projectId,entryId,expectedVersion:1,previousText:entry.text,text:call.arguments.text,
        kind:'decision',projectTitle:project.title,ownerHandle:'juniper',authorHandle:'juniper',editorHandle:'juniper',proof:'expiring',expiresAt},
    }};
    if(call.name==='get_project_context')return {isError:true};
    throw new Error('Unexpected write');
  });
  await card.getByRole('button',{name:'Revise decision'}).click();
  await card.getByRole('textbox',{name:'Your proposed wording'}).fill('Private proposal before access ended.');
  await card.getByRole('button',{name:'Review revision'}).click();
  await expect(card.getByRole('button',{name:'Save revision'})).toBeVisible();
  await page.clock.fastForward(21000);
  await card.getByRole('button',{name:'Save revision'}).click();
  await expect(card.getByRole('status')).toContainText('could not be verified');
  await expect(card.locator('#draft')).toHaveValue('');
  await expect(card.locator('#exact')).toBeEmpty();
  await expect(card.locator('#composeCurrent')).toBeEmpty();
  await expect(card.locator('article')).toHaveCount(0);
  expect(calls.map(c=>c.name)).toEqual(['review_project_edit','get_project_context']);
});
