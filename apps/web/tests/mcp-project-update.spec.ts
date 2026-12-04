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
