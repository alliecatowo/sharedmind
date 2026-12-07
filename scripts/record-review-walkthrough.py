"""Record fictional owners against a disposable, loopback-only Worker. Never remote."""
import argparse
import base64
import hashlib
from http.cookies import SimpleCookie
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import sys
import sqlite3
import ssl
from urllib.request import HTTPSHandler, build_opener
import subprocess
import tempfile
import time
from urllib.error import URLError

root = Path(__file__).resolve().parents[1]
api = root / 'apps/api'
with socket.socket() as handle:
    handle.bind(('127.0.0.1', 0))
    port = handle.getsockname()[1]
origin = f'https://127.0.0.1:{port}'
site_owners = {'alice': secrets.token_urlsafe(32), 'bob': secrets.token_urlsafe(32)}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True, help='New directory for local-only recording and sanitized receipts')
args = parser.parse_args()
args.output.mkdir(mode=0o700, parents=True, exist_ok=True)
if any(args.output.iterdir()):
    parser.error('Output directory must be empty')
profile_ids = {'alice': '91e5ebb9-6176-4fcd-b4fe-a91d0bdfe6c2', 'bob': '799516cb-b054-4288-97b6-e89aac7beac3'}

sys.dont_write_bytecode = True
probe_path = root / 'scripts/test-staging.py'
loader = importlib.util.spec_from_file_location('protocol', probe_path)
probe = importlib.util.module_from_spec(loader)
loader.loader.exec_module(probe)
probe.SITE, probe.CALLBACK = origin, 'http://localhost:7777/callback'


class Synthetic(probe.Client):
    def __init__(self, owner):
        super().__init__()
        self.owner = owner
        self.consent_cookies = {}
        self.http = build_opener(probe.NoRedirect(), HTTPSHandler(context=ssl.create_default_context(cafile=str(cert))))

    def request(self, path, *args, headers=None, **kwargs):
        sent = headers or {}
        consent = path == '/authorize' or path.startswith('/authorize?')
        if consent or path.startswith('/api/'):
            # These random, local-only fixture sessions never leave loopback TLS.
            cookies = {'__Host-sharedmind': site_owners[self.owner]}
            if consent:
                cookies.update(self.consent_cookies)
            sent = {**sent, 'Cookie': '; '.join(name + '=' + value for name, value in cookies.items())}
        response, body = super().request(path, *args, headers=sent, **kwargs)
        if consent:
            for header in response.get_all('Set-Cookie', []):
                parsed = SimpleCookie()
                parsed.load(header)
                self.consent_cookies.update({name: value.value for name, value in parsed.items()})
        return response, body

    def tool_raw(self, name, args):
        return self.rpc('tools/call', {'name': name, 'arguments': args})

    def web(self, path, data=None, method=None, expected=(200, 201, 202), headers=None):
        return self.request('/api' + path, data, method=method, expected=expected, headers=headers)[1]

    def grant(self):
        assert self.web('/auth/session')['user']['id'] == self.owner
        _, client = self.request('/oauth/register', {
            'client_name': 'Synthetic SharedMind QA ' + self.owner,
            'redirect_uris': [probe.CALLBACK],
            'token_endpoint_auth_method': 'none',
            'grant_types': ['authorization_code', 'refresh_token'],
            'response_types': ['code'],
        })
        self.authorize(client)
        assert self.tool('get_profile', {})['id'] == profile_ids[self.owner]
        return client['client_id']


def command(*args, log, env):
    subprocess.run(('pnpm', 'exec', 'wrangler', *args), cwd=api, env=env, check=True,
                   stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)


def review(state):
    alice, bob = Synthetic("alice"), Synthetic("bob")
    assert alice.grant() != bob.grant()
    invitation = alice.web("/invitations", {"idempotencyKey": "fictional-review-connection"})["invitation"]
    preview = bob.web("/invitations/preview", {"code": invitation["code"]})
    connection = bob.web("/invitations/accept", {
        "code": invitation["code"], "expectedInviter": preview["inviter"], "expectedUserId": bob.web("/profile")["profile"]["userId"],
    })["connection"]["id"]
    owners = {client.owner: {"web": site_owners[client.owner], "oauth": client.bearer} for client in (alice, bob)}
    # Only stdin carries temporary local credentials. The browser recording excludes
    # login and browser chrome. No storage state, traces or headers are published.
    manifest = {"origin": origin, "output": str(args.output.resolve()), "owners": owners, "connectionId": connection}
    subprocess.run(["node", str(root / "scripts/record-review-walkthrough.cjs")], cwd=root, check=True,
                   input=json.dumps(manifest), text=True, timeout=180,
                   env=os.environ | {"NODE_EXTRA_CA_CERTS": str(cert)})
    for file in Path(state).rglob("*.sqlite"):
        db = sqlite3.connect(file.as_uri() + "?mode=ro", uri=True)
        try:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='unattended_steps'").fetchone():
                continue
            counts = db.execute("SELECT seq,finished FROM unattended_steps ORDER BY seq").fetchall()
            assert counts == [(0, 0), (1, 0), (2, 1)], counts
            events = db.execute("SELECT event_type,count(*) FROM outbox_events GROUP BY event_type ORDER BY event_type").fetchall()
            report = args.output / "receipts.json"
            data = json.loads(report.read_text())
            data["persistedChecks"] = {"unattendedSteps": [{"sequence": n, "finished": bool(done)} for n,done in counts], "outboxEvents": [{"type": kind, "count": count} for kind,count in events], "remoteCallbacksExecuted": False}
            report.write_text(json.dumps(data, indent=2) + "\n")
            break
        finally:
            db.close()
    else:
        raise RuntimeError("Disposable database missing")
    print("Local recording and sanitized receipts verified; no remote account or host used.", flush=True)


env = os.environ | {'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1'}
with tempfile.TemporaryDirectory(prefix='sharedmind-pr34-proof.') as state, tempfile.TemporaryFile() as log:
    cert = Path(state) / 'loopback-cert.pem'
    key = Path(state) / 'loopback-key.pem'
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
                    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
                    '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', str(key), '-out', str(cert)],
                   check=True, stdout=log, stderr=subprocess.STDOUT)
    command('d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state, log=log, env=env)
    seed = Path(state) / 'fixture.sql'
    fixture_sql = ['''INSERT INTO auth_user (id,username) VALUES ('alice','alice'),('bob','bob');''']
    for owner, value in site_owners.items():
        fixture_sql.append(f"INSERT INTO agents (user_id,id,handle,display_name,created_at) VALUES ('{owner}','{profile_ids[owner]}','{owner}','Fictional {owner.title()}',unixepoch());")
        digest = hashlib.sha256(value.encode()).hexdigest()
        fixture_sql.append(f"INSERT INTO auth_session (id,user_id,token_hash,expires_at) VALUES ('session-{owner}','{owner}','{digest}',unixepoch()+3600);")
    seed.write_text('\n'.join(fixture_sql))
    command('d1', 'execute', 'DB', '--local', '--persist-to', state, '--file', str(seed), log=log, env=env)
    worker = subprocess.Popen(
        ['pnpm', 'exec', 'wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', str(port),
         '--local-protocol', 'https', '--https-cert-path', str(cert), '--https-key-path', str(key),
         '--var', 'ORIGIN:' + origin, '--var', 'CONTENT_KEY:' + base64.b64encode(secrets.token_bytes(32)).decode(),
         '--persist-to', state, '--show-interactive-dev-session=false'],
        cwd=api, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
    )
    try:
        for count in range(60):
            try:
                if Synthetic('alice').request('/health')[1]['status'] == 'ok':
                    break
            except URLError:
                pass
            if worker.poll() is not None:
                raise RuntimeError('The disposable Worker exited')
            time.sleep(0.3)
        else:
            raise RuntimeError('The disposable Worker did not become ready')
        review(state)
    finally:
        if worker.poll() is None:
            os.killpg(worker.pid, signal.SIGTERM)
            worker.wait(timeout=10)
