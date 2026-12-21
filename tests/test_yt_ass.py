from scripts.yt_ass import make_ass

def test_ass_has_caption_and_hud(tmp_path):
    s={'scenes':[{'dur':3.5,'narration':'नमस्ते','hud':[{'text':'ARMY: 1,50,000','from':.5,'to':3}]}]}
    p=tmp_path/'x.ass'; make_ass(s,str(p)); t=p.read_text(encoding='utf-8')
    assert 'Style: Cap' in t and 'Style: Hud' in t
    assert 'ARMY: 1,50,000' in t and 'नमस्ते' in t
