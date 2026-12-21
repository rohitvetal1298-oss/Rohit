"""Per-scene vertical images with network providers and deterministic gradient fallback."""
import os, random, subprocess, time
from yt_common import log

def gradient(path, seed=0):
    try:
        from PIL import Image, ImageDraw
        random.seed(seed); im=Image.new('RGB',(1080,1920)); px=im.load()
        a=(random.randint(8,25),random.randint(10,28),random.randint(25,48)); b=(random.randint(45,75),random.randint(15,30),random.randint(45,70))
        for y in range(1920):
            q=y/1919
            c=tuple(int(a[i]*(1-q)+b[i]*q) for i in range(3))
            for x in range(1080): px[x,y]=c
        d=ImageDraw.Draw(im); d.ellipse((220,300,860,940),outline=(90,80,105),width=8); im.save(path); return
    except Exception: pass
    subprocess.run(['ffmpeg','-y','-f','lavfi','-i','color=c=0x17182b:s=1080x1920','-frames:v','1',path],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
def scene_image(prompt,path,index,offline=False):
    if not offline:
        try:
            import requests
            for attempt in range(3):
                seed=random.randint(1,2**31-1)
                url='https://image.pollinations.ai/prompt/'+requests.utils.quote(prompt[:900])
                r=requests.get(url,params={'width':1080,'height':1920,'seed':seed,'nologo':'true'},timeout=40)
                if r.ok and r.headers.get('content-type','').startswith('image/'):
                    open(path,'wb').write(r.content); log(f"scene {index}: Pollinations"); return
                time.sleep(2+attempt)
        except Exception as e: log(f"scene {index}: Pollinations unavailable: {e}")
        key=os.getenv('PEXELS_API_KEY')
        if key:
            try:
                import requests
                r=requests.get('https://api.pexels.com/v1/search',headers={'Authorization':key},params={'query':prompt[:100],'orientation':'portrait','per_page':1},timeout=15)
                photo=r.json()['photos'][0]; img=requests.get(photo['src']['portrait'],timeout=20); img.raise_for_status(); open(path,'wb').write(img.content); log(f"scene {index}: Pexels"); return
            except Exception as e: log(f"scene {index}: Pexels unavailable: {e}")
    gradient(path,index); log(f"scene {index}: gradient fallback")
