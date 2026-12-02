import { AuthorizationError, OAuthAuthorizationServer, OAuthError } from '@cloudflare/workers-oauth-provider';
import type { Context } from 'hono';
import type { Env } from './env';
import { getSession } from './auth';

export const scopes = ['sharedmind:read','sharedmind:write','sharedmind:events'];
export type Principal = {userId:string;generation:string};
const ttl=30*86400;
const chatCallback='https://chatgpt.com/connector_platform_oauth_redirect';
export function authorization(env:Pick<Env,'ORIGIN'|'ENVIRONMENT'>) {
  const redirectAllowed = (uri:unknown) => uri===chatCallback || (env.ENVIRONMENT==='development' && uri==='http://localhost:7777/callback');
  return new OAuthAuthorizationServer<Env>({
    issuer:env.ORIGIN,resources:[env.ORIGIN+'/mcp'],scopesSupported:[...scopes,'offline_access'],
    clientRegistrationEndpoint:'/oauth/register',accessTokenTTL:900,refreshTokenTTL:ttl,
    clientRegistrationCallback:({clientMetadata})=>{
      const uris=clientMetadata.redirect_uris;
      if(!Array.isArray(uris)||!uris.length||uris.some(uri=>!redirectAllowed(uri)))return {description:'Use the exact registered ChatGPT redirect URI.'};
    },
    tokenExchangeCallback:async ({props,env:bindings})=>{
      const p=props as Principal;
      if(!await bindingExists(bindings,p.userId,p.generation)) throw new OAuthError('invalid_grant',{description:'Reconnect the SharedMind account.'});
    },
  });
}
export async function bindingExists(env:Pick<Env,'DB'>,userId:string,generation:string) {
  return Boolean(await env.DB.prepare('SELECT 1 FROM oauth_binding WHERE user_id=? AND generation=? AND expires_at>unixepoch()').bind(userId,generation).first());
}
export async function grantIsLive(env:Pick<Env,'DB'|'ORIGIN'|'ENVIRONMENT'|'OAUTH_KV'>,userId:string,generation:string) {
  if(!await bindingExists(env,userId,generation))return false;
  const helpers=authorization(env).getOAuthApi(env as Env);
  let cursor:string|undefined;
  do {
    const page=await helpers.listUserGrants(userId,{limit:100,cursor});
    if(page.items.some(item=>item.metadata?.generation===generation))return true;
    cursor=page.cursor;
  }while(cursor);
  return false;
}
export async function revokeGrants(env:Env,userId:string,generation:string) {
  const oauth=authorization(env).getOAuthApi(env);
  let cursor:string|undefined;
  do {
    const page=await oauth.listUserGrants(userId,{cursor,limit:100});
    for(const grant of page.items) if(grant.metadata?.generation===generation) await oauth.revokeGrant(grant.id,userId);
    cursor=page.cursor;
  }while(cursor);
}
const escapeHtml=(v:string)=>v.replace(/[<>&"']/g,c=>'&#'+c.charCodeAt(0)+';');
const scopeLabels:Record<string,string>={
  'sharedmind:read':'Read your profile, connections and permitted conversations',
  'sharedmind:write':'Create invitations and exchange messages under your disclosure rules',
  'sharedmind:events':'Receive signed incoming-message and response notifications',
  offline_access:'Keep your Work task connected while you are away',
};
export async function authorize(c:Context<{Bindings:Env; Variables:{userId:string}}>) {
  const req=c.req.raw;
  const oauth=authorization(c.env).getOAuthApi(c.env);
  const session=await getSession(c);
  if(!session){
    return c.redirect('/login/?next='+encodeURIComponent('/authorize'+new URL(req.url).search),303);
  }
  try {
    if(req.method==='GET') {
      const request=await oauth.parseAuthRequest(req);
      if(!request.codeChallenge || request.codeChallengeMethod!=='S256' || request.scope.some(s=>!Object.hasOwn(scopeLabels,s)))return c.text('Use S256 PKCE and supported permission scopes.',400);
      if(!request.scope.length) request.scope=[...scopes];
      const details=await oauth.describeConsent(request);
      const consent=await oauth.beginConsent(request);
      const h=escapeHtml;
      consent.headers.set('Content-Type','text/html; charset=utf-8');
      consent.headers.set('Cache-Control','no-store');
      const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to SharedMind</title><style>body{color:#192925;background:#f5f6f1;font:17px/1.6 system-ui;margin:auto;padding:7vh 24px;max-width:520px}h1{line-height:1.13}button{padding:12px 20px;font:inherit;border:1px solid #54665e;border-radius:8px;background:white;margin:8px 8px 0 0;cursor:pointer}button:first-of-type{background:#143d31;color:white}li{margin:8px 0}</style><main><strong>SharedMind</strong><h1>Connect ${h(details.clientName)}?</h1><p>You’re signed in as <b>${h(session.username)}</b>. Continuing sends authorization to <b>${h(details.redirectHost)}</b>.</p><ul>${request.scope.map(s=>'<li>'+h(scopeLabels[s])+'</li>').join('')}</ul><p>You can disconnect this account in Settings.</p><form method="post"><input type="hidden" name="handle" value="${h(consent.handle)}"><input type="hidden" name="subject" value="${h(session.id)}"><button name="decision" value="approve">Allow connection</button><button name="decision" value="deny">Decline</button></form></main></html>`;
      return new Response(html,{headers:consent.headers});
    }
    if(req.headers.get('Origin')!==c.env.ORIGIN)return c.text('Open the consent screen again.',403);
    const form=await req.formData();
    if(form.get('subject')!==session.id)return c.text('Your account changed. Restart authorization.',400);
    const handle=String(form.get('handle')??'');
    if(form.get('decision')!=='approve'){
      const denied=await oauth.denyConsent(req,handle);return new Response(null,{status:303,headers:denied.headers});
    }
    const approved=await oauth.approveConsent(req,handle);
    const generation=crypto.randomUUID();
    const {redirectTo}=await oauth.completeAuthorization({request:approved.request,userId:session.id,scope:approved.request.scope,metadata:{generation},props:{userId:session.id,generation}});
    await c.env.DB.prepare('INSERT INTO oauth_binding(user_id,generation,expires_at) VALUES(?,?,unixepoch()+?) ON CONFLICT(user_id) DO UPDATE SET generation=excluded.generation,authorized_at=unixepoch(),expires_at=excluded.expires_at').bind(session.id,generation,ttl).run();
    approved.headers.set('Location',redirectTo);return new Response(null,{status:303,headers:approved.headers});
  }catch(e){
    if(e instanceof AuthorizationError && e.redirectTo)return c.redirect(e.redirectTo,302);
    if(e instanceof AuthorizationError || e instanceof OAuthError || e instanceof TypeError)return c.text('Authorization request expired or invalid. Reconnect from ChatGPT.',400);
    throw e;
  }
}
