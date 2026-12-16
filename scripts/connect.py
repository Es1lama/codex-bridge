"""Mac foreground supervisor. Stops on deadline or local shutdown."""
import json, subprocess, time, shlex, sys, os, signal
from pathlib import Path
root=Path(__file__).resolve().parent
work=Path(sys.argv[1]).resolve()
cfg=json.loads((work/'config.json').read_text())
end=cfg['expires']//1000
if not 0<end-time.time()<=86401: sys.exit(0)
relay=(root/'forward.py').read_text()
remote=shlex.join(['python3','-IBu','-c',relay,str(cfg['public']),str(cfg['reverse']),str(end)])
def stop(*args):raise SystemExit(0)
signal.signal(signal.SIGTERM,stop)
ssh=None
node=subprocess.Popen([cfg['node'],root/'mobile.mjs',work])
try:
    time.sleep(1)
    while time.time()<end and node.poll() is None:
        rule='127.0.0.1:{}:127.0.0.1:{}'.format(cfg['reverse'],cfg['port'])
        ssh=subprocess.Popen(['/usr/bin/ssh','-Ta','-x','-S','none','-oBatchMode=yes','-oStrictHostKeyChecking=yes',
            '-oExitOnForwardFailure=yes','-oConnectTimeout=10','-oServerAliveInterval=15','-oServerAliveCountMax=2',
            '-R',rule,cfg['alias'],remote], stdin=subprocess.PIPE)
        while ssh.poll() is None and time.time()<end and node.poll() is None:
            try:
                ssh.stdin.write(b'.')
                ssh.stdin.flush()
            except BrokenPipeError:break
            time.sleep(min(12,max(0,end-time.time())))
        if ssh.poll() is None: ssh.terminate()
        ssh.wait(timeout=10)
        if ssh.returncode!=255:break
        time.sleep(25)
finally:
    if ssh and ssh.poll() is None:ssh.terminate()
    if node.poll() is None:node.terminate()
    node.wait(timeout=5)
