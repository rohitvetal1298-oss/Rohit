import json, sys, copy
from pathlib import Path
import pytest
import render_short
from yt_common import validate_storyboard
from yt_timing import fit_scenes, FPS
ROOT=Path(__file__).resolve().parents[1]
SAMPLE=json.loads((ROOT/'tests/fixtures/sample_storyboard.json').read_text(encoding='utf-8'))

def test_fit_follows_speech_and_limits():
    speech=[2.0]*6+[4.9]+[3.5]*7
    frames,tempo=fit_scenes(speech)
    assert all(75<=f<=125 for f in frames) and 45<=sum(frames)/FPS<=60
    assert all(f/FPS>=s/tempo for f,s in zip(frames,speech))

def test_fit_rejects_speech_that_cannot_fit():
    with pytest.raises(ValueError): fit_scenes([5.5]*14)

def test_sample_is_valid_and_early_reveal_is_not():
    validate_storyboard(SAMPLE)
    bad=copy.deepcopy(SAMPLE); bad['reveal_scene']=3
    with pytest.raises(ValueError, match='70%'): validate_storyboard(bad)

@pytest.mark.parametrize('checks_ok,uploads',[(False,0),(True,1)])
def test_upload_only_after_checks_pass(monkeypatch,tmp_path,checks_ok,uploads):
    sent=[]; alerts=[]
    def fake_render(*_):
        render_short.report({'devanagari_font':checks_ok}); return tmp_path/'v.mp4'
    monkeypatch.setattr(render_short,'ROOT',tmp_path); monkeypatch.setattr(render_short,'render',fake_render)
    monkeypatch.setattr(render_short,'upload_hook',lambda *a: sent.append(a))
    monkeypatch.setattr(render_short,'telegram_notify',lambda text: alerts.append(text))
    monkeypatch.setenv('YT_CLIENT_ID','x'); monkeypatch.delenv('STORYBOARD_JSON',raising=False); monkeypatch.delenv('YT_PAUSED',raising=False)
    monkeypatch.setattr(sys,'argv',['render_short.py','--storyboard',str(ROOT/'tests/fixtures/sample_storyboard.json')])
    assert render_short.main()==(0 if checks_ok else 2)
    assert len(sent)==uploads and len(alerts)==1-uploads
