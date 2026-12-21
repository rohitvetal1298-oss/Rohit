# Offline listening (sherpa-onnx streaming ASR)

Settings > "Offline sunna (bina gap)". Off by default.

* One continuous microphone stream, no restart gap between sentences.
* Words appear while they are spoken; the model decides where a sentence ends
  (0.8 s of quiet after speech).
* No network. Model: small English streaming Zipformer (about 40 MB), loaded
  once, 2 CPU threads.
* If the model is missing or fails to load, the app listens with the phone
  recogniser instead (toast once) - nothing breaks.
* Barge-in (interrupting the assistant while it talks) still uses the phone
  recogniser on purpose.

## Hindi and Roman Hindi

The default model is English-only. Hindi in Devanagari is not recognised.
Roman Hindi ("kya haal hai") is heard as the closest English-sounding words;
language rule 7 (src/lib/languageRule.ts) tells the chat model to read such
text phonetically. Expect it to be good for English and for Hindi words that
sound like English ones, and rough for long Hindi sentences. For accurate
Hindi use Gemini Live or the Voice Server (Whisper).

Replies are still written in Devanagari and spoken with the Hindi voice.

## Build

`scripts/fetch-tts.sh` now also downloads, from the pinned sherpa-onnx tag, the
Kotlin API files (OnlineRecognizer.kt, OnlineStream.kt, FeatureConfig.kt) and the
model into `android/app/src/main/assets/asr`. The Gradle task
`checkSherpaAsrFiles` stops the build with a clear message if they are missing.

Another model (for example a streaming CTC one):

    ASR_DIR=<archive name without .tar.bz2> ASR_KIND=transducer|zipformer2ctc|nemoctc ./scripts/fetch-tts.sh
