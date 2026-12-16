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
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * 100% True-Background Camera2 + AudioRecord Streamer running inside KinGuardForegroundService:
 * - Zero Activity launch, zero screen wake lock, zero FullScreenIntent popup over Instagram or other apps.
 * - Captures low-latency rotated JPEG frames (~2 fps, 480x360) and/or 16kHz 16-bit mono WAV chunks (~600ms)
 *   and uploads them cleanly via HTTPS REST to `/pairings/{pairingId}/streamMedia/{video|audio}`.
 * - Supports live Rear <-> Front (`environment` <-> `user`) camera switching without interrupting the phone.
 */
class KinGuardBackgroundMediaStreamer(private val appContext: Context) {

    companion object {
        private const val TAG = "KinGuardBgMedia"
        private const val SAMPLE_RATE_HZ = 16000
        private const val VIDEO_WIDTH = 480
        private const val VIDEO_HEIGHT = 360
        private const val VIDEO_MIN_INTERVAL_MS = 420L
        private const val AUDIO_CHUNK_MS = 640
    }

    private val running = AtomicBoolean(false)
    private val uploadingVideo = AtomicBoolean(false)
    private val uploadingAudio = AtomicBoolean(false)
    private val videoSequence = AtomicLong(0L)
    private val audioSequence = AtomicLong(0L)

    @Volatile
    private var currentMode: String = ""

    @Volatile
    private var currentFacing: String = "environment"

    @Volatile
    private var lastVideoUploadMs: Long = 0L

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var sensorOrientationDeg: Int = 90

    private var audioThread: Thread? = null
    private val uploadExecutor = Executors.newFixedThreadPool(2)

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
            restartCameraOnly()
            return
        }

        stop()
        currentMode = mode
        currentFacing = normFacing
        running.set(true)

        startAudioCapture()
        if (mode == "camera") {
            startCameraCapture()
        }

        uploadExecutor.execute {
            KinGuardFirestoreClient.updateLiveStreamStatus(appContext, "live")
        }
    }

    @Synchronized
    fun stop() {
        val wasRunning = running.getAndSet(false)
        currentMode = ""
        stopCameraResources()
        stopAudioResources()
        if (wasRunning) {
            try {
                uploadExecutor.execute {
                    KinGuardFirestoreClient.updateLiveStreamStatus(appContext, "ended")
                }
            } catch (_: Exception) {
            }
        }
    }

    fun shutdown() {
        stop()
        uploadExecutor.shutdownNow()
    }

    @Synchronized
    private fun restartCameraOnly() {
        stopCameraResources()
        if (running.get() && currentMode == "camera") {
            startCameraCapture()
        }
    }

    @SuppressLint("MissingPermission")
    private fun startCameraCapture() {
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "Camera permission not granted; audio fallback only")
            return
        }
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
            for (id in cm.cameraIdList) {
                val chars = cm.getCameraCharacteristics(id)
                val lens = chars.get(CameraCharacteristics.LENS_FACING)
                if (lens == targetLens) {
                    chosenId = id
                    sensorOrientationDeg = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
                    break
                }
            }
            if (chosenId == null) {
                chosenId = cm.cameraIdList.firstOrNull() ?: return
                val chars = cm.getCameraCharacteristics(chosenId)
                sensorOrientationDeg = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            }

            val reader = ImageReader.newInstance(VIDEO_WIDTH, VIDEO_HEIGHT, ImageFormat.YUV_420_888, 2)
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

                    val seq = videoSequence.incrementAndGet()
                    val facingSnapshot = currentFacing
                    val rotDeg = sensorOrientationDeg

                    uploadExecutor.execute {
                        try {
                            val b64 = encodeRotatedJpegBase64(nv21, w, h, rotDeg, facingSnapshot)
                            if (b64.isNotBlank() && running.get()) {
                                KinGuardFirestoreClient.uploadStreamMediaPacket(
                                    context = appContext,
                                    mediaType = "video",
                                    mimeType = "image/jpeg",
                                    dataBase64 = b64,
                                    cameraFacing = facingSnapshot,
                                    sampleRateHz = 0,
                                    sequence = seq
                                )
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
                    if (!running.get() || currentMode != "camera") {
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
                                    if (!running.get() || currentMode != "camera") {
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
                                    }
                                }

                                override fun onConfigureFailed(session: CameraCaptureSession) {
                                    Log.w(TAG, "Camera capture session configure failed")
                                }
                            },
                            handler
                        )
                    } catch (e: Exception) {
                        Log.w(TAG, "Create session catch: ${e.message}")
                    }
                }

                override fun onDisconnected(camera: CameraDevice) {
                    try {
                        camera.close()
                    } catch (_: Exception) {
                    }
                }

                override fun onError(camera: CameraDevice, error: Int) {
                    Log.w(TAG, "Camera2 onError: $error")
                    try {
                        camera.close()
                    } catch (_: Exception) {
                    }
                }
            }, handler)
        } catch (e: Exception) {
            Log.w(TAG, "startCameraCapture safe catch: ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioCapture() {
        if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "RECORD_AUDIO permission not granted")
            return
        }
        val t = Thread({
            var recorder: AudioRecord? = null
            try {
                val minBuf = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE_HZ,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                ).coerceAtLeast(4096)

                val chunkBytes = (SAMPLE_RATE_HZ * 2 * AUDIO_CHUNK_MS) / 1000
                recorder = AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE_HZ,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBuf * 2, chunkBytes)
                )
                if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                    Log.w(TAG, "AudioRecord failed to initialize")
                    return@Thread
                }

                recorder.startRecording()
                val pcmBuffer = ByteArray(chunkBytes)

                while (running.get() && !Thread.currentThread().isInterrupted) {
                    var filled = 0
                    while (filled < chunkBytes && running.get() && !Thread.currentThread().isInterrupted) {
                        val read = recorder.read(pcmBuffer, filled, chunkBytes - filled)
                        if (read > 0) {
                            filled += read
                        } else if (read < 0) {
                            break
                        }
                    }
                    if (filled <= 0 || !running.get()) break

                    if (uploadingAudio.compareAndSet(false, true)) {
                        val pcmCopy = pcmBuffer.copyOf(filled)
                        val seq = audioSequence.incrementAndGet()
                        val facingSnap = currentFacing
                        uploadExecutor.execute {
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
                                uploadingAudio.set(false)
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "startAudioCapture safe catch: ${e.message}")
            } finally {
                uploadingAudio.set(false)
                try {
                    recorder?.stop()
                } catch (_: Exception) {
                }
                try {
                    recorder?.release()
                } catch (_: Exception) {
                }
            }
        }, "KinGuardAudioBg")
        audioThread = t
        t.start()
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
        uploadingAudio.set(false)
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

        val yRowStride = yPlane.rowStride
        val yPixelStride = yPlane.pixelStride
        var pos = 0
        for (row in 0 until height) {
            val rowStart = row * yRowStride
            for (col in 0 until width) {
                nv21[pos++] = yBuf.get(rowStart + col * yPixelStride)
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
                nv21[pos++] = vBuf.get(vRow + col * vPixelStride)
                nv21[pos++] = uBuf.get(uRow + col * uvPixelStride)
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
        yuv.compressToJpeg(Rect(0, 0, width, height), 76, rawOut)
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
            val jpegOut = ByteArrayOutputStream()
            rotated.compress(Bitmap.CompressFormat.JPEG, 60, jpegOut)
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
        header.putInt(16) // PCM chunk size
        header.putShort(1.toShort()) // PCM format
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
