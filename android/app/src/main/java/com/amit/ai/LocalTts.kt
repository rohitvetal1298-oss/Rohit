package com.amit.ai

import android.content.Context
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKittenModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import java.io.File

/**
 * Offline neural text-to-speech, on the phone, with no server and no key.
 *
 * Existing offline model families ship in the APK:
 *   piper   — Piper en_US (ryan, medium) — English
 *   kitten  — KittenTTS nano v0.8 (int8), 8 voices
 *   hindi   — Piper hi_IN (pratham, medium) — Hindi
 *   marathi — Piper mr_IN (Google, medium) — Marathi, same VITS engine/pipeline
 *
 * sherpa-onnx needs real file paths, so the assets are unpacked once into
 * filesDir (a marker file skips the copy on later launches). Engine objects
 * are heavy and not thread-safe to build concurrently, hence the lock.
 */
object LocalTts {
  private val lock = Any()
  private var piper: OfflineTts? = null
  private var kitten: OfflineTts? = null
  private var hindi: OfflineTts? = null
  private var marathi: OfflineTts? = null

  private const val MARKER_PREFIX = "localtts.v3."

  /**
   * Inference threads. Two was safe for old phones but leaves speed on the table:
   * synthesis time (the silence before the voice starts) drops almost linearly up
   * to ~4 threads. Half the cores, between 2 and 4, leaves room for the UI,
   * the recogniser and the player.
   */
  private fun threads(): Int = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(2, 4)

  private val warmed = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

  /**
   * Load the model and run one tiny synthesis so ONNX Runtime has allocated its
   * buffers. Without this, the first sentence in each voice pays a multi-second
   * model load: the "text is on screen but the voice is late" delay, and it
   * returns whenever the reply switches voice (a Hindi answer with an English
   * sentence loads the English model at that moment).
   */
  fun preload(ctx: Context, engine: String) {
    if (!warmed.add(engine)) return
    try {
      val sample = if (engine == "hindi" || engine == "marathi") "नमस्ते" else "Hello."
      generate(ctx, engine, sample, 0, 1.0f)
    } catch (e: Throwable) {
      warmed.remove(engine)
      throw e
    }
  }

  fun get(ctx: Context, engine: String): OfflineTts = synchronized(lock) {
    when (engine) {
      "kitten" -> kitten ?: buildKitten(ctx).also { kitten = it }
      "piper" -> piper ?: buildPiper(ctx).also { piper = it }
      "hindi" -> hindi ?: buildHindi(ctx).also { hindi = it }
      // Same Sherpa-ONNX VITS/Piper engine and audio pipeline; only the voice
      // model differs for Marathi text.
      "marathi" -> marathi ?: buildMarathi(ctx).also { marathi = it }
      else -> throw IllegalArgumentException("unknown voice engine: $engine")
    }
  }

  /** Serialize inference because OfflineTts model instances are not thread-safe. */
  fun generate(ctx: Context, engine: String, text: String, voiceId: Int, speed: Float) =
      synchronized(lock) { get(ctx, engine).generate(text, voiceId, speed) }

  fun numSpeakers(ctx: Context, engine: String): Int =
      runCatching { get(ctx, engine).numSpeakers() }.getOrDefault(1)

  private fun buildPiper(ctx: Context): OfflineTts {
    val dir = ensure(ctx, "piper")
    // The file name depends on which en_US voice fetch-tts.sh installed.
    val model = dir.listFiles { f -> f.extension == "onnx" }?.firstOrNull()
        ?: throw IllegalStateException("English voice model is missing - run scripts/fetch-tts.sh")
    val config = OfflineTtsConfig(
        model = OfflineTtsModelConfig(
            vits = OfflineTtsVitsModelConfig(
                model = model.absolutePath,
                tokens = File(dir, "tokens.txt").absolutePath,
                dataDir = File(dir, "espeak-ng-data").absolutePath,
            ),
            numThreads = threads(),
        ),
        maxNumSentences = 1,
    )
    return OfflineTts(config = config)
  }

  /**
   * Piper Hindi. The .onnx file name depends on which hi_IN voice fetch-tts.sh
   * installed (pratham / rohan / priyamvada), so pick whichever one is there.
   */
  private fun buildHindi(ctx: Context): OfflineTts {
    val dir = ensure(ctx, "hindi")
    val model = dir.listFiles { f -> f.extension == "onnx" }?.firstOrNull()
        ?: throw IllegalStateException("Hindi voice model is missing - run scripts/fetch-tts.sh")
    val config = OfflineTtsConfig(
        model = OfflineTtsModelConfig(
            vits = OfflineTtsVitsModelConfig(
                model = model.absolutePath,
                tokens = File(dir, "tokens.txt").absolutePath,
                dataDir = File(dir, "espeak-ng-data").absolutePath,
            ),
            numThreads = threads(),
        ),
        maxNumSentences = 1,
    )
    return OfflineTts(config = config)
  }

  /** Piper Marathi (Google MR-IN, medium, 9-speaker model; speaker 0 by default). */
  private fun buildMarathi(ctx: Context): OfflineTts {
    val dir = ensure(ctx, "marathi")
    val model = dir.listFiles { f -> f.extension == "onnx" }?.firstOrNull()
        ?: throw IllegalStateException("Marathi voice model is missing - run scripts/fetch-tts.sh")
    val config = OfflineTtsConfig(
        model = OfflineTtsModelConfig(
            vits = OfflineTtsVitsModelConfig(
                model = model.absolutePath,
                tokens = File(dir, "tokens.txt").absolutePath,
                dataDir = File(dir, "espeak-ng-data").absolutePath,
            ),
            numThreads = threads(),
        ),
        maxNumSentences = 1,
    )
    return OfflineTts(config = config)
  }

  private fun buildKitten(ctx: Context): OfflineTts {
    val dir = ensure(ctx, "kitten")
    val config = OfflineTtsConfig(
        model = OfflineTtsModelConfig(
            kitten = OfflineTtsKittenModelConfig(
                model = File(dir, "model.fp16.onnx").absolutePath,
                voices = File(dir, "voices.bin").absolutePath,
                tokens = File(dir, "tokens.txt").absolutePath,
                dataDir = File(dir, "espeak-ng-data").absolutePath,
            ),
            numThreads = threads(),
        ),
        maxNumSentences = 1,
    )
    return OfflineTts(config = config)
  }

  /** Unpack assets/tts/<name> into filesDir/tts/<name> exactly once. */
  private fun ensure(ctx: Context, name: String): File {
    val dir = File(ctx.filesDir, "tts/$name")
    val marker = File(ctx.filesDir, "$MARKER_PREFIX$name")
    if (marker.exists() && dir.isDirectory) return dir
    dir.deleteRecursively()
    dir.mkdirs()
    copyAssetDir(ctx, "tts/$name", dir)
    marker.writeText("ok")
    return dir
  }

  private fun copyAssetDir(ctx: Context, assetPath: String, dest: File) {
    val children = ctx.assets.list(assetPath).orEmpty()
    if (children.isEmpty()) {
      dest.parentFile?.mkdirs()
      ctx.assets.open(assetPath).use { input ->
        dest.outputStream().use { output -> input.copyTo(output) }
      }
      return
    }
    dest.mkdirs()
    for (child in children) copyAssetDir(ctx, "$assetPath/$child", File(dest, child))
  }

  /** 16-bit mono PCM WAV, so the existing MediaPlayer path can play it. */
  fun writeWav(file: File, samples: FloatArray, sampleRate: Int) {
    val dataSize = samples.size * 2
    val buf = java.nio.ByteBuffer.allocate(44 + dataSize).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    buf.put("RIFF".toByteArray())
    buf.putInt(36 + dataSize)
    buf.put("WAVE".toByteArray())
    buf.put("fmt ".toByteArray())
    buf.putInt(16)
    buf.putShort(1) // PCM
    buf.putShort(1) // mono
    buf.putInt(sampleRate)
    buf.putInt(sampleRate * 2)
    buf.putShort(2)
    buf.putShort(16)
    buf.put("data".toByteArray())
    buf.putInt(dataSize)
    for (v in samples) buf.putShort((v.coerceIn(-1f, 1f) * 32767f).toInt().toShort())
    file.writeBytes(buf.array())
  }

  /** Voice names for KittenTTS nano, in speaker-id order. */
  val KITTEN_VOICES =
      listOf("Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo")
}
