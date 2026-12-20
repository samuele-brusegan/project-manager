"""Generate a real merge and verify the graph survives fast relay scans."""
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent import relay as agent

with tempfile.TemporaryDirectory() as repo:
    def git(*args):
        return subprocess.check_output(
            ['git', '-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
             '-c', 'commit.gpgsign=false', *args], text=True, stderr=subprocess.PIPE).strip()

    git('init', '-b', 'main')
    git('commit', '--allow-empty', '-m', 'root')
    root = git('rev-parse', 'HEAD')
    git('switch', '-c', 'feature')
    git('commit', '--allow-empty', '-m', 'branch | subject')
    tip = git('rev-parse', 'HEAD')
    git('switch', 'main')
    git('merge', '--no-ff', 'feature', '-m', 'merge')
    head = git('rev-parse', 'HEAD')
    report = agent.git_log(repo)
    graph = {row[0]:row for row in report['data']['graph']}
    assert report['data']['branches'] == {'main':head,'feature':tip}
    assert graph[head][1] == [root,tip] and graph[tip][1] == [root]
    assert graph[tip][4] == 'branch | subject'
    Path(repo, 'work.txt').write_text('pending')
    status = agent.git_status(repo)
    assert status['data']['modified_at']
    state = agent.RelayState()
    state.update([status,report])
    state.update([status])
    assert report in state.snapshot()
    state.update([])
    assert not state.snapshot()
print('Git graph checks OK')
