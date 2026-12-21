import datetime as dt
from zoneinfo import ZoneInfo
from yt_upload import next_free_slot, count_ist_day
IST=ZoneInfo('Asia/Kolkata')
def test_two_slots_and_skip_occupied_slot():
    now=dt.datetime(2026,12,20,16,0,tzinfo=IST)
    existing=[{'publishAt':'2026-12-20T12:30:00Z'}]
    assert next_free_slot(existing,now).strftime('%H:%M')=='20:30'
    existing.append({'publishAt':'2026-12-20T15:00:00Z'})
    assert next_free_slot(existing,now).date()==dt.date(2026,12,21)
def test_count_uses_ist_date():
    day=dt.date(2026,12,20)
    assert count_ist_day([{'publishAt':'2026-12-20T12:30:00Z'}],day)==1
