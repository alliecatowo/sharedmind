import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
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

async function hostWorkspace(page: Page, initial: object, call: (params: Call) => Result, serverTools = true) {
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
      if (m.method === "ui/initialize") send({id:m.id,result:{protocolVersion:"2026-01-26",hostCapabilities:${serverTools ? '{serverTools:{},message:{text:{}},experimental:{"openai/message":{}}}' : '{}'}}});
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
      results: [{ id: entryId, kind: 'decision', text: 'recycled stock', version: 1, url: url + '#entry-' + entryId, authorHandle: 'juniper' }],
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
  await card.getByRole('button', { name: 'Tasks', exact: true }).click();
  await card.getByRole('button', { name: 'Load older entries' }).click();
  await expect(card.getByText('Reserve the press.')).toBeVisible();
  await card.getByRole('button', { name: 'Add entry' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill('Private idea.');
  await card.getByRole('button', { name: 'Review entry' }).click();
  await expect(card.locator('blockquote')).toHaveText('Private idea.');
  await card.getByRole('button', { name: 'Edit wording' }).click();
  await card.getByRole('textbox', { name: 'Wording' }).fill(wording);
  await card.getByRole('button', { name: 'Review entry' }).click();
  await expect(card.locator('blockquote')).toHaveText(wording);
  await expect(card.getByText('Note for Field guide (owned by @juniper)')).toBeVisible();
  await card.getByRole('button', { name: 'Add to project' }).evaluate(el => (el as HTMLButtonElement).click());
  expect(published).toBe(false);
  const audit = await new AxeBuilder({ page }).analyze();
  expect(audit.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('workspace-review.png') });
  await card.getByRole('button', { name: 'Keep private' }).click();
  expect(published).toBe(false);
  await expect(card.locator('blockquote')).toBeEmpty();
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

test('a host without server tool calls renders attributed entries and a website fallback', async ({ page }) => {
  const data = { view: 'project', writeScope: false, project: { ...project, role: 'viewer' }, url };
  const { card } = await hostWorkspace(page, data, () => { throw new Error('unexpected tool call'); }, false);
  await expect(card.locator('article').first()).toContainText(entry.text);
  await expect(card.getByRole('link', { name: 'Open on SharedMind' })).toHaveAttribute('href', url);
  await expect(card.getByRole('button', { name: 'Add entry' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Search project' })).toHaveCount(0);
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
