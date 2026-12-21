#!/usr/bin/env python3
"""Cloud-only vertical Shorts renderer. Phone never renders media."""
import argparse, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path
from yt_common import load_storyboard, validate_storyboard, reveal_errors, telegram_notify, log, paused
from yt_visuals import scene_image
from yt_timing import FPS, make_scene_voices, fit_scenes, scene_voice_track, scene_word_times
from yt_ass import make_ass
ROOT=Path(__file__).resolve().parents[1]
def upload_hook(storyboard, video_path):
    # Part 5 upload hook: keep cloud upload isolated from rendering and dry-run paths.
    from yt_upload import upload_video
    return upload_video(storyboard, video_path)
def run(cmd): return subprocess.run(cmd,capture_output=True,text=True,check=True)
HALF_FADE=3   # frames each side of a cut; the 0.24s crossfade is centred on the narration boundary
NOTIFIED=Path(tempfile.gettempdir())/'jarvis_notified'
class ChecksFailed(RuntimeError): pass

def report(checks):
    print('PASS/FAIL REPORT')
    for k,v in checks.items(): print(f"{'PASS' if v else 'FAIL'} {k}")
    bad=[k for k,v in checks.items() if not v]
    if bad: raise ChecksFailed('checks failed: '+', '.join(bad))

def hud_renders(s, ass, ass_filter, work, total):
    """Burn the captions onto flat grey at a badge timestamp, so a bright or dark picture cannot skew the result."""
    start=0.0
    for scene in s['scenes']:
        if scene.get('hud'):
            h=scene['hud'][0]; stamp=start+(float(h.get('from',0))+float(h.get('to',scene['dur'])))/2; break
        start+=float(scene['dur'])
    else: return True
    from PIL import Image
    frame=work/'hud.png'
    run(['ffmpeg','-y','-f','lavfi','-i',f'color=c=0x808080:s=1080x1920:r={FPS}:d={total:.3f}','-vf',ass_filter,'-ss',f'{stamp:.3f}','-frames:v','1',str(frame)])
    px=list(Image.open(frame).convert('RGB').crop((0,0,1080,600)).getdata())
    return sum(1 for p in px if min(p)>220)>100 and sum(1 for p in px if max(p)<90)>1000

def render(s, a, work, out):
    checks={}
    filters=run(['ffmpeg','-hide_banner','-filters']).stdout; checks['ffmpeg_libass']=any(line.split()[1:2]==['ass'] for line in filters.splitlines())
    fonts=subprocess.run(['fc-list',':lang=hi'],capture_output=True,text=True).stdout; checks['devanagari_font']='Noto Sans Devanagari' in fonts
    if not all(checks.values()): report(checks)
    kind,parts=make_scene_voices([x['narration'] for x in s['scenes']],str(work),a.offline_voice); log(f'voice={kind}')
    frames,tempo=fit_scenes([p[1] for p in parts])
    planned=[float(x['dur']) for x in s['scenes']]
    for scene,n,old in zip(s['scenes'],frames,planned):
        scene['dur']=n/FPS; scale=scene['dur']/old
        scene['hud']=[dict(h,**{'from':float(h.get('from',0))*scale,'to':float(h.get('to',old))*scale}) for h in (scene.get('hud') or [])]
    total=sum(frames)/FPS; log(f'timing: {total:.2f}s, tempo {tempo}x')
    checks['reveal_after_70pct']=not reveal_errors(s,[x['dur'] for x in s['scenes']])
    voice=scene_voice_track(parts,frames,tempo,str(work))
    words=[scene_word_times(x['narration'],p[1],p[2],tempo) for x,p in zip(s['scenes'],parts)]
    cuts=[sum(frames[:i]) for i in range(len(frames)+1)]; clips=[]
    for i,scene in enumerate(s['scenes']):
        img=work/f'scene_{i+1:02}.jpg'; scene_image(scene.get('image_prompt',''),str(img),i+1,a.offline_images)
        first=cuts[i]-(HALF_FADE if i else 0); last=cuts[i+1]+(HALF_FADE if i+1<len(frames) else 0); length=last-first
        zoom="min(1+0.0007*on,1.08)" if i%2==0 else "max(1.08-0.0007*on,1)"
        clip=work/f'clip_{i+1:02}.mp4'
        run(['ffmpeg','-y','-loop','1','-framerate',str(FPS),'-i',str(img),'-vf',f"scale=1200:2134:force_original_aspect_ratio=increase,crop=1200:2134,zoompan=z='{zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=1080x1920:fps={FPS},setsar=1,format=yuv420p",'-frames:v',str(length),'-an','-c:v','libx264','-preset','ultrafast',str(clip)]); clips.append(clip)
    inputs=[]
    for c in clips: inputs += ['-i',str(c)]
    graph=[]; last='[0:v]'
    for i in range(1,len(clips)):
        dest=f'[x{i}]'; graph.append(f'{last}[{i}:v]xfade=transition=fade:duration={2*HALF_FADE/FPS}:offset={(cuts[i]-HALF_FADE)/FPS:.3f}{dest}'); last=dest
    ass=work/'captions.ass'; make_ass(s,str(ass),words); ass_filter=f"ass={ass.as_posix()}:fontsdir=/usr/share/fonts/truetype/noto"
    final=out/'final_short.mp4'; graph.append(f'{last}{ass_filter}[vout]')
    bgm=ROOT/'assets/audio/bgm_suspense.mp3'; cmd=['ffmpeg','-y']+inputs+['-i',voice]
    if bgm.exists():
        cmd += ['-stream_loop','-1','-i',str(bgm)]; graph.append(f'[{len(clips)+1}:a]volume=0.1[bgm];[{len(clips)}:a][bgm]amix=inputs=2:duration=first:normalize=0[aout]')
    else:
        graph.append(f'[{len(clips)}:a]anull[aout]')
    cmd += ['-filter_complex',';'.join(graph),'-map','[vout]','-map','[aout]','-t',f'{total:.3f}','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-ar','48000',str(final)]
    run(cmd)
    probe=json.loads(run(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(final)]).stdout); v=next(x for x in probe['streams'] if x['codec_type']=='video'); dur=float(probe['format']['duration'])
    checks['ass_valid']='[Events]' in ass.read_text(encoding='utf-8'); checks['ffmpeg_assembly']=final.exists() and final.stat().st_size>0
    checks['duration_45_60']=45<=dur<=60; checks['resolution_1080x1920']=v['width']==1080 and v['height']==1920
    checks['hud_badge_rendered']=hud_renders(s,ass,ass_filter,work,total)
    report(checks)   # raises on any FAIL, so nothing broken can reach the upload step
    return final

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--dry-run',action='store_true'); ap.add_argument('--offline-images',action='store_true'); ap.add_argument('--offline-voice',action='store_true'); ap.add_argument('--storyboard'); a=ap.parse_args()
    if paused(): log('YT_PAUSED=true; exiting before work'); return 0
    NOTIFIED.unlink(missing_ok=True)
    work=ROOT/'work'; out=ROOT/'out'; job=os.getenv('JOB_ID','?')
    try:
        s=load_storyboard(a.storyboard); job=s.get('job_id',job); validate_storyboard(s)
        shutil.rmtree(work,ignore_errors=True); shutil.rmtree(out,ignore_errors=True); work.mkdir(); out.mkdir()
        final=render(s,a,work,out)
        if not a.dry_run:
            if a.offline_voice or a.offline_images: log('upload refused: offline test media')
            elif os.getenv('YT_CLIENT_ID'): upload_hook(s,final)
            else: log('upload skipped: OAuth env not configured')
        return 0
    except Exception as exc:
        detail=getattr(exc,'stderr',None)
        reason=str(exc)+(('\n'+str(detail)[-800:]) if detail else '')
        log(f'render failed: {reason}')
        if not a.dry_run and telegram_notify(f'JarvisYT render FAILED\nJob: {job}\n{reason[:1500]}'): NOTIFIED.touch()
        return 2 if isinstance(exc,ChecksFailed) else 1
    finally:
        shutil.rmtree(work,ignore_errors=True)
if __name__=='__main__': sys.exit(main())
