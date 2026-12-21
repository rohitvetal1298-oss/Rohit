"""Voice generation and resilient word timing; timestamps are optional."""
import asyncio, math, os, re, subprocess
from yt_common import log, retry
def proportional_word_times(text, start, end):
    words=text.split()
    if not words: return []
    weights=[max(1,len(w)) for w in words]; total=sum(weights); cur=float(start); out=[]
    for word,w in zip(words,weights):
        nxt=cur+(float(end)-float(start))*w/total; out.append((word,cur,nxt)); cur=nxt
    return out
def sentence_fallback(text, start, end):
    chunks=[x.strip() for x in re.split(r'(?<=[.!?।])\s+',text) if x.strip()]
    if not chunks: return proportional_word_times(text,start,end)
    weights=[len(x) for x in chunks]; total=sum(weights); cur=float(start); out=[]
    for chunk,w in zip(chunks,weights):
        nxt=cur+(end-start)*w/total; out.extend(proportional_word_times(chunk,cur,nxt)); cur=nxt
    return out
FPS=25
GAP=0.15          # breathing room after each scene's narration
MIN_SCENE, MAX_SCENE = 3.0, 5.0
MIN_TOTAL, MAX_TOTAL = 45.2, 59.8
MAX_TEMPO=1.25    # beyond this Hindi narration stops being comfortable
VOICES=('hi-IN-MadhurNeural','hi-IN-SwaraNeural')

async def _edge_stream(text, output, voice):
    import edge_tts
    try: communicate=edge_tts.Communicate(text,voice,rate='+5%',boundary='WordBoundary')
    except TypeError: communicate=edge_tts.Communicate(text,voice,rate='+5%')  # edge-tts 6.x has no boundary argument
    events=[]
    with open(output,'wb') as f:
        async for chunk in communicate.stream():
            if chunk.get('type')=='audio': f.write(chunk['data'])
            elif chunk.get('type') in ('WordBoundary','SentenceBoundary'):
                start=float(chunk.get('offset',0))/10_000_000; end=start+float(chunk.get('duration',0))/10_000_000
                events.append({'type':chunk['type'],'start':start,'end':end})
    return events

def _ffmpeg(*args):
    subprocess.run(['ffmpeg','-y',*args],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def _trim_silence(src, dst):
    cut='silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03'
    _ffmpeg('-i',src,'-af',f'{cut},areverse,{cut},areverse',dst)

def _speech_part(raw, events, out):
    """Cut leading/trailing silence. Returns (speech_seconds, word spans relative to the cut, or None)."""
    if not events:
        _trim_silence(raw,out); return audio_duration(out), None
    start=max(0.0,min(e['start'] for e in events)-0.03); end=max(e['end'] for e in events)+0.12
    _ffmpeg('-i',raw,'-af',f'atrim={start:.3f}:{end:.3f},asetpts=PTS-STARTPTS',out)
    words=[(max(0.0,e['start']-start),e['end']-start) for e in events if e['type']=='WordBoundary']
    return audio_duration(out), (words or None)

def make_scene_voices(narrations, workdir, offline=False):
    """One audio file per scene, so every picture, badge and caption follows the real narration."""
    if offline:
        parts=[]
        for i,text in enumerate(narrations):
            seconds=max(1.0,len(text.split())/2.4); path=f'{workdir}/speech_{i:02}.wav'
            _ffmpeg('-f','lavfi','-i','anullsrc=r=24000:cl=mono','-t',f'{seconds:.3f}',path)
            parts.append((path,audio_duration(path),None))
        return 'offline-silence', parts
    last=None
    for voice in VOICES:   # one voice for the whole video: on failure restart every scene with the fallback
        try:
            parts=[]
            for i,text in enumerate(narrations):
                raw=f'{workdir}/raw_{i:02}.mp3'; path=f'{workdir}/speech_{i:02}.wav'
                events=retry(lambda: asyncio.run(_edge_stream(text,raw,voice)))
                length,words=_speech_part(raw,events,path)
                parts.append((path,length,words))
            return voice, parts
        except Exception as e:
            last=e; log(f'voice {voice} failed: {e}')
    raise RuntimeError(f'all TTS voices failed: {last}')

def fit_scenes(speech):
    """Scene lengths (whole frames) from measured narration. Returns (frames_per_scene, tempo)."""
    lo=int(round(MIN_SCENE*FPS)); hi=int(round(MAX_SCENE*FPS))
    tempo=1.0
    while tempo<=MAX_TEMPO+1e-9:
        need=[math.ceil((x/tempo+GAP)*FPS) for x in speech]
        frames=[max(lo,n) for n in need]
        if max(need)<=hi and sum(frames)<=int(MAX_TOTAL*FPS): break
        tempo=round(tempo+0.01,2)
    else:
        raise ValueError(f'narration too long to fit 60s / 5s scenes even at {MAX_TEMPO}x (speech {sum(speech):.1f}s, longest scene {max(speech):.1f}s)')
    short=math.ceil(MIN_TOTAL*FPS)-sum(frames)
    while short>0:
        room=[i for i,f in enumerate(frames) if f<hi]
        if not room: raise ValueError('narration too short to reach 45s with scenes of at most 5s')
        for i in room:
            if short<=0: break
            frames[i]+=1; short-=1
    return frames, tempo

def scene_voice_track(parts, frames, tempo, workdir):
    """Pad every scene's speech to exactly its scene length and join them into one track."""
    listing=[]
    for i,((path,_,_),n) in enumerate(zip(parts,frames)):
        out=f'{workdir}/scene_voice_{i:02}.wav'; seconds=n/FPS
        _ffmpeg('-i',path,'-af',f'atempo={tempo},aresample=48000,apad,atrim=0:{seconds:.3f}','-ac','1',out)
        listing.append(f"file 'scene_voice_{i:02}.wav'")
    with open(f'{workdir}/voice.txt','w') as f: f.write('\n'.join(listing)+'\n')
    voice=f'{workdir}/voice.wav'
    _ffmpeg('-f','concat','-safe','0','-i',f'{workdir}/voice.txt','-c','copy',voice)
    return voice

def scene_word_times(narration, speech_seconds, events, tempo):
    """(word, start, end) relative to the scene start; uses WordBoundary spans when they line up with the text."""
    words=narration.split()
    if events and len(events)==len(words):
        return [(w,s/tempo,e/tempo) for w,(s,e) in zip(words,events)]
    return proportional_word_times(narration,0,speech_seconds/tempo)

def audio_duration(path):
    p=subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',path],capture_output=True,text=True,check=True)
    return float(p.stdout.strip())
def word_timing(text, duration, word_events=None, sentence_events=None):
    if word_events: return [(x['text'],x['start'],x['end']) for x in word_events]
    if sentence_events:
        out=[]
        for x in sentence_events: out.extend(sentence_fallback(x['text'],x['start'],x['end']))
        return out
    return sentence_fallback(text,0,duration)
