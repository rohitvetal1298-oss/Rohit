"""Optional GitHub-hosted topic/script/critic worker; disabled unless YT_AUTOPILOT=true."""
import os, json, hashlib, requests, datetime, re, unicodedata
from pathlib import Path
from yt_common import log, paused
ROOT=Path(__file__).resolve().parents[1]
def main():
    if paused() or os.getenv('YT_AUTOPILOT')!='true': log('autopilot disabled or paused'); return
    keys=[x.strip() for x in os.getenv('GEMINI_API_KEYS','').split(',') if x.strip()]
    if len(keys)<2: raise RuntimeError('autopilot requires at least two distinct GEMINI_API_KEYS so critic uses a different key')
    prompts=json.loads((ROOT/'src/lib/ytStudio/prompts.json').read_text(encoding='utf-8'))
    from yt_common import validate_storyboard
    repo=os.getenv('GITHUB_REPOSITORY'); gh=os.getenv('GITHUB_TOKEN')
    def dispatch_ready(s):
        payload=json.dumps(s,ensure_ascii=False,separators=(',',':'))
        if len(payload.encode())>30*1024: raise ValueError('storyboard exceeds 30KB')
        if not repo or not gh: raise RuntimeError('GITHUB_TOKEN/GITHUB_REPOSITORY missing')
        rr=requests.post(f'https://api.github.com/repos/{repo}/actions/workflows/render_short.yml/dispatches',headers={'Authorization':f'Bearer {gh}','Accept':'application/vnd.github+json'},json={'ref':'main','inputs':{'job_id':s['job_id'],'storyboard':payload}},timeout=20)
        rr.raise_for_status()
    qdir=ROOT/'queue'; qdir.mkdir(exist_ok=True)
    for qfile in sorted(qdir.glob('*.json')):
        try:
            queued=json.loads(qfile.read_text(encoding='utf-8')); validate_storyboard(queued)
            dispatch_ready(queued); qfile.unlink(); log(f"dispatched queued storyboard {queued['job_id']}"); return
        except Exception as exc:
            log(f"queued storyboard skipped ({qfile.name}): {exc}")
    trends=requests.get('https://trends.google.com/trending/rss?geo=IN',timeout=8).text
    import xml.etree.ElementTree as ET
    titles=[x.text for x in ET.fromstring(trends).iter('title') if x.text][:20]
    used={x for x in (json.loads(Path('used_topics.json').read_text()).get('fingerprints',[]) if Path('used_topics.json').exists() else [])}
    norm=lambda v: re.sub(r"[\s.,;:!? '\"\u201c\u201d\u2018\u2019()\[\]{}\-_/\\|]+",'',unicodedata.normalize('NFKC',str(v)).lower())
    topic=next((x for x in titles if x),None)
    if not topic: log('no unused topic'); return
    if not any(x in topic.lower() for x in ['why','strange','mystery','impossible','opened','surrender','retreat','paradox','अजीब','रहस्य','क्यों','असंभव']): log('topic rejected: no paradox signal'); return
    wiki=requests.get('https://en.wikipedia.org/api/rest_v1/page/summary/'+requests.utils.quote(topic.replace(' ','_')),timeout=8).json(); extract=str(wiki.get('extract',''))[:1500]
    if len(extract)<120: log('topic rejected: no grounding'); return
    canonical=str(wiki.get('title') or topic); core_action=str(wiki.get('description') or '')
    fingerprint=hashlib.sha256((norm(canonical)+'|'+norm(core_action)).encode()).hexdigest()
    if fingerprint in used: log('topic rejected: duplicate'); return
    job='yt-'+datetime.datetime.utcnow().strftime('%Y%m%d%H%M%S')
    prompt=f"{prompts['writer']}\nGrounding: {extract}\nTopic: {topic}\nReturn JSON only."
    result=None
    for key in keys:
        r=requests.post('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',params={'key':key},json={'contents':[{'parts':[{'text':prompt}]}],'generationConfig':{'responseMimeType':'application/json','maxOutputTokens':7000}},timeout=60)
        if r.ok:
            result=r.json()['candidates'][0]['content']['parts'][0]['text']; break
    if not result: raise RuntimeError('all Gemini keys failed')
    s=json.loads(result); s['job_id']=job; s['fingerprint']=fingerprint; s['criticPassed']=False
    lock='low-poly 3D historical/sci-fi world with expressive 2D paper-cutout cartoon characters, bold dark outlines, dramatic lighting, vertical 9:16, no text'
    for scene in s.get('scenes',[]):
        if lock not in scene.get('image_prompt',''): scene['image_prompt']=scene.get('image_prompt','')+', '+lock
    validate_storyboard({**s,'criticPassed':True})
    # Autopilot remains fail-closed until a second independent critic approves.
    critic_prompt=prompts['critic']+'\nGrounding: '+extract+'\nStoryboard: '+json.dumps(s,ensure_ascii=False)
    verdict=None
    writer_key=keys[0]
    for key in keys:
        if key==writer_key: continue
        r=requests.post('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',params={'key':key},json={'contents':[{'parts':[{'text':critic_prompt}]}],'generationConfig':{'responseMimeType':'application/json','maxOutputTokens':2000}},timeout=60)
        if r.ok: verdict=json.loads(r.json()['candidates'][0]['content']['parts'][0]['text']); break
    if not verdict or verdict.get('pass') is not True or not isinstance(verdict.get('first_reveal_scene'),int): log('autopilot critic rejected topic'); return
    s['reveal_scene']=verdict['first_reveal_scene']; validate_storyboard({**s,'criticPassed':True})
    s['criticPassed']=True; payload=json.dumps(s,ensure_ascii=False,separators=(',',':'))
    if len(payload.encode())>30*1024: raise ValueError('storyboard exceeds 30KB')
    dispatch_ready(s)
    used.add(fingerprint); (ROOT/'used_topics.json').write_text(json.dumps({'fingerprints':sorted(used)},ensure_ascii=False),encoding='utf-8')
    log(f'autopilot dispatched {job}')
if __name__=='__main__': main()
