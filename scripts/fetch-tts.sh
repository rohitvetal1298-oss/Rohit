#!/usr/bin/env bash
# Fetches the offline voice stack: sherpa-onnx native libs + the voice models.
#
# Nothing here is committed to git (see .gitignore) — the binaries are ~150 MB.
# Run this once after cloning, before the first Android build.
#
#   ./scripts/fetch-tts.sh
#
# Requirements: curl, tar, bzip2, rsync, python3 and pip.
# Versions are pinned on purpose:
#   * sherpa-onnx v1.12.40 — the Kotlin API in
#     android/app/src/main/java/com/k2fsa/sherpa/onnx/Tts.kt is copied from this
#     exact tag. Mixing tags throws `NoSuchFieldError: ... "lexicon"`.
#   * Kitty v0.2 fp16 — Kitten v0.8 is rejected by this sherpa build with
#     `style_dim[0] should be 1, given: 400`.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="$ROOT/.tts-build"
JNI="$ROOT/android/app/src/main/jniLibs"
ASSETS="$ROOT/android/app/src/main/assets/tts"

SHERPA_VERSION="v1.12.40"
SHERPA_TAR="sherpa-onnx-${SHERPA_VERSION}-android.tar.bz2"
SHERPA_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/${SHERPA_TAR}"

# English voice (Piper en_US, male "ryan", medium quality, 22.05 kHz) - the same
# Piper family, gender and quality tier as the Hindi "pratham" voice, so the
# two sound like one speaker when the app switches language. Override with
#   EN_PIPER_DIR=vits-piper-en_US-joe-medium ./scripts/fetch-tts.sh
PIPER_DIR="${EN_PIPER_DIR:-vits-piper-en_US-ryan-medium}"
PIPER_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${PIPER_DIR}.tar.bz2"

KITTEN_DIR="kitten-nano-en-v0_2-fp16"
KITTEN_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${KITTEN_DIR}.tar.bz2"

# Hindi voice (Piper hi_IN, male "pratham"). Override with HI_PIPER_DIR, e.g.
#   HI_PIPER_DIR=vits-piper-hi_IN-priyamvada-medium ./scripts/fetch-tts.sh
# Other choices: vits-piper-hi_IN-rohan-medium (male), ...-priyamvada-medium (female).
HI_PIPER_DIR="${HI_PIPER_DIR:-vits-piper-hi_IN-pratham-medium}"
HI_PIPER_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${HI_PIPER_DIR}.tar.bz2"

# Marathi voice (official Piper mr_IN Google medium; 9 speaker IDs).
# Sherpa-ONNX does not publish a pre-converted Marathi archive, so fetch the
# official Piper ONNX + JSON and convert them with Sherpa's documented format.
MR_MODEL="mr_IN-google-medium"
MR_SOURCE="https://huggingface.co/rhasspy/piper-voices/resolve/main/mr/mr_IN/google/medium"
# Hugging Face can temporarily rate-limit GitHub-hosted CI runners (HTTP 429).
# Use the compatible HF mirror only after the canonical source has been retried.
MR_MIRROR="https://hf-mirror.com/rhasspy/piper-voices/resolve/main/mr/mr_IN/google/medium"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1" >&2; exit 1; }; }
need curl
need tar
need bzip2
need rsync

mkdir -p "$BUILD" "$JNI" "$ASSETS"

fetch() { # primary-url output-path [fallback-url]
  local url="$1" out="$2" fallback="${3:-}"
  if [ -s "$out" ]; then
    echo "have  $(basename "$out")"
    return 0
  fi

  rm -f "$out" "$out.part"
  echo "get   $(basename "$out")"
  # Retry transient 429/5xx/network failures. curl honors Retry-After when
  # supplied by the server; the max-time prevents an endless CI job.
  if curl --location --fail --show-error --retry 8 --retry-all-errors \
      --retry-delay 5 --retry-max-time 600 --connect-timeout 30 \
      --progress-bar --output "$out.part" "$url"; then
    mv "$out.part" "$out"
    return 0
  fi

  rm -f "$out.part"
  if [ -n "$fallback" ]; then
    echo "warn  primary download failed; trying configured mirror for $(basename "$out")" >&2
    if curl --location --fail --show-error --retry 5 --retry-all-errors \
        --retry-delay 5 --retry-max-time 420 --connect-timeout 30 \
        --progress-bar --output "$out.part" "$fallback"; then
      mv "$out.part" "$out"
      return 0
    fi
    rm -f "$out.part"
  fi

  echo "::error::Unable to download $(basename "$out") from primary source or fallback." >&2
  return 1
}

# --- native libraries -------------------------------------------------------
if [ -f "$JNI/arm64-v8a/libsherpa-onnx-jni.so" ] && [ -f "$JNI/x86_64/libsherpa-onnx-jni.so" ]; then
  echo "have  jniLibs (arm64-v8a, x86_64)"
else
  fetch "$SHERPA_URL" "$BUILD/$SHERPA_TAR"
  rm -rf "$BUILD/sherpa"
  mkdir -p "$BUILD/sherpa"
  tar -xjf "$BUILD/$SHERPA_TAR" -C "$BUILD/sherpa"
  for abi in arm64-v8a x86_64; do
    mkdir -p "$JNI/$abi"
    find "$BUILD/sherpa" -path "*/$abi/*.so" -exec cp -f {} "$JNI/$abi/" \;
  done
  echo "done  jniLibs"
fi

# --- voices -----------------------------------------------------------------
install_voice() { # tarball dir-name asset-target
  local tarfile="$1" dirname="$2" target="$3"
  # A different voice already installed in this slot must be replaced, so the
  # marker is the model file name (<dir without vits-piper- prefix>.onnx).
  local want="${dirname#vits-piper-}.onnx"
  if [ -f "$target/tokens.txt" ] && { [[ "$dirname" != vits-piper-* ]] || [ -f "$target/$want" ]; }; then
    echo "have  voice $target"
    return
  fi
  fetch "$4" "$tarfile"
  rm -rf "$BUILD/extract"
  mkdir -p "$BUILD/extract"
  tar -xjf "$tarfile" -C "$BUILD/extract"
  mkdir -p "$target"
  rsync -a --delete "$BUILD/extract/$dirname"/ "$target"/
  rm -rf "$BUILD/extract"
  echo "done  voice $target"
}

install_voice "$BUILD/$PIPER_DIR.tar.bz2" "$PIPER_DIR" "$ASSETS/piper" "$PIPER_URL"
install_voice "$BUILD/$KITTEN_DIR.tar.bz2" "$KITTEN_DIR" "$ASSETS/kitten" "$KITTEN_URL"
install_voice "$BUILD/$HI_PIPER_DIR.tar.bz2" "$HI_PIPER_DIR" "$ASSETS/hindi" "$HI_PIPER_URL"
# Convert the Marathi Piper voice into the same VITS assets format used by
# the existing Hindi and English voices. This does not add another TTS engine.
MR_TARGET="$ASSETS/marathi"
mkdir -p "$MR_TARGET"
if [ ! -s "$MR_TARGET/$MR_MODEL.onnx" ] || [ ! -s "$MR_TARGET/tokens.txt" ]; then
  fetch "$MR_SOURCE/$MR_MODEL.onnx" "$BUILD/$MR_MODEL.onnx" "$MR_MIRROR/$MR_MODEL.onnx"
  fetch "$MR_SOURCE/$MR_MODEL.onnx.json" "$BUILD/$MR_MODEL.onnx.json" "$MR_MIRROR/$MR_MODEL.onnx.json"
  if ! echo "5435235f4dc62d02dd488602ae55997a  $BUILD/$MR_MODEL.onnx" | md5sum --check; then
    # Do not leave a corrupt cache entry that would be mistaken for a good
    # download on the next run.
    rm -f "$BUILD/$MR_MODEL.onnx"
    echo "::error::Marathi ONNX checksum mismatch; the model will be downloaded again on the next run."
    exit 1
  fi
  # The upstream JSON sidecar can change independently of the ONNX model.
  # Validate its presence and JSON structure instead of pinning a stale MD5.
  if [ ! -s "$BUILD/$MR_MODEL.onnx.json" ]; then
    echo "::error::Marathi ONNX JSON is missing or empty"
    exit 1
  fi
  if ! python3 -m json.tool "$BUILD/$MR_MODEL.onnx.json" >/dev/null; then
    echo "::error::Marathi ONNX JSON is invalid"
    exit 1
  fi
  # ONNX 1.17.0 has no CPython 3.14 wheel and falls back to a
  # protobuf/C++ source build, which fails on the GitHub runner's Python 3.14.
  # ONNX 1.23.2 publishes stable-ABI Linux wheels for CPython 3.12+.
  # Require wheels so pip never attempts an unsupported native source build.
  python3 -m pip install --disable-pip-version-check --only-binary=:all: --quiet --target "$BUILD/python-packages" "onnx==1.23.2"
  cp -f "$BUILD/$MR_MODEL.onnx" "$MR_TARGET/$MR_MODEL.onnx"
  cp -f "$BUILD/$MR_MODEL.onnx.json" "$MR_TARGET/$MR_MODEL.onnx.json"
  PYTHONPATH="$BUILD/python-packages" python3 "$ROOT/scripts/convert-piper-model.py" "$MR_TARGET/$MR_MODEL.onnx"
  echo "done  Marathi Piper voice"
else
  echo "have  voice $MR_TARGET"
fi
# Piper phonemization data is shared by all Piper languages.
if [ ! -d "$MR_TARGET/espeak-ng-data" ]; then
  cp -a "$ASSETS/hindi/espeak-ng-data" "$MR_TARGET/espeak-ng-data"
fi

# --- offline speech recognition (streaming ASR) ------------------------------
# The Kotlin API files must come from the SAME tag as the native library above,
# otherwise the JNI field lookups fail at run time. They are downloaded, not
# copied from memory, for exactly that reason. Tts.kt (committed) comes from the
# same folder of the same tag.
KT_DIR="$ROOT/android/app/src/main/java/com/k2fsa/sherpa/onnx"
KT_BASE="https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/${SHERPA_VERSION}/sherpa-onnx/kotlin-api"
mkdir -p "$KT_DIR"
for f in OnlineRecognizer.kt OnlineStream.kt FeatureConfig.kt; do
  if [ ! -s "$KT_DIR/$f" ]; then
    fetch "$KT_BASE/$f" "$KT_DIR/$f"
  fi
done
# Present only in some tags; OnlineRecognizer.kt needs it when it mentions it.
if grep -q "HomophoneReplacerConfig" "$KT_DIR/OnlineRecognizer.kt" \
   && ! grep -rqs "class HomophoneReplacerConfig" "$KT_DIR"; then
  fetch "$KT_BASE/HomophoneReplacerConfig.kt" "$KT_DIR/HomophoneReplacerConfig.kt" || \
    echo "warn  HomophoneReplacerConfig.kt not found; the build will say if it is needed" >&2
fi

# Streaming model. Default: small English streaming Zipformer (about 40 MB, fast
# on a phone). Override for another model, e.g. a streaming CTC one:
#   ASR_DIR=sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8 ASR_KIND=nemoctc ./scripts/fetch-tts.sh
# ASR_KIND is transducer (encoder/decoder/joiner), zipformer2ctc or nemoctc (one model file).
ASR_DIR="${ASR_DIR:-sherpa-onnx-streaming-zipformer-en-20M-2023-02-17}"
ASR_KIND="${ASR_KIND:-transducer}"
ASR_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${ASR_DIR}.tar.bz2"
ASR_TARGET="$ASSETS/../asr"
if [ -f "$ASR_TARGET/tokens.txt" ] && [ -f "$ASR_TARGET/.model-name" ] && [ "$(cat "$ASR_TARGET/.model-name")" = "$ASR_DIR" ]; then
  echo "have  asr model $ASR_DIR"
else
  fetch "$ASR_URL" "$BUILD/$ASR_DIR.tar.bz2"
  rm -rf "$BUILD/asr-extract"
  mkdir -p "$BUILD/asr-extract"
  tar -xjf "$BUILD/$ASR_DIR.tar.bz2" -C "$BUILD/asr-extract"
  mkdir -p "$ASR_TARGET"
  # Only what the recogniser reads: model files and the token list. The sample
  # wavs and test folders in the archive would just bloat the APK.
  rsync -a --delete --include='*.onnx' --include='tokens.txt' --exclude='*' \
    "$BUILD/asr-extract/$ASR_DIR"/ "$ASR_TARGET"/
  echo "$ASR_KIND" > "$ASR_TARGET/kind.txt"
  echo "$ASR_DIR" > "$ASR_TARGET/.model-name"
  rm -rf "$BUILD/asr-extract"
  echo "done  asr model $ASR_DIR ($ASR_KIND)"
fi

du -sh "$JNI" "$ASSETS" 2>/dev/null || true
echo "offline voice stack ready"
