"""Shared validation, logging and retry helpers for JarvisYT cloud jobs."""
import json, os, sys, time
STYLE_LOCK = "low-poly 3D historical/sci-fi world with expressive 2D paper-cutout cartoon characters, bold dark outlines, dramatic lighting, vertical 9:16, no text"
def log(message): print(f"[JarvisYT] {message}", flush=True)
def paused(): return os.getenv("YT_PAUSED", "false").lower() == "true"
def load_storyboard(path=None):
    raw = os.environ.get("STORYBOARD_JSON")
    if raw: return json.loads(raw)
    if path: return json.loads(open(path, encoding="utf-8").read())
    raise ValueError("STORYBOARD_JSON or --storyboard required")
MAX_WORDS_PER_SCENE, MIN_WORDS, MAX_WORDS = 11, 85, 130
REVEAL_FRACTION = 0.7
def reveal_errors(s, durations):
    """The reveal (first beat-5 scene, and the critic's reveal_scene if present) must not start before 70%."""
    scenes=s.get("scenes") or []; total=sum(durations)
    first=next((i for i,x in enumerate(scenes) if int(x.get("beat",0) or 0)==5), None)
    if first is None: return ["no beat 5 (reveal) scene"]
    marks=[first]
    if s.get("reveal_scene") is not None: marks.append(int(s["reveal_scene"])-1)
    at=min(marks)
    if not 0 <= at < len(durations) or sum(durations[:at]) < REVEAL_FRACTION*total-1e-9: return ["reveal starts before 70% of the video"]
    return []
def validate_storyboard(s):
    errors=[]; scenes=s.get("scenes") or []
    if s.get("criticPassed") is not True: errors.append("criticPassed must be true")
    if not 12 <= len(scenes) <= 16: errors.append("scene count must be 12-16")
    total=0
    for i, scene in enumerate(scenes, 1):
        d=float(scene.get("dur", 0)); total+=d
        if not 3 <= d <= 5: errors.append(f"scene {i} duration must be 3-5s")
        if STYLE_LOCK not in str(scene.get("image_prompt", "")): errors.append(f"scene {i} style lock missing")
    words=[len(str(x.get("narration","")).split()) for x in scenes]
    for i,n in enumerate(words,1):
        if not 1 <= n <= MAX_WORDS_PER_SCENE: errors.append(f"scene {i} narration must be 1-{MAX_WORDS_PER_SCENE} words (has {n})")
    if not MIN_WORDS <= sum(words) <= MAX_WORDS: errors.append(f"total narration must be {MIN_WORDS}-{MAX_WORDS} words (has {sum(words)})")
    errors += reveal_errors(s, [float(x.get("dur",0)) for x in scenes])
    if not 45 <= total <= 60: errors.append("total duration must be 45-60s")
    if len(json.dumps(s, ensure_ascii=False).encode()) > 30*1024: errors.append("storyboard exceeds 30KB")
    if errors: raise ValueError("; ".join(errors))
    return total
def retry(fn, delays=(2,4,8), tries=4, sleep=time.sleep):
    last=None
    for i in range(tries):
        try: return fn()
        except Exception as exc:
            last=exc
            if i < tries-1: sleep(delays[min(i, len(delays)-1)])
    raise last


def telegram_notify(text):
    token=os.getenv("TG_BOT_TOKEN"); chat=os.getenv("TG_CHAT_ID")
    if not token or not chat: return False
    try:
        import requests
        r=requests.post(f"https://api.telegram.org/bot{token}/sendMessage",json={"chat_id":chat,"text":text[:3900]},timeout=12)
        r.raise_for_status(); return True
    except Exception as exc:
        log(f"Telegram notification failed: {exc}"); return False
