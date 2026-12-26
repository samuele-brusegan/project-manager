#!/usr/bin/env python3
"""Exercise privileged integration boundaries in an isolated PHP container."""
import http.cookiejar
import json
import os
import pathlib
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

root = pathlib.Path(__file__).resolve().parent.parent
with tempfile.TemporaryDirectory() as tmp:
    shutil.copy(root / 'index.php', tmp)
    pathlib.Path(tmp, 'agent').mkdir()
    shutil.copy(root / 'agent' / 'relay.py', pathlib.Path(tmp, 'agent'))
    pathlib.Path(tmp, 'data').mkdir(mode=0o777)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    container_name = f'project-hub-security-test-{port}'
    container = subprocess.Popen(['docker', 'run', '--rm', '--name', container_name, '-p', f'127.0.0.1:{port}:8080',
        '-v', f'{tmp}:/app', '-w', '/app', '-e', 'ALLOW_REGISTRATION=1',
        '-e', 'GIT_SERVICE_USERS=2', '--user', f'{os.getuid()}:{os.getgid()}',
        '--entrypoint', 'php', 'project-manager-app', '-d', 'session.save_path=/tmp', '-S', '0.0.0.0:8080'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        base = f'http://127.0.0.1:{port}/index.php?api='
        def client():
            return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        def call(opener, action, payload=None, csrf=None, extra_headers=None):
            headers = {'Content-Type': 'application/json'}
            if csrf: headers['X-CSRF-Token'] = csrf
            if extra_headers: headers.update(extra_headers)
            request = urllib.request.Request(base + action, headers=headers,
                data=None if payload is None else json.dumps(payload).encode())
            try:
                response = opener.open(request, timeout=5)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                return json.load(response)
        a, b = client(), client()
        for attempt in range(50):
            try:
                session = call(a, 'session')
                break
            except (OSError, urllib.error.URLError):
                time.sleep(.1)
        else: raise RuntimeError('PHP server did not start')
        user_a = call(a, 'register', {'name':'A', 'email':'a@example.test', 'password':'password123'}, session['csrf'])
        user_b = call(b, 'register', {'name':'B', 'email':'b@example.test', 'password':'password123'}, call(b, 'session')['csrf'])
        assert user_a['user']['id'] == 2 and user_b['user']['id'] == 3
        for opener, user in ((a, user_a), (b, user_b)):
            token = user['csrf']
            project = call(opener, 'save', {'name':'Test'}, token)['id']
            call(opener, 'computer', {'name':'Host'}, token)
            computer = call(opener, 'computers')[0]['id']
            call(opener, 'location', {'project_id':project, 'computer_id':computer, 'folder':'/private/repo'}, token)
            result = call(opener, 'git-info', {'path':'/private/repo'}, token)
            if opener is a:
                assert result['error'] == 'Percorso Git non valido o non autorizzato', result
            else:
                assert result['error'] == 'Percorso non associato a un progetto a cui hai accesso', result
            result = call(opener, 'save', {'name':'Bad', 'repo_url':'javascript:alert(1)'}, token)
            assert 'URL repository non valido' in result.get('error',''), result
        token = user_a['csrf']
        assert call(a, 'account-name', {'name':'Nuovo nome'}, token)['user']['name'] == 'Nuovo nome'
        assert call(a, 'account-name', {'name':'Senza token'}).get('csrf') is True
        assert call(a, 'account-password', {'current_password':'sbagliata', 'new_password':'nuovapassword'}, token).get('error')
        changed = call(a, 'account-password', {'current_password':'password123', 'new_password':'nuovapassword'}, token)
        assert changed.get('ok') and changed.get('csrf')
        assert call(a, 'session')['user']['name'] == 'Nuovo nome'
        call(a, 'logout', {}, changed['csrf'])
        fresh = call(a, 'session')['csrf']
        assert call(a, 'login', {'email':'a@example.test', 'password':'password123'}, fresh).get('error')
        assert call(a, 'login', {'email':'a@example.test', 'password':'nuovapassword'}, fresh).get('ok')
        assert call(b, 'session')['user']['name'] == 'B'
        csrf = call(a, 'session')['csrf']
        version = call(a, 'agent-version')['version']
        assert version and all(part.isdigit() for part in version.split('.')), version
        computer = call(a, 'computers')[0]['id']
        agent_token = call(a, 'agent-token-create', {'computer_id':computer}, csrf)['token']
        auth = {'Authorization':'Bearer ' + agent_token}
        def agent_report(paths):
            reports = [{'kind':'heartbeat', 'data':{'version':'test'}}]
            reports += [{'kind':'git-status', 'path':path, 'data':{'branch':'main', 'unpushed':1, 'dirty':True}} for path in paths]
            return call(a, 'agent-report', {'agent':{'name':'Host'}, 'reports':reports}, extra_headers=auth)
        assert call(b,'agent-update',{'computer_id':computer},user_b['csrf']).get('error')
        assert call(a,'agent-update',{'computer_id':computer},csrf)['queued']
        result = agent_report(['/one', '/two'])
        assert result['accepted'] == 3 and result['update_requested']
        assert result['expose_paths'] == ['/private/repo'], result
        assert not agent_report(['/one','/two'])['update_requested']
        project_a = call(a,'list')[0]['id']
        exposed = call(a,'relay-expose',{'project_id':project_a,'folder':'/exposed/repo'},extra_headers=auth)
        assert exposed['ok'] and exposed['computer_id'] == computer and not exposed['existed'], exposed
        assert set(exposed['expose_paths']) == {'/private/repo','/exposed/repo'}, exposed
        invalid = call(a,'relay-expose',{'project_id':project_a,'folder':'relative/repo'},extra_headers=auth)
        assert 'Percorso non valido' in invalid.get('error',''), invalid
        computer_b = call(b,'computers')[0]['id']
        token_b = call(b,'agent-token-create',{'computer_id':computer_b},user_b['csrf'])['token']
        auth_b = {'Authorization':'Bearer ' + token_b}
        forbidden = call(b,'relay-expose',{'project_id':project_a,'folder':'/forbidden/repo'},extra_headers=auth_b)
        assert forbidden.get('error') == 'Non autorizzato', forbidden
        wrong_machine = call(a,'relay-expose',{'project_id':project_a,'folder':'/wrong-machine/repo','computer_id':computer_b},extra_headers=auth)
        assert wrong_machine.get('error') == 'Computer non trovato', wrong_machine
        poll = call(a,'relay-poll',extra_headers=auth)
        assert set(poll['expose_paths']) == {'/private/repo','/exposed/repo'}, poll
        assert set(agent_report(['/one','/two'])['expose_paths']) == {'/private/repo','/exposed/repo'}
        assert call(a,'list')[0]['activity_at']
        assert sorted(row['path'] for row in call(a, 'agent-state') if row['kind'] == 'git-status') == ['/one', '/two']
        assert agent_report(['/two'])['accepted'] == 2
        state = call(a, 'agent-state')
        assert [row['path'] for row in state if row['kind'] == 'git-status'] == ['/two'], state
        assert any(row['kind'] == 'heartbeat' for row in state), state
        print('Security integration checks: OK')
    finally:
        subprocess.run(['docker', 'rm', '-f', container_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        container.wait(timeout=10)
