"""Idempotent analytics checkpoints and learning feedback for yt-state."""
import os, datetime as dt, statistics
from zoneinfo import ZoneInfo
from yt_common import log, paused, telegram_notify
from yt_state import read_state, write_state
IST=ZoneInfo('Asia/Kolkata')
def run():
    if paused(): log('paused; analytics skipped'); return
    from yt_upload import youtube_service
    yt,_=youtube_service(); from googleapiclient.discovery import build
    from google.oauth2.credentials import Credentials
    from google.auth.transport.requests import Request
    creds=Credentials(None,refresh_token=os.environ['YT_REFRESH_TOKEN'],token_uri='https://oauth2.googleapis.com/token',client_id=os.environ['YT_CLIENT_ID'],client_secret=os.environ['YT_CLIENT_SECRET'],scopes=['https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/yt-analytics.readonly']); creds.refresh(Request()); analytics=build('youtubeAnalytics','v2',credentials=creds)
    ch=yt.channels().list(part='contentDetails',mine=True).execute()['items'][0]; pl=ch['contentDetails']['relatedPlaylists']['uploads']; token=None; ids=[]; published_dates={}
    while True:
        p=yt.playlistItems().list(part='contentDetails',playlistId=pl,maxResults=50,pageToken=token).execute(); ids += [x['contentDetails']['videoId'] for x in p.get('items',[])]; published_dates.update({x['contentDetails']['videoId']:x['contentDetails'].get('videoPublishedAt') for x in p.get('items',[])}); token=p.get('nextPageToken')
        if not token:break
    state=read_state('analytics.json',{}); logs=read_state('uploads_log.json',[]); now=dt.datetime.now(dt.timezone.utc);
    for vid in ids:
        meta=next((x for x in logs if x.get('videoId')==vid),{}); published=published_dates.get(vid) or meta.get('uploadedAt') or meta.get('publishedAt')
        if not published: continue
        age=(now-dt.datetime.fromisoformat(published.replace('Z','+00:00'))).total_seconds()/3600; row=state.setdefault(vid,{})
        for checkpoint,hours in [('h24',24),('h48',48)]:
            if age<hours or checkpoint in row:continue
            end=now.date().isoformat(); start=dt.datetime.fromisoformat(published.replace('Z','+00:00')).date().isoformat()
            stats=yt.videos().list(part='statistics',id=vid).execute().get('items',[{}])[0].get('statistics',{})
            report=analytics.reports().query(ids='channel==MINE',startDate=start,endDate=end,metrics='averageViewDuration,averageViewPercentage',filters=f'video=={vid}').execute(); vals=(report.get('rows') or [[0,0]])[0]
            row[checkpoint]={'at':now.isoformat(),'views':int(stats.get('viewCount',0)),'likes':int(stats.get('likeCount',0)),'comments':int(stats.get('commentCount',0)),'averageViewDuration':float(vals[0]),'retention':float(vals[1])}
    write_state('analytics.json',state)
    ret=[]
    for vid,row in state.items():
        v=row.get('h48') or row.get('h24')
        if v: ret.append((vid,v.get('retention',0),v.get('views',0)))
    med_ret=statistics.median([x[1] for x in ret]) if ret else 0; med_views=statistics.median([x[2] for x in ret]) if ret else 0
    feedback=read_state('learning_feedback.json',{'avoidHookStyles':[],'sharpenBeat1':False,'followUpQueue':[]})
    for vid,retention,views in ret:
        hook=next((x.get('hookStyle') for x in logs if x.get('videoId')==vid),'')
        if retention<55 and hook and hook not in feedback['avoidHookStyles']: feedback['avoidHookStyles'].append(hook); feedback['sharpenBeat1']=True
        if retention>med_ret and views>med_views: feedback['followUpQueue'] += [f"Related paradox story to {vid} #1",f"Related paradox story to {vid} #2"]
    feedback['avoidHookStyles']=list(dict.fromkeys(feedback['avoidHookStyles']))[-30:]; feedback['followUpQueue']=list(dict.fromkeys(feedback['followUpQueue']))[-20:]; write_state('learning_feedback.json',feedback); log(f"analytics synced for {len(ids)} uploaded videos")
    today=dt.datetime.now(IST).date(); today_uploads=[x for x in logs if x.get('publishAt') and dt.datetime.fromisoformat(x['publishAt'].replace('Z','+00:00')).astimezone(IST).date()==today]
    best=max(ret,key=lambda x:x[1],default=None); worst=min(ret,key=lambda x:x[1],default=None)
    if dt.datetime.now(IST).hour in (21,22): telegram_notify(f"JarvisYT daily summary\nUploads scheduled today: {len(today_uploads)}/2\nVideos tracked: {len(ids)}\nBest retention: {best[1]:.1f}% ({best[0]})\nWorst retention: {worst[1]:.1f}% ({worst[0]})\nDaily cap: {'REACHED' if len(today_uploads)>=2 else 'available'}")
if __name__=='__main__': run()
