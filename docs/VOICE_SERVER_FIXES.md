# Voice Server: fallback, noise and hold fixes

## What changed in the app

| Problem | Cause | Fix |
|---|---|---|
| Server band hone par Android recognizer par fallback theek nahi | Har turn pehle dead server par record + upload hota tha (timeout 8+20 s), aur 25 s ka "dead mic" watchdog beech mein mic restart kar deta tha | `VoiceServerModule.kt`: shared "server down" memory (30 s). Down ho to seedha phone recognizer. `/health` parallel check, timeouts 3 s / 12 s. JS: `isDown()` pehle poochta hai, toast sirf ek baar, watchdog server busy ho to nahi chalta |
| Chup rehne par bhi "मैं देवनागरी में ही बोलूँगा" jaisa wahi vaakya | Whisper ka initial prompt noise par waapas aa jata hai. Purana filter sirf exact "बोलूं" pakadta tha ("बोलूँ" nahi) aur poora text phek deta tha | `cleanServerTranscript()` (`voiceServer.ts`): spelling variants, prompt hata deta hai, asli shabd (jaise "रुको") bacha leta hai. `record()` mein VAD thoda sakht + sirf bolne wala hissa upload |
| Hold (ruko / bolo Jarvis) server STT par nahi chalta tha | "रुको" ke saath prompt chipak kar aata tha, poora text junk ban jata tha. Whisper ki spellings (रुकिये, ठहरिए) bhi nahi thi | Upar wala cleaner + `parseHoldCommand` mein nayi spellings |
| Action limit | `AutomationState.MAX_STEPS = 40` | 100 |

## Server side (Colab) - recommended

Server ka code zip mein nahi tha, isliye ye sirf sujhav hai. Asli jad Whisper ka `prompt` hai.

```python
r = client.audio.transcriptions.create(
    file=("speech.wav", audio_bytes),
    model="whisper-large-v3",
    language="hi",            # Devanagari apne aap
    temperature=0.0,
    response_format="verbose_json",
    # prompt=...  <- "मैं देवनागरी में ही बोलूँगा" jaisa vaakya HATA do
)
segs = [
    s for s in r.segments
    if s["no_speech_prob"] < 0.6 and s["avg_logprob"] > -1.0 and s["compression_ratio"] < 2.4
]
text = " ".join(s["text"].strip() for s in segs)
return {"text": text}
```
Agar prompt chahiye hi, to usse lamba, asli UPSC shabdon wala rakho (jaise "आज करंट अफेयर्स, संविधान, अर्थव्यवस्था पर बात करेंगे"), "देवनागरी" jaisa meta-vaakya nahi.

## Call jaisa mic (video / YouTube ke saath)

- Server STT ab `VOICE_COMMUNICATION` source + echo cancellation + noise suppression + gain control se record karta hai (Gemini Live pehle se aisa karta tha). Isse usi phone par chal rahi video/gaane ki awaaz mic se hat jati hai. Asar phone par nirbhar hai.
- Record ki seema 30 s se 20 s. Lagataar awaaz (video) hone par bhi upload ruk nahi jata.
- Jarvis ki awaaz par audio-focus na mile (video chal rahi ho) to ab "Audio output is busy" error nahi, jawab phir bhi bolta hai.
