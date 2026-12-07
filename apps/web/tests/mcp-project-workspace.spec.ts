import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { projectTaskPrompt } from '../../../shared/project-follow';
import { workspaceCard } from '../../api/src/project-workspace/card';

const host = 'https://workspace-harness.invalid';
const origin = 'https://sharedmind.example';
const legacyHostPage = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workspace</title>
    <style>body{margin:0}iframe{display:block;border:0;width:100%;height:720px}</style>
    <iframe title="Workspace" sandbox="allow-scripts" src="/card"></iframe></html>`;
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

const ownerProject = { ...project, role: 'owner' };
const ownerView = { view: 'project', writeScope: true, project: ownerProject, url };
const invitationView = {
  view: 'invite', intent: 'invite', writeScope: true, url,
  inviteProject: { id: projectId, title: project.title, role: 'owner', revision: project.revision, owner: author },
};
const invitationUrl = origin + '/projects/#invite=smpi_' + 'a'.repeat(43);

function invitationResponse(call: Call, link = invitationUrl): Result {
  const { projectId: id, role, days, entryId } = call.arguments;
  const target = entryId ? { entryId } : {};
  if (call.name === 'prepare_project_invite_link') return {
    structuredContent: { status: 'ready', projectId: id, role, days, ...target },
    _meta: { 'sharedmind/project-invite-review': { proof: 'owner-reviewed' } },
  };
  if (call.name !== 'create_project_invite_link') throw new Error('Unexpected tool call');
  const expiresAt = new Date(Date.now() + Number(days) * 86_400_000).toISOString();
  return {
    structuredContent: { status: 'issued', projectId: id, role, expiresAt, ...target },
    _meta: { 'sharedmind/project-invite': { projectId: id, role, expiresAt, url: link, ...target } },
  };
}

async function hostResult(page: Page, result: object) {
  await page.evaluate(params => {
    document.querySelector('iframe')!.contentWindow!.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params }, '*');
  }, result);
}

test('an owner explicitly issues one private project invitation and can select it when clipboard is unavailable', async ({page}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  const calls: Call[] = [];
  const { card, messages } = await hostWorkspace(page, ownerView, call => { calls.push(call); return invitationResponse(call); });
  await card.getByRole('button', { name: 'Invite teammate' }).click();
  const panel = card.getByRole('region', { name: 'Invite to Field guide' });
  const role = panel.getByLabel('Project role');
  const days = panel.getByLabel('Link expires in');
  await expect(role).toHaveValue('viewer');
  await expect(days).toHaveValue('1');
  await expect(panel).toContainText('The first person to accept this link joins the project');
  await expect(panel).toContainText('Viewers can read and export entries and connect a read-only project reader');
  await expect(panel).toContainText('personal connections and private memories stay separate');
  await role.selectOption('editor');
  await days.selectOption('7');
  await expect(panel).toContainText('Editors can add and edit entries, export them, and connect a read-only project reader');
  const issue = panel.getByRole('button', { name: 'Create editor link' });
  await issue.evaluate(el => (el as HTMLButtonElement).click());
  expect(calls).toHaveLength(0);
  await issue.click();
  const link = panel.getByRole('textbox', { name: 'Private invitation link' });
  await expect(link).toHaveValue(invitationUrl);
  expect(calls.map(c => c.name)).toEqual(['prepare_project_invite_link', 'create_project_invite_link']);
  const args = { projectId, role:'editor', days:7, idempotencyKey:expect.any(String) };
  expect(calls[0]!.arguments).toEqual(args);
  expect(calls[1]!.arguments).toEqual({ ...calls[0]!.arguments, proof:'owner-reviewed' });
  expect(await link.getAttribute('readonly')).not.toBe(null);
  await panel.getByRole('button', { name: 'Copy link' }).click();
  await expect(panel).toContainText('Link selected. Use your device’s Copy action.');
  expect(await link.evaluate(e => (e as HTMLInputElement).selectionEnd)).toBe(invitationUrl.length);
  expect(messages).toEqual([]);
  await expect(card.locator('a[href*="smpi_"]')).toHaveCount(0);
  expect(await card.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await hostResult(page, { structuredContent: { ...ownerView, project: {...ownerProject, revision:4} } });
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  await expect(panel).toBeHidden();
});

test('an invitation-only open displays the exact project without fetching any entries and clears the private link when the host downgrades it', async({page}) => {
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page, invitationView, call => { calls.push(call); return invitationResponse(call); });
  await expect(card.getByRole('heading', {name:'Invite to Field guide'})).toBeVisible();
  await expect(card.locator('article')).toHaveCount(0);
  expect(calls).toHaveLength(0);
  await card.getByRole('button', {name:'Create viewer link'}).click();
  await expect(card.locator('#inviteUrl')).toHaveValue(invitationUrl);
  expect(calls[1]!.arguments).toMatchObject({projectId,role:'viewer',days:1});
  await hostResult(page, {structuredContent:{...invitationView, inviteProject:{...invitationView.inviteProject,role:'editor'}}});
  await expect(card.getByRole('status')).toContainText('Only the project owner');
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  await expect(card.getByRole('button',{name:'Invite teammate'})).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('an owner can invite through the exact website project if this host cannot call the private tools', async({page}) => {
  const {card}=await hostWorkspace(page,invitationView,()=>{throw new Error('Unexpected tool call');},false);
  await expect(card.getByRole('link',{name:'Invite a teammate on SharedMind'})).toHaveAttribute('href',url+'#project-people-head');
  await expect(card.getByRole('button',{name:'Create viewer link'})).toHaveCount(0);
  await expect(card.locator('article')).toHaveCount(0);
});

test('changing the role during preparation or switching projects before it finishes cannot issue an invitation', async({page}) => {
  const calls: Call[]=[];
  let finish: ((value:Result)=>void)|undefined;
  const {card}=await hostWorkspace(page,invitationView,call=>{
    calls.push(call);
    if (call.name !== 'prepare_project_invite_link') throw new Error('Unexpected issuance');
    return new Promise<Result>(resolve=>{finish=resolve;});
  });
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect.poll(()=>calls.length).toBe(1);
  await card.getByLabel('Project role').selectOption('editor');
  finish!(invitationResponse(calls[0]!));
  await card.getByRole('button',{name:'Create editor link'}).click();
  await expect.poll(()=>calls.length).toBe(2);
  await hostResult(page,{structuredContent:directory});
  await expect(card.getByRole('heading',{name:'Projects',exact:true})).toBeVisible();
  finish!(invitationResponse(calls[1]!));
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  expect(calls.map(c=>c.name)).toEqual(['prepare_project_invite_link','prepare_project_invite_link']);
});

test('a late issuance result stays hidden and reopening the same project cannot silently issue twice', async({page}) => {
  const calls: Call[]=[];
  let finish: ((value:Result)=>void)|undefined;
  const {card}=await hostWorkspace(page,invitationView,call=>{
    calls.push(call);
    if (call.name === 'prepare_project_invite_link') return invitationResponse(call);
    return new Promise<Result>(resolve=>{finish=resolve;});
  });
  const generate=card.getByRole('button',{name:'Create viewer link'});
  await generate.click();
  await expect.poll(()=>calls.length).toBe(2);
  await expect(generate).toBeDisabled();
  await hostResult(page,{structuredContent:directory});
  await expect(card.getByRole('heading',{name:'Projects',exact:true})).toBeVisible();
  finish!(invitationResponse(calls[1]!));
  await hostResult(page,{structuredContent:invitationView});
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  await expect(card.locator('#invitePanel')).toContainText('may already have been created');
  await expect(generate).toHaveCount(0);
  await expect(card.getByRole('link',{name:'Manage links on SharedMind'})).toHaveAttribute('href',url+'#project-people-head');
  expect(calls).toHaveLength(2);
});

test('untrusted or missing private receipts never show a link and owner denial sends no write',async({page})=>{
  const calls:Call[]=[];
  let denied=true;
  const {card}=await hostWorkspace(page,invitationView,call=>{
    calls.push(call);
    return denied ? {isError:true} : invitationResponse(call,origin+'/projects/?redirect=1#invite=smpi_'+'b'.repeat(43));
  });
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect(card.getByRole('status')).toContainText('Owner access could not be verified');
  expect(calls.map(c=>c.name)).toEqual(['prepare_project_invite_link']);
  await hostResult(page,{structuredContent:directory});
  await expect(card.getByRole('heading',{name:'Projects',exact:true})).toBeVisible();
  denied=false;
  await hostResult(page,{structuredContent:invitationView});
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect(card.getByRole('status')).toContainText('The link could not be confirmed');
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  await expect(card.getByRole('link',{name:'Open on SharedMind'})).toHaveAttribute('href',url+'#project-people-head');
  expect(calls.map(c=>c.name)).toEqual(['prepare_project_invite_link','prepare_project_invite_link','create_project_invite_link']);
});

test('only the copy button writes a link to the clipboard, and teardown erases the displayed link', async({page})=>{
  let copied = 0;
  await page.exposeFunction('copiedInvitation', (value: string) => {
    expect(value).toBe(invitationUrl);
    copied++;
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText: (value:string) => (window as unknown as {copiedInvitation:(value:string)=>Promise<void>}).copiedInvitation(value),
    }});
  });
  const {card,messages}=await hostWorkspace(page,invitationView,call=>invitationResponse(call));
  await card.getByRole('button',{name:'Create viewer link'}).click();
  const input=card.getByLabel('Private invitation link');
  await expect(input).toHaveValue(invitationUrl);
  expect(copied).toBe(0);
  const copy=card.getByRole('button',{name:'Copy link'});
  await copy.evaluate(el=>(el as HTMLButtonElement).click());
  expect(copied).toBe(0);
  await copy.click();
  await expect(card.locator('#inviteNotice')).toHaveText('Invitation link copied.');
  expect(copied).toBe(1);
  expect(messages).toHaveLength(0);
  await page.evaluate(()=>document.querySelector('iframe')!.contentWindow!.postMessage({
    jsonrpc:'2.0',method:'ui/resource-teardown',id:45,params:{},
  },'*'));
  await expect(input).toHaveValue('');
  await expect(card.locator('#invitePanel')).toBeHidden();
});

test('duplicate host hydration preserves the role, one pending confirmation and the copyable private result', async ({page}) => {
  const calls: Call[] = [];
  let finish: ((result:Result) => void) | undefined;
  const {card} = await hostWorkspace(page, invitationView, call => {
    calls.push(call);
    if (call.name === 'prepare_project_invite_link') return new Promise<Result>(resolve => { finish = resolve; });
    return invitationResponse(call);
  });
  const repeat = () => hostResult(page, {structuredContent:invitationView});
  const issue = card.getByRole('button', {name:'Create editor link'});
  const input = card.getByLabel('Private invitation link');
  await expect(card.locator('#status')).toBeEmpty();
  await card.getByLabel('Project role').selectOption('editor');
  await card.getByLabel('Link expires in').selectOption('7');
  await repeat();
  await expect(card.getByLabel('Link expires in')).toHaveValue('7');
  await issue.click();
  await expect.poll(() => calls.length).toBe(1);
  await repeat();
  await expect(issue).toBeDisabled();
  finish!(invitationResponse(calls[0]!));
  await expect(input).toHaveValue(invitationUrl);
  await repeat();
  await expect(card.getByRole('button', {name:'Copy link'})).toBeVisible();
  await expect(input).toHaveValue(invitationUrl);
  await hostResult(page, {isError:true});
  await expect(input).toHaveValue('');
  await expect(card.locator('#invitePanel')).toBeHidden();
  expect(calls.map(c => c.name)).toEqual(['prepare_project_invite_link','create_project_invite_link']);
});

test('leaving the card erases the private invitation', async ({page}) => {
  const {card} = await hostWorkspace(page, invitationView, call => invitationResponse(call));
  await card.getByRole('button',{name:'Create viewer link'}).click();
  const input = card.getByLabel('Private invitation link');
  await expect(input).toHaveValue(invitationUrl);
  await input.evaluate(el => el.ownerDocument.defaultView!.dispatchEvent(new Event('pagehide')));
  await expect(input).toHaveValue('');
  await expect(card.locator('#invitePanel')).toBeHidden();
});

test('a different private workspace session clears an issued invitation even for the same owner and project', async ({page}) => {
  const {card,messages} = await hostWorkspace(page, invitationView, call => invitationResponse(call));
  const snapshot = (id:string) => ({structuredContent:invitationView, _meta:{'sharedmind/workspace-session':id}});
  const input = card.getByLabel('Private invitation link');
  await hostResult(page, snapshot('test-session-a'));
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect(input).toHaveValue(invitationUrl);
  await hostResult(page, snapshot('test-session-a'));
  await expect(input).toHaveValue(invitationUrl);
  await hostResult(page, snapshot('test-session-b'));
  await expect(input).toHaveValue('');
  await expect(card.getByRole('button',{name:'Create viewer link'})).toBeVisible();
  await expect(card.locator('body')).not.toContainText('test-session');
  expect(messages).toHaveLength(0);
});

test('legacy host metadata preserves choices on hydration and clears them on a changed grant', async ({page}) => {
  const shim = '<script>window.openai={toolOutput:'+JSON.stringify(invitationView)+
    ',toolResponseMetadata:{"sharedmind/workspace-session":"legacy-a"},callTool:()=>{throw Error("Unexpected call")}};</script>';
  await page.route(host+'/card', route=>route.fulfill({contentType:'text/html',body:workspaceCard(origin).replace('<head>','<head>'+shim)}));
  await page.route(host+'/host', route=>route.fulfill({contentType:'text/html',body:legacyHostPage}));
  await page.goto(host+'/host');
  const card = page.frameLocator('iframe');
  const role = card.getByLabel('Project role');
  await role.selectOption('editor');
  const notify = (id:string) => role.evaluate((input,value) => {
    const win = input.ownerDocument.defaultView!;
    const api = Reflect.get(win,'openai') as {toolResponseMetadata:object};
    api.toolResponseMetadata={mcp_tool_result:{_meta:{'sharedmind/workspace-session':value}}};
    win.dispatchEvent(new Event('openai:set_globals'));
  },id);
  await notify('legacy-a');
  await expect(role).toHaveValue('editor');
  await notify('legacy-b');
  await expect(role).toHaveValue('viewer');
});

test('an owner can invite a teammate to start at one decision without issuing access on selection', async ({page}) => {
  const calls: Call[] = [];
  const {card, messages} = await hostWorkspace(page, ownerView, call => { calls.push(call); return invitationResponse(call); });
  const invite = card.getByRole('article').filter({hasText:entry.text}).getByRole('button',{name:'Invite to this decision'});
  await invite.click();
  await expect(card.locator('#inviteSourceText')).toHaveText(entry.text);
  await expect(card.locator('#inviteSourceLink')).toHaveAttribute('href',url+'#entry-'+entryId);
  await card.getByRole('button',{name:'Close invitation'}).click();
  await expect(invite).toBeFocused();
  expect(calls).toHaveLength(0);
  await invite.click();
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect(card.locator('#inviteUrl')).toHaveValue(invitationUrl);
  expect(calls.map(c => c.arguments.entryId)).toEqual([entryId,entryId]);
  expect(messages).toHaveLength(0);
});

test('a conversational invitation retains its exact source and rejects a receipt for a different entry', async ({page}) => {
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page, directory, call => {
    calls.push(call);
    return invitationResponse(call.name === 'create_project_invite_link' ? {...call, arguments:{...call.arguments, entryId:undefined}} : call);
  });
  const targetedView = {...invitationView,inviteEntryId:entryId,url:url+'#entry-'+entryId};
  await hostResult(page,{structuredContent:targetedView});
  await expect(card.locator('#inviteSourceLink')).toBeVisible();
  await expect(card.locator('#inviteSourceText')).toBeEmpty();
  await hostResult(page, {structuredContent:targetedView,
    _meta:{'sharedmind/invite-destination':{id:entryId,kind:'decision',excerpt:entry.text}}});
  await expect(card.locator('#inviteSourceText')).toHaveText(entry.text);
  await card.getByRole('button',{name:'Create viewer link'}).click();
  await expect(card.getByRole('status')).toContainText('could not be confirmed');
  await expect(card.locator('#inviteUrl')).toHaveValue('');
  await expect(card.locator('#inviteSourceText')).toBeEmpty();
  expect(calls.map(c => c.arguments.entryId)).toEqual([entryId,entryId]);
});

const catchupView = { view: 'project', writeScope: true, project: {...project, role: 'viewer'}, url };
const firstChangePage = {
  projectId, reviewedThrough: null as number | null, projectRevision: 9, throughRevision: 4,
  historyStartsAt: 3, completeFromRequestedRevision: false, nextCursor: 'next-page' as string | null,
  reviewToken: 'page-one-ticket', changes: [
    { revision: 4, entryId, entryVersion: 2, kind: 'decision', action: 'edited', actorHandle: 'juniper',
      changedAt: '2026-12-07T08:00:00Z', currentEntryUrl: url + '#entry-' + entryId,
      currentEntryPreview: { text:'Deliver the <b>blue binding</b> to Cedar bay.', version:3, truncated:true, authorHandle:'rosa', editorHandle:'ellis' } },
  ],
};
const lastChangePage = { ...firstChangePage, throughRevision: 9, nextCursor: null, reviewToken: 'page-two-ticket',
  changes: [{...firstChangePage.changes[0], revision: 8, action: 'withdrawn', actorHandle: 'ellis', entryVersion: 3, currentEntryUrl: null, currentEntryPreview:null}] };

test('catch-up reads a first-time viewer’s history in pages and saves only the chosen revision', async ({page}) => {
  const calls: Call[] = [];
  const {card, messages} = await hostWorkspace(page, catchupView, call => {
    calls.push(call);
    if (call.name === 'get_project_catchup') return {structuredContent: call.arguments.cursor ? lastChangePage : firstChangePage};
    if (call.name === 'mark_project_reviewed') return {structuredContent:{projectId, reviewedThrough:9}};
    throw new Error('Unexpected tool call');
  });
  const button = card.getByRole('button',{name:'Catch up',exact:true});
  await button.click();
  const panel = card.getByRole('region',{name:'Your project catch-up'});
  await expect(panel.getByRole('heading')).toBeFocused();
  await expect(panel).toContainText('You haven’t saved a place');
  await expect(panel).toContainText('history begins at revision 3');
  await expect(panel).toContainText('@juniper edited a decision');
  await expect(panel).toContainText('Revision 4 · entry v2');
  await expect(panel).toContainText('Current wording · v3 · excerpt');
  await expect(panel).toContainText('Author: @rosa · Latest editor: @ellis');
  await expect(panel).toContainText('Deliver the <b>blue binding</b> to Cedar bay.');
  await expect(panel.locator('li b')).toHaveCount(0);
  await expect(panel.getByRole('link',{name:'Read current decision'})).toHaveAttribute('href', url + '#entry-' + entryId);
  await expect(panel.getByRole('button',{name:'Save through revision 4'})).toBeVisible();
  await panel.getByRole('button',{name:'Next changes'}).click();
  await expect(panel).toContainText('@ellis withdrew a decision');
  await expect(panel).not.toContainText('blue binding');
  await expect(panel).not.toContainText('Current wording');
  await expect(panel.getByRole('link')).toHaveCount(0);
  const save = panel.getByRole('button',{name:'Save through revision 9'});
  await save.evaluate(element => (element as HTMLButtonElement).click());
  expect(calls).toEqual([
    {name:'get_project_catchup',arguments:{projectId}},
    {name:'get_project_catchup',arguments:{projectId, cursor:'next-page'}},
  ]);
  await save.click();
  await expect(panel).toContainText('Your saved place is revision 9.');
  expect(calls.at(-1)).toEqual({name:'mark_project_reviewed',arguments:{projectId,throughRevision:9,reviewToken:'page-two-ticket'}});
  await expect(panel).not.toContainText('ticket');
  await panel.getByRole('button',{name:'Back to entries'}).click();
  await expect(button).toBeFocused();
  expect(messages).toHaveLength(0);
});

test('a viewer can stop after the first page and resume from that exact covered revision', async ({page}) => {
  let saved: number | null = null;
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page, catchupView, call => {
    calls.push(call);
    if (call.name === 'mark_project_reviewed') {
      expect(call.arguments).toEqual({projectId,throughRevision:4,reviewToken:'page-one-ticket'});
      saved = 4;
      return {structuredContent:{projectId,reviewedThrough:saved}};
    }
    expect(call.arguments).toEqual({projectId});
    return {structuredContent:saved === null ? firstChangePage : {...lastChangePage,reviewedThrough:saved,completeFromRequestedRevision:true}};
  });
  await card.getByRole('button',{name:'Catch up',exact:true}).click();
  await card.getByRole('button',{name:'Save through revision 4'}).click();
  await expect(card.getByText('More changes remain after your saved place.')).toBeVisible();
  await card.getByRole('button',{name:'Check for changes'}).click();
  await expect(card.getByText('Your last saved place is revision 4.')).toBeVisible();
  await expect(card.getByRole('button',{name:'Save through revision 9'})).toBeVisible();
  expect(calls.map(c=>c.name)).toEqual(['get_project_catchup','mark_project_reviewed','get_project_catchup']);
});

test('read-only OAuth can check an empty catch-up and use the project activity website to save', async ({page}) => {
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page, {...catchupView,writeScope:false}, call => {
    calls.push(call);
    return {structuredContent:{...lastChangePage, reviewedThrough:9, completeFromRequestedRevision:true, changes:[]}};
  });
  await card.getByRole('button',{name:'Catch up',exact:true}).click();
  const panel = card.getByRole('region',{name:'Your project catch-up'});
  await expect(panel).toContainText('No further recorded entry changes.');
  await expect(panel.getByRole('button',{name:/Save through/})).toHaveCount(0);
  await expect(panel.getByRole('link',{name:'open project activity on SharedMind'})).toHaveAttribute('href',url+'#activity');
  await panel.getByRole('button',{name:'Back to entries'}).click();
  expect(calls).toEqual([{name:'get_project_catchup',arguments:{projectId}}]);
});

test('a host without interactive tools offers the project activity link directly', async ({page}) => {
  const {card} = await hostWorkspace(page,catchupView,()=>{throw new Error('Unexpected call');},false);
  await expect(card.getByRole('link',{name:'Catch up on SharedMind'})).toHaveAttribute('href',url+'#activity');
  await expect(card.getByRole('button',{name:'Catch up',exact:true})).toHaveCount(0);
});

for (const pending of ['read','save'] as const) {
  test('a pending catch-up '+pending+' cannot rewrite another project after navigation', async ({page}) => {
    let finish: ((value: Result) => void) | undefined;
    const calls: Call[] = [];
    const {card} = await hostWorkspace(page,catchupView,call => {
      calls.push(call);
      if (call.name === 'get_project_catchup' && pending === 'save') return {structuredContent:firstChangePage};
      return new Promise<Result>(resolve => {finish=resolve;});
    });
    await card.getByRole('button',{name:'Catch up',exact:true}).click();
    if (pending === 'save') await card.getByRole('button',{name:'Save through revision 4'}).click();
    await expect.poll(()=>!!finish).toBe(true);
    const otherId='0af687d4-2062-4013-9441-90d0f0d3596b';
    await hostResult(page,{structuredContent:{...catchupView,project:{...project,projectId:otherId,title:'Second project'},url:origin+'/projects/?id='+otherId}});
    await expect(card.getByRole('heading',{name:'Second project'})).toBeVisible();
    finish!({structuredContent:pending === 'read' ? firstChangePage : {projectId,reviewedThrough:4}});
    await card.locator('main').evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await expect(card.getByRole('region',{name:'Your project catch-up'})).toHaveCount(0);
    await expect(card.locator('body')).not.toContainText('@juniper edited');
    await expect(card.locator('body')).not.toContainText('Your saved place');
    expect(calls.filter(c=>c.name==='mark_project_reviewed')).toHaveLength(pending === 'save' ? 1 : 0);
  });
}

test('a refused save erases the previous change list and avoids claiming a saved place', async ({page}) => {
  const {card} = await hostWorkspace(page,catchupView,call=>call.name==='get_project_catchup'
    ? {structuredContent:firstChangePage} : {isError:true});
  await card.getByRole('button',{name:'Catch up',exact:true}).click();
  await card.getByRole('button',{name:'Save through revision 4'}).click();
  await expect(card.getByRole('status')).toContainText('Could not confirm your saved place.');
  await expect(card.getByRole('region',{name:'Your project catch-up'})).toHaveCount(0);
  await expect(card.locator('body')).not.toContainText('@juniper edited');
  await expect(card.locator('body')).not.toContainText(entry.text);
});

test('a legacy host reads catch-up through its own tool bridge without silently saving', async ({page}) => {
  const calls: string[] = [];
  await page.exposeFunction('legacyCatchup', (name: string) => {
    calls.push(name);
    return { structuredContent: firstChangePage };
  });
  const shim = '<script>window.openai={toolOutput:' + JSON.stringify(catchupView) + ',callTool:(name)=>window.legacyCatchup(name)};</script>';
  await page.route(host+'/card', route=>route.fulfill({contentType:'text/html',body:workspaceCard(origin).replace('<head>','<head>'+shim)}));
  await page.route(host+'/host', route=>route.fulfill({contentType:'text/html',body:legacyHostPage}));
  await page.goto(host+'/host');
  const card = page.frameLocator('iframe');
  await card.getByRole('button',{name:'Catch up',exact:true}).click();
  await expect(card.getByText('Deliver the <b>blue binding</b> to Cedar bay.')).toBeVisible();
  await card.getByRole('button',{name:'Back to entries'}).click();
  expect(calls).toEqual(['get_project_catchup']);
});

test('an inconsistent history page clears its predecessor and cannot be saved', async ({page}) => {
  const calls: Call[] = [];
  const {card} = await hostWorkspace(page,catchupView,call => {
    calls.push(call);
    return {structuredContent:call.arguments.cursor ? {...lastChangePage,projectRevision:10} : firstChangePage};
  });
  await card.getByRole('button',{name:'Catch up',exact:true}).click();
  await card.getByRole('button',{name:'Next changes'}).click();
  await expect(card.getByRole('status')).toContainText('Could not verify current changes');
  await expect(card.getByRole('button',{name:/Save through/})).toHaveCount(0);
  await expect(card.locator('body')).not.toContainText('blue binding');
  expect(calls.map(c=>c.name)).toEqual(['get_project_catchup','get_project_catchup']);
});
