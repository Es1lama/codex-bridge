"""Forward only the chosen OpenCode user messages to a specific existing thread."""
import argparse, hashlib, json, sqlite3, sys, urllib.request
from pathlib import Path

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port', type=int, required=True)
    p.add_argument('--thread', required=True)
    p.add_argument('--session', required=True)
    p.add_argument('--seq', type=int, nargs='+', required=True)
    p.add_argument('--note', type=Path)
    p.add_argument('--send', action='store_true')
    args = p.parse_args()
    db = Path.home()/'.local/share/opencode/opencode.db'
    con = sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)
    blocks = []
    for seq in sorted(set(args.seq)):
        row = con.execute("SELECT data FROM session_message WHERE session_id=? AND seq=? AND type='user'", (args.session, seq)).fetchone()
        if not row:
            sys.exit(f'第 {seq} 条不存在或不是用户消息，未发送')
        msg = json.loads(row[0])
        meta = msg.get('metadata') or {}
        if not msg.get('text') or meta.get('attachments') or meta.get('comments') or meta.get('displayText',msg['text']) != msg['text']:
            sys.exit(f'第 {seq} 条需要核对附件、批注或显示原文，未发送')
        blocks.append(f'【用户原话 · OpenCode #{seq}】\n'+msg['text'])
    if args.note:
        blocks.append('【协作者补充，非用户原话】\n'+args.note.read_text(encoding='utf-8'))
    prompt = '\n\n'.join(blocks)
    if not args.send:
        print(prompt)
        return
    op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def api(route, body=None):
        data = json.dumps(body,ensure_ascii=False).encode() if body else None
        req=urllib.request.Request(f'http://127.0.0.1:{args.port}/api/'+route,data,{'Content-Type':'application/json'})
        with op.open(req, timeout=30) as r:
            d=json.load(r)
        if d.get('threadId') != args.thread:
            sys.exit('线程不符，停止操作并核实目标。')
        return d
    state = api('state')
    if state.get('activeTurnId') or state['status']!='ready':
        sys.exit('目标正在运行或未就绪，未插话')
    if any(t.get('prompt')==prompt for t in state['turns']):
        sys.exit('原文已在记录中，未重发')
    result = api('send',dict(text=prompt, sender='OpenCode 原话转达',expectedThreadId=args.thread,idleOnly=True))
    if not result.get('turnId') or result.get('steered') or not any(t['id']==result['turnId'] and t.get('prompt')==prompt for t in api('state')['turns']):
        sys.exit('未能验证回执，先核对页面，勿直接重发')
    print(json.dumps(dict(thread=args.thread,turn=result['turnId'],seq=args.seq,sha256=hashlib.sha256(prompt.encode()).hexdigest())))
if __name__=='__main__':
    main()
