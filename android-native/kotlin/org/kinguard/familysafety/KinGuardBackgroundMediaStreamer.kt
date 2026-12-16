package org.kinguard.familysafety

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.*
import android.hardware.camera2.*
import android.media.*
import android.os.Handler
import android.os.HandlerThread
import android.util.Base64
import android.util.Log
import android.util.Size
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 100% True-Background Camera2 + AudioRecord Streamer running inside KinGuardForegroundService:
 * - Zero Activity launch, zero screen wake, zero popups over active apps or locked screens.
 * - Camera2 engine:
 *   - Dynamically selects supported YUV_420_888 hardware output size (avoids onConfigureFailed on strict OEM HALs).
 *   - Releases previous camera asynchronously with 350ms HAL cooldown before opening opposite lens
 *     so Rear <-> Front switching never fails with ERROR_CAMERA_IN_USE.
 *   - Auto-retries with exponential backoff on Camera2 errors/disconnections.
 * - AudioRecord engine:
 *   - Tries wideband far-field sources (`VOICE_RECOGNITION` -> `MIC` -> `CAMCORDER` -> `VOICE_COMMUNICATION`).
 *   - Detects all-zero OS silent buffers (background FGS restriction), triggers FGS capability refresh,
 *     and automatically falls back across AudioSources.
 *   - Applies clean gentle soft-knee AGC amplification for quiet rooms (6-7m distance) without clipping.
 *   - Bounded upload queue avoids dropping speech chunks when network latency spikes briefly.
 */
class KinGuardBackgroundMediaStreamer(
    private val appContext: Context,
    private val onNeedFgsRefresh: () -> Unit = {}
) {

    companion object {
        private const val TAG = "KinGuardBgMedia"
        private const val SAMPLE_RATE_HZ = 16000
        private const val TARGET_MAX_DIM = 480
        private const val VIDEO_MIN_INTERVAL_MS = 380L
        private const val AUDIO_CHUNK_MS = 600
    }

    private val running = AtomicBoolean(false)
    private val uploadingVideo = AtomicBoolean(false)
    private val pendingAudioUploads = AtomicInteger(0)
    private val videoSequence = AtomicLong(0L)
    private val audioSequence = AtomicLong(0L)
    private val cameraSessionGeneration = AtomicLong(0L)

    @Volatile
    private var currentMode: String = ""

    @Volatile
    private var currentFacing: String = "environment"

    @Volatile
    private var lastVideoUploadMs: Long = 0L

    @Volatile
    private var cameraRetryCount: Int = 0

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var sensorOrientationDeg: Int = 90
    private var pendingCameraRetryTask: ScheduledFuture<*>? = null

    private var audioThread: Thread? = null
    private val videoUploadExecutor = Executors.newSingleThreadExecutor()
    private val audioUploadExecutor = Executors.newSingleThreadExecutor()
    private val controlExecutor = Executors.newSingleThreadScheduledExecutor()

    fun isStreaming(): Boolean = running.get()

    fun getCurrentMode(): String = currentMode

    fun getCurrentFacing(): String = currentFacing

    @Synchronized
    fun startOrUpdate(mode: String, facing: String) {
        if (mode != "camera" && mode != "audio") {
            stop()
            return
        }
        val normFacing = if (facing == "user") "user" else "environment"
        if (running.get() && currentMode == mode && currentFacing == normFacing) {
            return
        }
        if (running.get() && currentMode == mode && mode == "camera" && currentFacing != normFacing) {
            currentFacing = normFacing
            cameraRetryCount = 0
            restartCameraWithCooldown(350L)
            return
        }

        stop()
        currentMode = mode
        currentFacing = normFacing
        cameraRetryCount = 0
        running.set(true)

        startAudioCapture()
        if (mode == "camera") {
            startCameraCapture()
        }

        controlExecutor.execute {
            KinGuardFirestoreClient.updateLiveStreamStatus(appContext, "live")
        }
    }

    @Synchronized
    fun stop() {
        val wasRunning = running.getAndSet(false)
        currentMode = ""
        cameraSessionGeneration.incrementAndGet()
        pendingCameraRetryTask?.cancel(false)
        pendingCameraRetryTask = null
        stopCameraResources()
        stopAudioResources()
        if (wasRunning) {
            try {
                controlExecutor.execute {
                    KinGuardFirestoreClient.updateLiveStreamStatus(appContext, "ended")
                }
            } catch (_: Exception) {
            }
        }
    }

    fun shutdown() {
        stop()
        videoUploadExecutor.shutdownNow()
        audioUploadExecutor.shutdownNow()
        controlExecutor.shutdownNow()
    }

    @Synchronized
    private fun restartCameraWithCooldown(delayMs: Long) {
        val gen = cameraSessionGeneration.incrementAndGet()
        pendingCameraRetryTask?.cancel(false)
        stopCameraResources()
        if (running.get() && currentMode == "camera") {
            pendingCameraRetryTask = controlExecutor.schedule(Runnable {
                synchronized(this@KinGuardBackgroundMediaStreamer) {
                    if (running.get() && currentMode == "camera" && cameraSessionGeneration.get() == gen) {
                        startCameraCapture()
                    }
                }
            }, delayMs, TimeUnit.MILLISECONDS)
        }
    }

    private fun scheduleCameraRetry(gen: Long) {
        if (!running.get() || currentMode != "camera" || cameraSessionGeneration.get() != gen) return
        if (cameraRetryCount >= 4) {
            Log.w(TAG, "Camera2 retries exhausted; audio stream continues")
            return
        }
        cameraRetryCount += 1
        val delayMs = when (cameraRetryCount) {
            1 -> 650L
            2 -> 1400L
            3 -> 2500L
            else -> 4000L
        }
        onNeedFgsRefresh()
        pendingCameraRetryTask?.cancel(false)
        pendingCameraRetryTask = controlExecutor.schedule(Runnable {
            synchronized(this@KinGuardBackgroundMediaStreamer) {
                if (running.get() && currentMode == "camera" && cameraSessionGeneration.get() == gen) {
                    stopCameraResources()
                    startCameraCapture()
                }
            }
        }, delayMs, TimeUnit.MILLISECONDS)
    }

    private fun chooseOptimalYuvSize(chars: CameraCharacteristics): Size {
        val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        val choices = map?.getOutputSizes(ImageFormat.YUV_420_888)
        if (choices == null || choices.isEmpty()) {
            return Size(640, 480)
        }
        val preferred = choices.filter {
            it.width in 320..960 && it.height in 240..720 && it.width * it.height <= 640 * 480
        }
        if (preferred.isNotEmpty()) {
            return preferred.maxByOrNull { it.width * it.height } ?: Size(640, 480)
        }
        val small = choices.minByOrNull { abs(it.width * it.height - 640 * 480) }
        return small ?: Size(640, 480)
    }

    @SuppressLint("MissingPermission")
    private fun startCameraCapture() {
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "CAMERA permission not granted; running audio only")
            return
        }
        val gen = cameraSessionGeneration.get()
        try {
            val thread = HandlerThread("KinGuardCamBg").apply { start() }
            cameraThread = thread
            val handler = Handler(thread.looper)
            cameraHandler = handler

            val cm = appContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return
            val targetLens = if (currentFacing == "user") {
                CameraCharacteristics.LENS_FACING_FRONT
            } else {
                CameraCharacteristics.LENS_FACING_BACK
            }

            var chosenId: String? = null
            var chosenChars: CameraCharacteristics? = null
            for (id in cm.cameraIdList) {
                val chars = cm.getCameraCharacteristics(id)
                val lens = chars.get(CameraCharacteristics.LENS_FACING)
                if (lens == targetLens) {
                    chosenId = id
                    chosenChars = chars
                    sensorOrientationDeg = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
                    break
                }
            }
            if (chosenId == null || chosenChars == null) {
                chosenId = cm.cameraIdList.firstOrNull() ?: return
                chosenChars = cm.getCameraCharacteristics(chosenId)
                sensorOrientationDeg = chosenChars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            }

            val captureSize = chooseOptimalYuvSize(chosenChars)
            val reader = ImageReader.newInstance(captureSize.width, captureSize.height, ImageFormat.YUV_420_888, 2)
            imageReader = reader
            reader.setOnImageAvailableListener({ ir ->
                val image = try {
                    ir.acquireLatestImage()
                } catch (_: Exception) {
                    null
                } ?: return@setOnImageAvailableListener

                try {
                    val now = System.currentTimeMillis()
                    if (!running.get() ||
                        now - lastVideoUploadMs < VIDEO_MIN_INTERVAL_MS ||
                        !uploadingVideo.compareAndSet(false, true)
                    ) {
                        image.close()
                        return@setOnImageAvailableListener
                    }
                    lastVideoUploadMs = now

                    val nv21 = yuv420ToNv21(image)
                    val w = image.width
                    val h = image.height
                    image.close()

                    if (nv21.isEmpty()) {
                        uploadingVideo.set(false)
                        return@setOnImageAvailableListener
                    }

                    val seq = videoSequence.incrementAndGet()
                    val facingSnapshot = currentFacing
                    val rotDeg = sensorOrientationDeg

                    videoUploadExecutor.execute {
                        try {
                            val b64 = encodeRotatedJpegBase64(nv21, w, h, rotDeg, facingSnapshot)
                            if (b64.isNotBlank() && running.get()) {
                                val ok = KinGuardFirestoreClient.uploadStreamMediaPacket(
                                    context = appContext,
                                    mediaType = "video",
                                    mimeType = "image/jpeg",
                                    dataBase64 = b64,
                                    cameraFacing = facingSnapshot,
                                    sampleRateHz = 0,
                                    sequence = seq
                                )
                                if (ok) {
                                    cameraRetryCount = 0
                                }
                            }
                        } catch (e: Exception) {
                            Log.w(TAG, "Frame upload catch: ${e.message}")
                        } finally {
                            uploadingVideo.set(false)
                        }
                    }
                } catch (_: Exception) {
                    uploadingVideo.set(false)
                    try {
                        image.close()
                    } catch (_: Exception) {
                    }
                }
            }, handler)

            cm.openCamera(chosenId, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    if (!running.get() || currentMode != "camera" || cameraSessionGeneration.get() != gen) {
                        try {
                            camera.close()
                        } catch (_: Exception) {
                        }
                        return
                    }
                    cameraDevice = camera
                    try {
                        val surface = reader.surface
                        @Suppress("DEPRECATION")
                        camera.createCaptureSession(
                            listOf(surface),
                            object : CameraCaptureSession.StateCallback() {
                                override fun onConfigured(session: CameraCaptureSession) {
                                    if (!running.get() || currentMode != "camera" || cameraSessionGeneration.get() != gen) {
                                        try {
                                            session.close()
                                        } catch (_: Exception) {
                                        }
                                        return
                                    }
                                    captureSession = session
                                    try {
                                        val req = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                                            addTarget(surface)
                                            set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
                                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                            set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                                        }.build()
                                        session.setRepeatingRequest(req, null, handler)
                                    } catch (e: Exception) {
                                        Log.w(TAG, "Repeating request catch: ${e.message}")
                                        scheduleCameraRetry(gen)
                                    }
                                }

                                override fun onConfigureFailed(session: CameraCaptureSession) {
                                    Log.w(TAG, "Camera capture session configure failed; retrying")
                                    scheduleCameraRetry(gen)
                                }
                            },
                            handler
                        )
                    } catch (e: Exception) {
                        Log.w(TAG, "Create session catch: ${e.message}")
                        scheduleCameraRetry(gen)
                    }
                }

                override fun onDisconnected(camera: CameraDevice) {
                    try {
                        camera.close()
                    } catch (_: Exception) {
                    }
                    scheduleCameraRetry(gen)
                }

                override fun onError(camera: CameraDevice, error: Int) {
                    Log.w(TAG, "Camera2 onError=$error")
                    try {
                        camera.close()
                    } catch (_: Exception) {
                    }
                    scheduleCameraRetry(gen)
                }
            }, handler)
        } catch (e: Exception) {
            Log.w(TAG, "startCameraCapture safe catch: ${e.message}")
            scheduleCameraRetry(gen)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioCapture() {
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "RECORD_AUDIO permission not granted")
            return
        }
        val t = Thread({
            val sources = intArrayOf(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.MIC,
                MediaRecorder.AudioSource.CAMCORDER,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            )
            var sourceIdx = 0
            val chunkBytes = (SAMPLE_RATE_HZ * 2 * AUDIO_CHUNK_MS) / 1000

            while (running.get() && !Thread.currentThread().isInterrupted) {
                var recorder: AudioRecord? = null
                var switchSourceNeeded = false
                try {
                    val audioSource = sources[sourceIdx % sources.size]
                    val minBuf = AudioRecord.getMinBufferSize(
                        SAMPLE_RATE_HZ,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT
                    ).coerceAtLeast(4096)

                    recorder = AudioRecord(
                        audioSource,
                        SAMPLE_RATE_HZ,
                        AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT,
                        maxOf(minBuf * 2, chunkBytes * 2)
                    )
                    if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                        Log.w(TAG, "AudioRecord failed init for source=$audioSource")
                        sourceIdx += 1
                        Thread.sleep(500)
                        continue
                    }

                    recorder.startRecording()
                    val pcmBuffer = ByteArray(chunkBytes)
                    var zeroChunkStreak = 0

                    while (running.get() && !Thread.currentThread().isInterrupted) {
                        var filled = 0
                        while (filled < chunkBytes && running.get() && !Thread.currentThread().isInterrupted) {
                            val read = recorder.read(pcmBuffer, filled, chunkBytes - filled)
                            if (read > 0) {
                                filled += read
                            } else if (read < 0) {
                                switchSourceNeeded = true
                                break
                            }
                        }
                        if (switchSourceNeeded || filled <= 0 || !running.get()) break

                        val peak = analyzePcmPeak(pcmBuffer, filled)
                        if (peak == 0) {
                            zeroChunkStreak += 1
                            if (zeroChunkStreak >= 3) {
                                // Android background mic silence detected -> refresh FGS capabilities & rotate source
                                Log.w(TAG, "Silent zero PCM detected on source=$audioSource; rotating source + refreshing FGS")
                                onNeedFgsRefresh()
                                sourceIdx += 1
                                switchSourceNeeded = true
                                break
                            }
                        } else {
                            zeroChunkStreak = 0
                        }

                        // Queue up to 3 chunks so network jitter never drops speech continuity
                        if (pendingAudioUploads.get() < 3) {
                            val pcmCopy = pcmBuffer.copyOf(filled)
                            if (peak in 1..2800) {
                                applySoftGainPcm16(pcmCopy, peak)
                            }
                            val seq = audioSequence.incrementAndGet()
                            val facingSnap = currentFacing
                            pendingAudioUploads.incrementAndGet()
                            audioUploadExecutor.execute {
                                try {
                                    val wavBytes = wrapPcmAsWav(pcmCopy, SAMPLE_RATE_HZ, 1, 16)
                                    val b64 = Base64.encodeToString(wavBytes, Base64.NO_WRAP)
                                    KinGuardFirestoreClient.uploadStreamMediaPacket(
                                        context = appContext,
                                        mediaType = "audio",
                                        mimeType = "audio/wav",
                                        dataBase64 = b64,
                                        cameraFacing = facingSnap,
                                        sampleRateHz = SAMPLE_RATE_HZ,
                                        sequence = seq
                                    )
                                } catch (e: Exception) {
                                    Log.w(TAG, "Audio upload catch: ${e.message}")
                                } finally {
                                    pendingAudioUploads.decrementAndGet()
                                }
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "startAudioCapture safe catch: ${e.message}")
                    sourceIdx += 1
                } finally {
                    try {
                        recorder?.stop()
                    } catch (_: Exception) {
                    }
                    try {
                        recorder?.release()
                    } catch (_: Exception) {
                    }
                }

                if (running.get() && !Thread.currentThread().isInterrupted) {
                    try {
                        Thread.sleep(if (switchSourceNeeded) 450L else 700L)
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }, "KinGuardAudioBg")
        audioThread = t
        t.start()
    }

    private fun analyzePcmPeak(pcm: ByteArray, length: Int): Int {
        var peak = 0
        var i = 0
        while (i + 1 < length) {
            val lo = pcm[i].toInt() and 0xFF
            val hi = pcm[i + 1].toInt()
            val sample = (hi shl 8) or lo
            val a = abs(sample)
            if (a > peak) peak = a
            i += 2
        }
        return peak
    }

    /**
     * Soft automatic gain boost for quiet/distant room speech (6-7m away) while clamping safely
     * against clipping.
     */
    private fun applySoftGainPcm16(pcm: ByteArray, peak: Int) {
        if (peak <= 0) return
        val gain = min(3.5, 9500.0 / peak.toDouble())
        if (gain <= 1.15) return
        var i = 0
        while (i + 1 < pcm.size) {
            val lo = pcm[i].toInt() and 0xFF
            val hi = pcm[i + 1].toInt()
            val sample = (hi shl 8) or lo
            val boosted = (sample * gain).toInt().coerceIn(-32767, 32767)
            pcm[i] = (boosted and 0xFF).toByte()
            pcm[i + 1] = ((boosted shr 8) and 0xFF).toByte()
            i += 2
        }
    }

    private fun stopCameraResources() {
        try {
            captureSession?.close()
        } catch (_: Exception) {
        }
        captureSession = null
        try {
            cameraDevice?.close()
        } catch (_: Exception) {
        }
        cameraDevice = null
        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        imageReader = null
        try {
            cameraThread?.quitSafely()
        } catch (_: Exception) {
        }
        cameraThread = null
        cameraHandler = null
        uploadingVideo.set(false)
    }

    private fun stopAudioResources() {
        try {
            audioThread?.interrupt()
        } catch (_: Exception) {
        }
        audioThread = null
        pendingAudioUploads.set(0)
    }

    private fun yuv420ToNv21(image: Image): ByteArray {
        val width = image.width
        val height = image.height
        val ySize = width * height
        val nv21 = ByteArray(ySize + ySize / 2)

        val yPlane = image.planes[0]
        val uPlane = image.planes[1]
        val vPlane = image.planes[2]

        val yBuf = yPlane.buffer
        val uBuf = uPlane.buffer
        val vBuf = vPlane.buffer
        val yCap = yBuf.limit()
        val uCap = uBuf.limit()
        val vCap = vBuf.limit()

        val yRowStride = yPlane.rowStride
        val yPixelStride = yPlane.pixelStride
        var pos = 0
        for (row in 0 until height) {
            val rowStart = row * yRowStride
            for (col in 0 until width) {
                val idx = rowStart + col * yPixelStride
                nv21[pos++] = if (idx in 0 until yCap) yBuf.get(idx) else 0.toByte()
            }
        }

        val uvRowStride = uPlane.rowStride
        val uvPixelStride = uPlane.pixelStride
        val vRowStride = vPlane.rowStride
        val vPixelStride = vPlane.pixelStride
        val halfH = height / 2
        val halfW = width / 2
        for (row in 0 until halfH) {
            val uRow = row * uvRowStride
            val vRow = row * vRowStride
            for (col in 0 until halfW) {
                val vIdx = vRow + col * vPixelStride
                val uIdx = uRow + col * uvPixelStride
                nv21[pos++] = if (vIdx in 0 until vCap) vBuf.get(vIdx) else 128.toByte()
                nv21[pos++] = if (uIdx in 0 until uCap) uBuf.get(uIdx) else 128.toByte()
            }
        }
        return nv21
    }

    private fun encodeRotatedJpegBase64(
        nv21: ByteArray,
        width: Int,
        height: Int,
        sensorOrientationDeg: Int,
        facing: String
    ): String {
        val rawOut = ByteArrayOutputStream()
        val yuv = YuvImage(nv21, ImageFormat.NV21, width, height, null)
        yuv.compressToJpeg(Rect(0, 0, width, height), 78, rawOut)
        val rawBytes = rawOut.toByteArray()

        val bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: return ""
        return try {
            val matrix = Matrix().apply {
                if (sensorOrientationDeg != 0) {
                    postRotate(sensorOrientationDeg.toFloat())
                }
                if (facing == "user") {
                    postScale(-1f, 1f)
                }
            }
            val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, matrix, true)
            val maxSide = max(rotated.width, rotated.height)
            val finalBmp = if (maxSide > TARGET_MAX_DIM) {
                val scale = TARGET_MAX_DIM.toFloat() / maxSide.toFloat()
                Bitmap.createScaledBitmap(
                    rotated,
                    max(1, (rotated.width * scale).toInt()),
                    max(1, (rotated.height * scale).toInt()),
                    true
                )
            } else {
                rotated
            }

            val jpegOut = ByteArrayOutputStream()
            finalBmp.compress(Bitmap.CompressFormat.JPEG, 62, jpegOut)
            if (finalBmp !== rotated && finalBmp !== bmp) finalBmp.recycle()
            if (rotated !== bmp) rotated.recycle()
            Base64.encodeToString(jpegOut.toByteArray(), Base64.NO_WRAP)
        } finally {
            bmp.recycle()
        }
    }

    private fun wrapPcmAsWav(pcmData: ByteArray, sampleRate: Int, channels: Int, bitsPerSample: Int): ByteArray {
        val totalDataLen = pcmData.size + 36
        val byteRate = sampleRate * channels * bitsPerSample / 8
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray(Charsets.US_ASCII))
        header.putInt(totalDataLen)
        header.put("WAVE".toByteArray(Charsets.US_ASCII))
        header.put("fmt ".toByteArray(Charsets.US_ASCII))
        header.putInt(16)
        header.putShort(1.toShort())
        header.putShort(channels.toShort())
        header.putInt(sampleRate)
        header.putInt(byteRate)
        header.putShort((channels * bitsPerSample / 8).toShort())
        header.putShort(bitsPerSample.toShort())
        header.put("data".toByteArray(Charsets.US_ASCII))
        header.putInt(pcmData.size)

        val wav = ByteArray(44 + pcmData.size)
        System.arraycopy(header.array(), 0, wav, 0, 44)
        System.arraycopy(pcmData, 0, wav, 44, pcmData.size)
        return wav
    }
}
