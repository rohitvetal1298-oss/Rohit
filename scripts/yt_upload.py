"""OAuth-backed private-first YouTube upload and IST daily scheduling cap."""
import datetime as dt, os, time, json
from zoneinfo import ZoneInfo
from yt_common import log, telegram_notify
from yt_state import read_state, write_state
IST=ZoneInfo('Asia/Kolkata')
def next_free_slot(existing, now=None):
    now=now or dt.datetime.now(IST); slots=[(18,0),(20,30)]
    day=now.date()
    for _ in range(14):
        occupied=set()
        for item in existing:
            raw=item.get('publishAt') or item.get('publishedAt')
            if not raw: continue
            try:
                when=dt.datetime.fromisoformat(raw.replace('Z','+00:00')).astimezone(IST)
                if when.date()==day: occupied.add((when.hour,when.minute))
            except ValueError: pass
        for h,m in slots:
            local=dt.datetime.combine(day,dt.time(h,m),tzinfo=IST)
            if local>now+dt.timedelta(minutes=30) and (h,m) not in occupied: return local
        day+=dt.timedelta(days=1)
    raise RuntimeError('No free upload slot in next 14 days')

def count_ist_day(videos, day):
    n=0; seen=set()
    for v in videos:
        vid=v.get('id') or v.get('videoId')
        if vid and vid in seen: continue
        if vid: seen.add(vid)
        raw=v.get('publishAt') or v.get('publishedAt')
        if raw:
            try:
                d=dt.datetime.fromisoformat(raw.replace('Z','+00:00')).astimezone(IST).date()
                if d==day:n+=1
            except ValueError: pass
    return n
def youtube_service():
    from google.oauth2.credentials import Credentials
    from google.auth.transport.requests import Request
    from googleapiclient.discovery import build
    from googleapiclient.http import MediaFileUpload
    creds=Credentials(None,refresh_token=os.environ['YT_REFRESH_TOKEN'],token_uri='https://oauth2.googleapis.com/token',client_id=os.environ['YT_CLIENT_ID'],client_secret=os.environ['YT_CLIENT_SECRET'],scopes=['https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/yt-analytics.readonly'])
    creds.refresh(Request())
    granted=set(creds.granted_scopes or [])
    if not granted:
        import requests
        token_info=requests.get('https://oauth2.googleapis.com/tokeninfo',params={'access_token':creds.token},timeout=12)
        token_info.raise_for_status(); granted=set(token_info.json().get('scope','').split())
    for scope in ['https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/yt-analytics.readonly']:
        if scope not in granted: log('token missing scope: '+scope.rsplit('/',1)[-1]); raise RuntimeError('OAuth token missing required scope')
    return build('youtube','v3',credentials=creds),MediaFileUpload

def upload_video(storyboard, video_path):
    if os.getenv('YT_PAUSED','false').lower()=='true': log('paused; upload skipped'); return None
    yt,MediaFileUpload=youtube_service(); channel=yt.channels().list(part='contentDetails',mine=True).execute()['items'][0]; uploads=channel['contentDetails']['relatedPlaylists']['uploads']
    videos=[]; token=None
    while True:
        page=yt.playlistItems().list(part='contentDetails',playlistId=uploads,maxResults=50,pageToken=token).execute()
        ids=[x['contentDetails']['videoId'] for x in page.get('items',[])];
        if ids:
            detail=yt.videos().list(part='status,snippet',id=','.join(ids)).execute()
            videos += [dict(x.get('status',{}),id=x.get('id'),publishedAt=x.get('snippet',{}).get('publishedAt')) for x in detail.get('items',[])]
        token=page.get('nextPageToken')
        if not token: break
    logdata=read_state('uploads_log.json',[]); now=dt.datetime.now(IST); local_slot=next_free_slot(videos+logdata,now)
    # Ensure API-side count for chosen IST date never exceeds two.
    if count_ist_day(videos+logdata,local_slot.date())>=2: local_slot=next_free_slot(videos+logdata,local_slot+dt.timedelta(days=1))
    publish=local_slot.astimezone(dt.timezone.utc).isoformat().replace('+00:00','Z')
    body={'snippet':{'title':storyboard['title'][:100],'description':storyboard.get('description',''),'tags':(storyboard.get('tags') or [])[:500]},'status':{'privacyStatus':'private','publishAt':publish,'containsSyntheticMedia':True,'selfDeclaredMadeForKids':False}}
    request=yt.videos().insert(part='snippet,status',body=body,media_body=MediaFileUpload(str(video_path),chunksize=-1,resumable=True))
    response=None
    retries=0
    while response is None:
        try: status,response=request.next_chunk(); retries=0
        except Exception as e:
            retries+=1; log(f'upload retryable error ({retries}/5): {e}')
            if retries>=5: raise
            time.sleep(min(2**retries,16))
    row={'jobId':storyboard.get('job_id'),'videoId':response['id'],'title':storyboard['title'],'fingerprint':storyboard.get('fingerprint'),'publishAt':publish,'hookStyle':storyboard.get('hook_style'),'uploadedAt':dt.datetime.now(dt.timezone.utc).isoformat().replace('+00:00','Z')}
    logdata.append(row); write_state('uploads_log.json',logdata)
    used=read_state('used_topics.json',{'fingerprints':[]}); used.setdefault('fingerprints',[]).append(storyboard.get('fingerprint')); used['fingerprints']=list(dict.fromkeys(x for x in used['fingerprints'] if x))[-2000:]; write_state('used_topics.json',used)
    msg=f"JarvisYT uploaded: {storyboard['title']}\nVideo ID: {response['id']}\nScheduled: {local_slot.isoformat()} IST\nPrivacy: private-first; review eligibility and disclosure before changing visibility."
    telegram_notify(msg); log(f"uploaded {response['id']} scheduled {local_slot.isoformat()} IST (private-first)"); return response['id']
