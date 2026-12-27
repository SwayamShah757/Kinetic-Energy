import json, os, socket, struct, subprocess, sys, time, base64, urllib.request, shutil
CHROME, URL, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
prof = os.path.join(OUT, "prof")
port = 9471
extra = sys.argv[4:]
p = subprocess.Popen([CHROME, "--headless=new", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=%d"%port, "--user-data-dir="+prof, "--window-size=1280,860"] + extra + ["about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
errs = []
try:
    ws = None
    for _ in range(80):
        try:
            l = json.load(urllib.request.urlopen("http://127.0.0.1:%d/json"%port))
            ws = [t for t in l if t["type"]=="page"][0]["webSocketDebuggerUrl"]; break
        except Exception: time.sleep(0.25)
    path = "/" + ws.split("/",3)[3]
    s = socket.create_connection(("127.0.0.1", port)); s.settimeout(60)
    s.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"%(path,port)).encode())
    buf = b""
    while b"\r\n\r\n" not in buf: buf += s.recv(4096)
    buf = buf.split(b"\r\n\r\n",1)[1]
    def rd(n):
        global buf
        while len(buf)<n:
            c = s.recv(1<<20)
            if not c: raise EOFError
            buf += c
        o, buf = buf[:n], buf[n:]; return o
    def recv():
        data=b""
        while True:
            a,b = rd(2); n=b&127
            if n==126: n=struct.unpack(">H",rd(2))[0]
            elif n==127: n=struct.unpack(">Q",rd(8))[0]
            data += rd(n)
            if a&128: return json.loads(data)
    nid=[0]
    def send(m, **pr):
        nid[0]+=1; i=nid[0]
        d=json.dumps({"id":i,"method":m,"params":pr}).encode()
        h=bytes([129]); n=len(d)
        h += bytes([128|n]) if n<126 else (bytes([128|126])+struct.pack(">H",n) if n<65536 else bytes([128|127])+struct.pack(">Q",n))
        s.sendall(h+b"\0\0\0\0"+d)
        while True:
            r=recv()
            if r.get("id")==i: return r.get("result",{})
            mm=r.get("method"); q=r.get("params",{})
            if mm=="Runtime.exceptionThrown":
                e=q["exceptionDetails"]; errs.append("exc: "+(e.get("exception",{}).get("description") or e.get("text",""))[:400])
            elif mm=="Runtime.consoleAPICalled" and q["type"] in ("error","warning"):
                errs.append(q["type"]+": "+" ".join(str(x.get("value",x.get("description",""))) for x in q["args"])[:400])
            elif mm=="Log.entryAdded" and q["entry"]["level"] in ("error","warning"):
                errs.append("log: "+q["entry"]["text"][:400]+" "+q["entry"].get("url","")[:100])
    def ev(x):
        r=send("Runtime.evaluate", expression=x, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r: return "ERR "+r["exceptionDetails"].get("exception",{}).get("description", r["exceptionDetails"].get("text",""))[:300]
        return r.get("result",{}).get("value")
    def wait(x, t=20):
        end=time.time()+t
        while time.time()<end:
            v=ev(x)
            if v and not (isinstance(v,str) and v.startswith("ERR")): return v
            time.sleep(0.4)
        return "TIMEOUT"
    def shot(n):
        r=send("Page.captureScreenshot", format="jpeg", quality=70)
        open(os.path.join(OUT,n+".jpg"),"wb").write(base64.b64decode(r["data"]))
    for d in ("Page","Runtime","Log"): send(d+".enable")
    send("Emulation.setDeviceMetricsOverride", width=1280, height=860, deviceScaleFactor=1, mobile=False)
    send("Page.navigate", url=URL); time.sleep(2.5)
    print("kinetic", wait("!!window.Kinetic", 15))
    print("sw", ev("navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r=>r.length) : 0"))
    ev("localStorage.setItem('kinetic.tutorialDone','1'); localStorage.setItem('kinetic.avatarSeen','1'); 1")
    send("Page.navigate", url=URL); time.sleep(2.5)
    wait("!!window.Kinetic", 15)
    info = """(sel)=>{const h=document.querySelector(sel); if(!h) return 'none'; const c=h.querySelector('canvas'); const r=h.getBoundingClientRect(); const top=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2); return JSON.stringify({w:h.clientWidth,h:h.clientHeight,cw:c&&c.width,ch:c&&c.height,top:top&&(top.id||top.className||top.tagName),fail:!!h.querySelector('.k-3d-fail')});}"""
    ev("document.getElementById('kAvatarBtn').click(); 1")
    print("creator", wait("document.getElementById('kAvatar')?.dataset.ready || (document.querySelector('#kAvatarStage .k-3d-fail') && 'FAIL')", 25))
    time.sleep(1.2); print(ev("("+info+")('#kAvatarStage')")); shot("creator")
    ev("document.querySelector('#kAvatar [data-a=close]').click(); document.querySelector('[data-sec=demos]').click(); 1")
    print("demos", wait("document.getElementById('kDemos').dataset.ready || (document.querySelector('#kDemoStage .k-3d-fail') && 'FAIL')", 20))
    time.sleep(1.2); print(ev("("+info+")('#kDemoStage')"))
    print("demo avatar", ev("(()=>{const d=Kinetic.demo(); const a=d.avatar; const b=a&&a.body; const p=a&&a.rig&&a.rig.spaceP(a.rig.bones.head); return JSON.stringify({parent:!!(a&&a.root.parent), vis:a&&a.root.visible, scale:a&&a.scale, map:!!(b&&b.material.map), img:!!(b&&b.material.map&&b.material.map.image), head:p&&[p.x,p.y,p.z], lost:d.stage&&d.stage.lost, gpu:(()=>{const g=d.stage.renderer.getContext(); const e=g.getExtension('WEBGL_debug_renderer_info'); return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):''})()});})()"))
    shot("demos")
    ev("Kinetic.showSection('analyze'); document.querySelector('.example-link').click(); 1")
    print("replay", wait("document.getElementById('kReplayStage')?.dataset.ready || (document.querySelector('#kReplayStage .k-3d-fail') && 'FAIL')", 20))
    time.sleep(1.2)
    ev("(()=>{const m=document.getElementById('streakModal'); if(m) m.hidden=true; return 1})()")
    print(ev("("+info+")('#kReplayStage')")); print("mode", ev("Kinetic.replay.mode")); shot("replay")
    print("banner", ev("document.getElementById('errorBanner').hidden ? '' : document.getElementById('errorBanner').textContent"))
finally:
    seen=[]
    for e in errs:
        if e not in seen: seen.append(e)
    print("ERRORS (%d):"%len(seen)); print("\n".join(seen[:25]))
    p.terminate()
    try: p.wait(5)
    except Exception: p.kill()
    shutil.rmtree(prof, ignore_errors=True)

