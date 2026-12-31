#!/usr/bin/env python3
import json, subprocess, sys, urllib.request, os, time
API = "https://papagaio-store-api.icarobahia12.workers.dev"
PAGES = "https://papagaio-store.pages.dev"
LOGO = "/tmp/logo.png"
def baixar_logo():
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
def coletar():
    # Coletor de produtos no mesmo workflow do selo (integracao sem
    # permissao para criar workflow novo). Falha aqui nunca quebra o selo.
    try:
        env = dict(os.environ)
        env["INGEST_TOKEN"] = os.environ.get("SELO_TOKEN", "")
        env["WORKER_URL"] = API
        r = subprocess.run(["node", "scripts/auto-coleta.mjs"], env=env,
                           capture_output=True, text=True, timeout=480)
        print("coletor rc", r.returncode)
        print((r.stdout or "")[-2000:])
        if r.returncode != 0:
            print("coletor erro", (r.stderr or "")[-1000:])
    except Exception as e:
        print("coletor falhou", e)

try:
    estado = json.loads(get(API+"/estado?leve=1"))
except Exception as e:
    print("estado falhou", e); coletar(); sys.exit(0)
def pend(p):
    if p.get("selo_pendente") or p.get("video_status")=="selo_pendente": return True
    return (p.get("upload_status") or {}).get("estado")=="selo_pendente"
pendentes = [p for p in estado.get("produtos",[]) if pend(p) and p.get("video") and p.get("status") not in ("excluido","postado","corrente")]
if not pendentes:
    print("sem selo pendente"); coletar(); sys.exit(0)
try:
    baixar_logo()
except Exception as e:
    print("logo falhou", e); coletar(); sys.exit(0)
for p in pendentes:
  try:
      pid = p["id"]; orig = f"{TMP}/{pid}-orig.mp4"; selo = f"{TMP}/{pid}-selo.mp4"
      progresso(pid,"Baixando o vídeo",5)
      open(orig,"wb").write(get(p["video"]))
      progresso(pid,"Aplicando a marca d'água",10)
      # Qualidade travada p/ Shopee: saida sempre 1080x1920 (9:16), sem
      # distorcer (scale increase + crop central), lanczos, crf baixo.
      filtro = ("[0:v]scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,"
                "crop=1080:1920,setsar=1[base];"
                "[1:v]scale=280:-2:flags=lanczos[logo];"
                "[base][logo]overlay=W-w-W*0.035:H*0.135,format=yuv420p[v]")
      subprocess.run(["ffmpeg","-y","-v","error","-i",orig,"-i",LOGO,"-filter_complex",filtro,
                      "-map","[v]","-map","0:a?",
                      "-c:v","libx264","-preset","veryfast","-crf","16",
                      "-maxrate","12M","-bufsize","24M","-profile:v","high","-level","4.1",
                      "-pix_fmt","yuv420p","-c:a","copy","-movflags","+faststart",selo],check=True)
      progresso(pid,"Enviando o vídeo com selo",85)
      req = urllib.request.Request(API+"/nf-upload/"+pid, data=open(selo,"rb").read(), method="POST", headers={"content-type":"video/mp4","x-selo-servidor":os.environ["SELO_TOKEN"],"x-selo-aplicado":"1","User-Agent":"Mozilla/5.0"})
      out = json.loads(urllib.request.urlopen(req,timeout=120).read())
      progresso(pid,"Selo aplicado — conferindo o vídeo",90)
      print(pid, "selado ->", out.get("etapa"), out.get("numero"))
  except Exception as e:
    print("selo falhou", e)
# v335: selou nesta rodada -> nao roda coletor (ate 8min) segurando a
# fila concurrency do workflow; proxima rodada (cron/dispatch) coleta.
print("selados nesta rodada; coletor fica pra proxima rodada")
