"""Atomic local state helpers; workflow commits these files to yt-state."""
import json, os, tempfile
STATE=__import__('pathlib').Path(__file__).resolve().parents[1]/'state'
def read_state(name, default=None):
    p=STATE/name
    if not p.exists(): return default if default is not None else {}
    return json.loads(p.read_text(encoding='utf-8'))
def write_state(name, value):
    STATE.mkdir(parents=True,exist_ok=True); p=STATE/name
    fd,tmp=tempfile.mkstemp(dir=str(STATE),prefix='.tmp-')
    try:
        with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(value,f,ensure_ascii=False,indent=2); f.flush(); os.fsync(f.fileno())
        os.replace(tmp,p)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
    return p
