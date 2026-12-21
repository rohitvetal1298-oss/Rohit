"""Generate a single ASS file for Devanagari captions and top HUD pills."""
from yt_timing import proportional_word_times

def ass_time(seconds):
    cs=max(0,round(float(seconds)*100)); h=cs//360000; m=(cs//6000)%60; s=(cs//100)%60; c=cs%100
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"
def esc(s): return str(s).replace('\\','\\\\').replace('{','\\{').replace('}','\\}').replace('\n',r'\N')
def make_ass(storyboard, path, word_times=None):
    header='''[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Cap,Noto Sans Devanagari,112,&H0000D7FF,&H00FFFFFF,&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,7,3,2,70,70,140,1\nStyle: Hud,Noto Sans Devanagari,48,&H00FFFFFF,&H0000D7FF,&H00101010,&H70000000,-1,0,0,0,100,100,0,0,3,12,2,8,70,70,80,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n'''
    lines=[]; t=0
    for index,scene in enumerate(storyboard['scenes']):
        d=float(scene['dur']); start=t; end=t+d; narration=str(scene.get('narration',''))
        timed=word_times[index] if word_times is not None else proportional_word_times(narration,0,d)
        # One word on screen at a time, popping in; it stays until the next word starts.
        for n,(word,ws,_) in enumerate(timed):
            a=start+(0 if n==0 else ws); b=start+timed[n+1][1] if n+1<len(timed) else end
            b=min(b,end); shown=word.strip('।,.!?;:"\'“”‘’()…-—') or word
            if b<=a: continue
            size='' if len(shown)<=12 else '\\fs%d' % max(56,int(112*12/len(shown)))
            pop='{'+size+'\\fscx70\\fscy70\\t(0,90,\\fscx112\\fscy112)\\t(90,150,\\fscx100\\fscy100)}'
            lines.append(f"Dialogue: 0,{ass_time(a)},{ass_time(b)},Cap,,0,0,0,,{pop}{esc(shown)}")
        for hud in scene.get('hud',[]) or []:
            hs=start+float(hud.get('from',0)); he=min(end,start+float(hud.get('to',d)))
            if he>hs: lines.append(f"Dialogue: 1,{ass_time(hs)},{ass_time(he)},Hud,,0,0,0,,{esc(hud.get('text',''))}")
        t=end
    with open(path,'w',encoding='utf-8') as f: f.write(header+'\n'.join(lines)+'\n')
    return path
