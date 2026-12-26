"""Integration checks with synthetic credentials and an ephemeral loopback port."""
import hmac
import json
import os
import secrets
import sys
import tempfile
import threading
import time
from http.client import HTTPConnection
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent import relay as agent

origin = 'http://localhost:8092'
cfg = dict(HUB_URL='https://hub.example/', HUB_RELAY_ORIGINS=origin,
           HUB_TOKEN=secrets.token_hex(32))
handler = agent.make_relay_handler(cfg, agent.RelayState(), {}, update_token='test')
server = agent.ThreadingHTTPServer(('127.0.0.1', 0), handler)
threading.Thread(target=server.serve_forever, daemon=True).start()


def proof(site, key=None, age=0):
    stamp = int(time.time()) - age
    nonce = secrets.token_hex(16)
    msg = f'{site}\nGET\n/reports\n{stamp}\n{nonce}'.encode()
    secret = key or agent.relay_key(cfg, int(time.time()) // 600)
    return f'{stamp}:{nonce}:' + hmac.digest(secret.encode(), msg, 'sha256').hex()


def request(site, signature='', path='/reports', method='GET'):
    conn = HTTPConnection(*server.server_address, timeout=3)
    headers = {'X-Project-Hub-Proof': signature}
    if site:
        headers['Origin'] = site
    conn.request(method, path, headers=headers)
    res = conn.getresponse()
    body = res.read()
    conn.close()
    if res.status == 403:
        assert b'reports' not in body and b'update_token' not in body
    if res.status == 200:
        assert json.loads(body)['ok'] and res.getheader('Access-Control-Allow-Origin') == site
    return res.status


try:
    assert request(None) == request(origin) == 403
    assert request(origin, proof(origin, 'wrong')) == 403
    assert request(origin, proof(origin, age=90)) == 403
    for other in ['http://localhost:8080', 'https://other.example', 'null']:
        assert request(other, proof(other)) == 403
    for site in [origin, 'https://hub.example']:
        signature = proof(site)
        assert request(site, signature, '/health') == 403
        assert request(site, signature, '/update', 'POST') == 403
        assert request(site, signature) == 200
        assert request(site, signature) == 403

    old_config = os.environ.get('PROJECT_HUB_RELAY_CONFIG')
    with tempfile.TemporaryDirectory() as tmp:
        os.environ['PROJECT_HUB_RELAY_CONFIG'] = str(Path(tmp) / 'config.env')
        exposed = Path(tmp) / 'exposed'
        child = exposed / 'child'
        (child / '.git').mkdir(parents=True)
        assert agent.sync_exposure_from_response({'expose_paths': [str(exposed), 'relative/path']})
        assert agent.load_exposed_paths() == [str(exposed)]
        assert not agent.sync_exposure_from_response({'expose_paths': [str(exposed)]})
        assert agent.repository_roots({}) == [exposed]
        assert not agent.sync_exposure_from_response({})
        assert agent.load_exposed_paths() == [str(exposed)]
        assert agent.sync_exposure_from_response({'expose_paths': []})
        assert agent.load_exposed_paths() == []
        assert agent.repository_roots({}) == []

        repo = Path(tmp) / 'repo'
        repo.mkdir()
        marker = Path(tmp) / 'fsmonitor-executed'
        hook = Path(tmp) / 'fsmonitor-hook'
        hook.write_text(f'#!/bin/sh\ntouch {marker}\n', encoding='utf-8')
        hook.chmod(0o700)
        assert agent.git(repo, 'init', '-q') == ''
        agent.git(repo, 'config', 'core.fsmonitor', str(hook))
        agent.git_status(repo)
        assert not marker.exists()

        tracked = repo / 'tracked.txt'
        tracked.write_text('one\n', encoding='utf-8')
        agent.git(repo, 'add', 'tracked.txt')
        agent.git(repo, '-c', 'user.email=relay@example.test', '-c', 'user.name=Relay', 'commit', '-qm', 'init')
        tracked.write_text('one\ntwo\n', encoding='utf-8')
        diff_marker = Path(tmp) / 'external-diff-executed'
        diff_hook = Path(tmp) / 'external-diff-hook'
        diff_hook.write_text(f'#!/bin/sh\ntouch {diff_marker}\n', encoding='utf-8')
        diff_hook.chmod(0o700)
        agent.git(repo, 'config', 'diff.external', str(diff_hook))
        assert agent.git_diff_stats(repo) == (1, 0)
        assert not diff_marker.exists()
    if old_config is None:
        os.environ.pop('PROJECT_HUB_RELAY_CONFIG', None)
    else:
        os.environ['PROJECT_HUB_RELAY_CONFIG'] = old_config
    print('Relay checks OK')
finally:
    server.shutdown()
    server.server_close()
