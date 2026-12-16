"""Run over SSH stdin channel only. A temporary, bounded TLS byte relay."""
import asyncio, os, pwd, sys, time
public,private,end=map(int,sys.argv[1:])
if os.getuid()==0:
    nobody=pwd.getpwnam('nobody')
    os.setgroups([])
    os.setgid(nobody.pw_gid)
    os.setuid(nobody.pw_uid)
assert os.getuid()!=0 and 1024<public<65536 and 1024<private<65536
active=0
async def pipe(reader,writer,activity):
    while True:
        try:
            data=await asyncio.wait_for(reader.read(32768),25)
        except asyncio.TimeoutError:
            # Live monitors receive SSE even when the user is not typing.
            if time.monotonic()-activity[0]>=25:return
            continue
        if not data:return
        activity[0]=time.monotonic()
        writer.write(data)
        await asyncio.wait_for(writer.drain(),10)
async def client(reader,writer):
    global active
    if active>=12:
        writer.close()
        return
    active+=1
    peer=None
    tasks=[]
    try:
        head=await asyncio.wait_for(reader.readexactly(3),5)
        if head[:2]!=b'\x16\x03':return
        upstream,peer=await asyncio.wait_for(asyncio.open_connection('127.0.0.1',private),5)
        peer.write(head)
        activity=[time.monotonic()]
        tasks=[asyncio.create_task(pipe(reader,peer,activity)),asyncio.create_task(pipe(upstream,writer,activity))]
        await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
    except (OSError,asyncio.TimeoutError,asyncio.IncompleteReadError):
        pass
    finally:
        for t in tasks:t.cancel()
        if tasks:await asyncio.gather(*tasks,return_exceptions=True)
        if peer:peer.close()
        writer.close()
        active-=1
async def main():
    loop=asyncio.get_running_loop()
    done=asyncio.Event()
    last=loop.time()
    def beat():
        nonlocal last
        if not os.read(0,256):done.set()
        last=loop.time()
    loop.add_reader(0,beat)
    async with await asyncio.start_server(client,'0.0.0.0',public,backlog=16):
        print('forward ready',os.getuid(),flush=True)
        while not done.is_set() and loop.time()-last<55 and time.time()<end:
            try:await asyncio.wait_for(done.wait(),2)
            except asyncio.TimeoutError:pass
asyncio.run(main())
