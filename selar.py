#!/usr/bin/env python3
import json, subprocess, sys, urllib.request, os, time
API = "https://papagaio-store-api.icarobahia12.workers.dev"
PAGES = "https://papagaio-store.pages.dev"
LOGO = "/tmp/logo.png"
open(LOGO,"wb").write(urllib.request.urlopen(urllib.request.Request(PAGES+"/logo.png",headers={"User-Agent":"Mozilla/5.0"}),timeout=30).read())
TMP = "/tmp/selo-auto"; os.makedirs(TMP, exist_ok=True)
UA = {"User-Agent": "Mozilla/5.0"}
def get(url):
    r = subprocess.run(["curl","-sL","--fail",url], capture_output=True, timeout=120)
    if r.returncode != 0: raise RuntimeError(f"curl {r.returncode} {url}")
    return r.stdout
def progresso(pid, fase, pct):
    try:
        corpo = json.dumps({"itens":[{"id":pid,"fase":fase,"pct":pct}]}).encode()
        req = urllib.request.Request(PAGES+"/api/video/progresso", data=corpo, method="POST", headers={"content-type":"application/json"})
        urllib.request.urlopen(req, timeout=30).read()
    except Exception: pass
estado = json.loads(get(API+"/estado"))
def pend(p):
    if p.get("selo_pendente") or p.get("video_status")=="selo_pendente": return True
    return (p.get("upload_status") or {}).get("estado")=="selo_pendente"
pendentes = [p for p in estado.get("produtos",[]) if pend(p) and p.get("video") and p.get("status") not in ("excluido","postado","corrente")]
if not pendentes:
    print("sem selo pendente"); sys.exit(0)
for p in pendentes:
    pid = p["id"]; orig = f"{TMP}/{pid}-orig.mp4"; selo = f"{TMP}/{pid}-selo.mp4"
    progresso(pid,"Baixando o vídeo",5)
    open(orig,"wb").write(get(p["video"]))
    progresso(pid,"Aplicando a marca d'água",10)
    probe = subprocess.run(["ffprobe","-v","quiet","-select_streams","v:0","-show_entries","stream=width","-of","json",orig],capture_output=True,text=True,timeout=60)
    try: vw = int(json.loads(probe.stdout)["streams"][0]["width"])
    except Exception: vw = 1080
    lw = max(2, round(vw*0.26/2)*2)
    subprocess.run(["ffmpeg","-y","-v","error","-i",orig,"-i",LOGO,"-filter_complex",f"[1:v]scale={lw}:-2[logo];[0:v][logo]overlay=W-w-W*0.035:H*0.135","-c:v","libx264","-preset","veryfast","-crf","20","-pix_fmt","yuv420p","-c:a","copy","-movflags","+faststart",selo],check=True)
    progresso(pid,"Enviando o vídeo com selo",85)
    req = urllib.request.Request(API+"/nf-upload/"+pid, data=open(selo,"rb").read(), method="POST", headers={"content-type":"video/mp4","x-selo-servidor":os.environ["SELO_TOKEN"],"x-selo-aplicado":"1","User-Agent":"Mozilla/5.0"})
    out = json.loads(urllib.request.urlopen(req,timeout=120).read())
    progresso(pid,"Selo aplicado — conferindo o vídeo",90)
    print(pid, "selado ->", out.get("etapa"), out.get("numero"))
