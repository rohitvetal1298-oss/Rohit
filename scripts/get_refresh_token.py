#!/usr/bin/env python3
"""Local installed-app OAuth flow; prints one refresh token for all required scopes."""
from google_auth_oauthlib.flow import InstalledAppFlow
SCOPES=['https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/yt-analytics.readonly']
if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('--client-secrets',default='client_secret.json');a=p.parse_args()
    flow=InstalledAppFlow.from_client_secrets_file(a.client_secrets,SCOPES)
    creds=flow.run_local_server(port=0,access_type='offline',prompt='consent')
    print('REFRESH_TOKEN='+str(creds.refresh_token))
    print('Store this only as GitHub secret YT_REFRESH_TOKEN. Do not commit it.')
