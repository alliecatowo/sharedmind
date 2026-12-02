import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { getSession } from '../auth';
import type { Env } from '../env';
import { BrokerError, idempotencyKey, parse, uid, userText } from './contracts';
import { invitationHash } from './crypto';
import { requireRecord } from './db';
import {
  exchangeLocalReplyCode, issueLocalReplyCode, localReplyPeer, localReplySecret, readLocalReplyGrant, revokeLocalReplyGrant,
} from './local-reply-grants';
import { getConversation, submitResponse } from './messaging';

type LocalEnv = { Bindings: Env; Variables: { userId: string } };
type LocalContext = Context<LocalEnv>;
const secret = z.string().regex(localReplySecret);
const pairing = z.strictObject({ exchange: uid, challenge: secret, state: secret });
const tokenInput = z.strictObject({ code: secret, verifier: secret, state: secret });
const proposedWording = z.string().max(1_200).refine((value) => {
  const checked = userText.safeParse(value);
  return checked.success && checked.data === value;
});
const proposalInput = z.strictObject({ wording: proposedWording, idempotencyKey });
const safeHtml: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => safeHtml[character]!);
const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`;

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)} · SharedMind</title>
  <style>
  body{color:#192925;background:#f5f6f1;font:17px/1.6 system-ui;margin:auto;padding:7vh 24px;max-width:580px}
  h1{line-height:1.15}a{color:#245544}button{cursor:pointer;font:inherit;margin:8px 0;padding:10px 15px;border:1px solid #54665e;border-radius:8px;background:white;color:#192925}
  button.primary{background:#143d31;color:white}code,pre{overflow-wrap:anywhere;white-space:pre-wrap}
  pre{border:1px solid #ccd7ce;background:white;border-radius:8px;padding:12px}
  </style><main><strong>SharedMind</strong><h1>${escape(title)}</h1>${body}</main></html>`;
}

function conversationUrl(origin: string, id: string) {
  const url = new URL('/conversation/', origin);
  url.searchParams.set('id', id);
  return url.href;
}

function loginFor(c: LocalContext) {
  return c.redirect('/login/?next=' + encodeURIComponent('/local-reply' + new URL(c.req.url).search), 303);
}

function revokeForm(exchange: string, subject: string) {
  return `<form method="post" action="/local-reply">${field('exchange', exchange)}${field('subject', subject)}
    <button name="decision" value="revoke">Revoke local access and discard its pending reply</button></form>`;
}

function copyableCommand(command: string) {
  return `<pre id="vault-command">${escape(command)}</pre>
    <button type="button" id="copy-vault-command" hidden>Copy command</button>
    <span id="vault-copy-status" role="status"></span>
    <script>(() => {
    const command = document.getElementById('vault-command');
    const copy = document.getElementById('copy-vault-command');
    const status = document.getElementById('vault-copy-status');
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(command.textContent);
        status.textContent = ' Command copied.';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(command);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        status.textContent = ' Command selected. Use your copy shortcut.';
      }
    });
    })();</script>`;
}

async function signedGrant(c: LocalContext) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('Authorization') ?? '')?.[1];
  if (!bearer) throw new BrokerError(401, 'local_grant_required', 'Authorize this exchange from the local Vault.');
  return readLocalReplyGrant(c.env, await invitationHash(bearer));
}

async function jsonInput(c: LocalContext) {
  if (c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new BrokerError(400, 'invalid_input', 'Send the local reply request as JSON.');
  }
  return c.req.json();
}

export function createLocalReplyRoutes() {
  const app = new Hono<LocalEnv>();
  app.use('*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });
  app.onError((cause, c) => {
    if (cause instanceof BrokerError) return c.json({ error: { code: cause.code, message: cause.message } }, cause.status);
    if (cause instanceof SyntaxError) return c.json({ error: { code: 'invalid_input', message: 'Check the submitted fields.' } }, 400);
    return c.json({ error: { code: 'service_unavailable', message: 'SharedMind could not complete this request.' } }, 503);
  });

  app.get('/', async (c) => {
    const session = await getSession(c);
    if (!session) return loginFor(c);
    const exchange = parse(uid, c.req.query('exchange'));
    const peer = await localReplyPeer(c.env, session.id, exchange);
    const back = `<p><a href="${escape(conversationUrl(c.env.ORIGIN, exchange))}">Back to this exchange</a></p>`;
    const participant = `<p>Signed in as <b>${escape(session.username)}</b>. Incoming request from
      <b>${escape(peer.display_name)} (@${escape(peer.handle)})</b>.</p>`;
    const challenge = c.req.query('challenge');
    const state = c.req.query('state');
    if (!peer.allowed) {
      return c.html(page('Local reply unavailable', `${participant}
        <p>Your disclosure policy currently prevents a reply on this topic.</p>
        ${revokeForm(exchange, session.id)}${back}`));
    }
    if (challenge === undefined && state === undefined) {
      const command = `pnpm vault reply "Your bank" --account "personal" --exchange "${conversationUrl(c.env.ORIGIN, exchange)}"`;
      return c.html(page('Reply from your local Vault', `${participant}
        <p>You need a Vault file and a reviewed bank on this computer. From your SharedMind checkout, replace “Your bank” and “personal” with your bank name and Vault account label.</p>
        ${copyableCommand(command)}
        <p>The Vault previews a note in your terminal before you can upload an encrypted draft. The other participant receives the reply after you approve its exact wording in SharedMind.</p>
        <p><a href="/approvals/">Review pending approvals</a></p>${revokeForm(exchange, session.id)}${back}`));
    }
    const request = parse(pairing, { exchange, challenge, state });
    return c.html(page('Authorize one local Vault reply', `${participant}
      <p>Allow the terminal that opened this page to read this one request and propose one draft for up to 10 minutes.
      The final release still requires your approval in SharedMind.</p>
      <form method="post" action="/local-reply">${field('exchange', exchange)}${field('challenge', request.challenge)}
        ${field('state', request.state)}${field('subject', session.id)}
        <button class="primary" name="decision" value="authorize">Allow this exchange</button>
      </form>${revokeForm(exchange, session.id)}${back}`));
  });
  app.post('/', async (c) => {
    if (c.req.header('Origin') !== c.env.ORIGIN) {
      throw new BrokerError(403, 'origin_required', 'Open SharedMind to authorize a local reply.');
    }
    const session = await getSession(c);
    if (!session) throw new BrokerError(401, 'authentication_required', 'Sign in to SharedMind first.');
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new BrokerError(400, 'invalid_input', 'Check the local authorization form.');
    }
    if (form.get('subject') !== session.id) {
      throw new BrokerError(403, 'account_changed', 'Your signed-in account changed. Open the consent link again.');
    }
    const exchange = parse(uid, form.get('exchange'));
    const decision = parse(z.enum(['authorize', 'revoke']), form.get('decision'));
    const back = `<p><a href="${escape(conversationUrl(c.env.ORIGIN, exchange))}">Back to this exchange</a></p>`;
    if (decision === 'revoke') {
      await revokeLocalReplyGrant(c.env, session.id, exchange);
      return c.html(page('Local access revoked', `<p>Any pending draft from that authorization was discarded.</p>${back}`));
    }
    const request = parse(pairing, { exchange, challenge: form.get('challenge'), state: form.get('state') });
    const { code } = await issueLocalReplyCode(
      c.env, { userId: session.id, sessionId: session.sessionId }, exchange, request.challenge, request.state,
    );
    return c.html(page('Return to your local Vault', `
      <p>Paste this one-use code into the terminal that opened the consent page.</p>
      <pre id="local-reply-code">${escape(code)}</pre>
      <p>After preparing a draft in the terminal, review and approve its exact wording in <a href="/approvals/">Approvals</a>.</p>
      ${revokeForm(exchange, session.id)}${back}`));
  });
  app.post('/token', async (c) => {
    const { code, verifier, state } = parse(tokenInput, await jsonInput(c));
    return c.json(await exchangeLocalReplyCode(c.env, code, verifier, state));
  });
  app.get('/exchange', async (c) => {
    const grant = await signedGrant(c);
    const conversation = await getConversation(c.env, grant.owner_user_id, grant.conversation_id);
    const request = requireRecord(conversation.messages.find((message) => message.kind === 'request'), 'Incoming request');
    await readLocalReplyGrant(c.env, grant.accessHash);
    return c.json({
      conversationId: grant.conversation_id, connectionId: grant.connection_id, peer: conversation.peer,
      topic: conversation.topic, question: request.text, state: conversation.state,
    });
  });
  app.post('/propose', async (c) => {
    const grant = await signedGrant(c);
    const input = parse(proposalInput, await jsonInput(c));
    const receipt = await submitResponse(c.env, grant.owner_user_id, {
      conversationId: grant.conversation_id, idempotencyKey: input.idempotencyKey,
      decision: 'respond', answer: input.wording,
    }, grant);
    return c.json({ receipt }, 202);
  });
  return app;
}
