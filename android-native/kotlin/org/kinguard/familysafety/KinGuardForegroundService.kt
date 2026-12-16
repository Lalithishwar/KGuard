package org.kinguard.familysafety

import android.Manifest
import android.annotation.SuppressLint
import android.app.*
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.*
import android.provider.CallLog
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 24/7 Persistent Android Foreground Service (START_STICKY):
 * - Holds a lightweight PARTIAL_WAKE_LOCK so Samsung/Xiaomi/OnePlus Doze NEVER freezes
 *   command polling, GPS pings, Remote Ring, Camera, or One-Way Audio when the phone is locked!
 * - Fast Blaze-plan real-time polling:
 *   - Parent commands (`:runQuery` active-only): every 4s (Screen ON) / 6s (Screen OFF)
 *   - Policy & App Block sync: every 10s (Screen ON) / 25s (Screen OFF)
 *   - Background GPS & Route History: every 60s (Screen ON) / 120s (Screen OFF)
 * - 100% SILENT Remote Camera & One-Way Audio lock-screen wake (`CHANNEL_SILENT_WAKE`:
 *   zero ding sound, zero vibration, zero LED flash).
 * - Android 14/15 crash-proof foreground service type selection.
 */
class KinGuardForegroundService : Service() {

    companion object {
        private const val TAG = "KinGuardFGS"
        const val CHANNEL_PROTECTION = "kinguard_protection_channel"
        const val CHANNEL_ALARM = "kinguard_remote_ring_channel"
        const val CHANNEL_SILENT_WAKE = "kinguard_silent_safety_wake_channel"
        const val NOTIF_ID_FOREGROUND = 1001
        const val NOTIF_ID_ALARM = 1002
        const val NOTIF_ID_STREAM_WAKE = 1003
        const val ACTION_STOP_RING = "org.kinguard.familysafety.ACTION_STOP_RING"
        const val ACTION_STOP_STREAM = "org.kinguard.familysafety.ACTION_STOP_STREAM"

        fun start(context: Context) {
            if (KinGuardPrefs.getPairingId(context).isBlank()) return
            try {
                val intent = Intent(context, KinGuardForegroundService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Exception) {
                Log.w(TAG, "Safe foreground start catch: ${e.message}")
            }
        }
    }

    private val executor = Executors.newScheduledThreadPool(3)
    private var commandTask: ScheduledFuture<*>? = null
    private var locationTask: ScheduledFuture<*>? = null
    private var policyTask: ScheduledFuture<*>? = null

    private lateinit var fusedClient: FusedLocationProviderClient
    private lateinit var mediaStreamer: KinGuardBackgroundMediaStreamer
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private var callLogObserver: KinGuardCallLogObserver? = null
    private var alarmPlayer: MediaPlayer? = null
    private var activeRingSignalId: String? = null
    private val handledStreamSignalIds = Collections.synchronizedSet(mutableSetOf<String>())
    private var lastGpsEnabledState: Boolean = true
    private var lastCallLogSyncMs: Long = 0L

    private val gpsAndPackageReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                LocationManager.PROVIDERS_CHANGED_ACTION -> {
                    val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
                    val gpsOn = lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true ||
                        lm?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true
                    if (lastGpsEnabledState && !gpsOn) {
                        executor.execute {
                            KinGuardFirestoreClient.sendChildSignal(
                                applicationContext,
                                "tamper",
                                "GPS / Location was turned OFF on ${KinGuardPrefs.getChildLabel(applicationContext)}!"
                            )
                        }
                    }
                    lastGpsEnabledState = gpsOn
                }
                Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> {
                    // Immediately run a fresh command & policy check on screen wake
                    if (!executor.isShutdown) {
                        scheduleNextCommandPoll(1L)
                    }
                }
                Intent.ACTION_PACKAGE_ADDED -> {
                    val pkg = intent.data?.schemeSpecificPart ?: return
                    if (pkg == packageName) return
                    val appName = try {
                        val ai = packageManager.getApplicationInfo(pkg, 0)
                        packageManager.getApplicationLabel(ai).toString()
                    } catch (_: Exception) {
                        pkg
                    }
                    executor.execute {
                        KinGuardFirestoreClient.reportNewInstalledApp(applicationContext, pkg, appName)
                    }
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        mediaStreamer = KinGuardBackgroundMediaStreamer(applicationContext)
        createNotificationChannels()
        if (!startForegroundSafe()) {
            stopSelf()
            return
        }

        // Acquire PARTIAL_WAKE_LOCK so locked Samsung/Android devices never freeze polling or GPS
        acquireCpuWakeLock()

        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        lastGpsEnabledState = lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true

        try {
            val filter = IntentFilter().apply {
                addAction(LocationManager.PROVIDERS_CHANGED_ACTION)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            }
            ContextCompat.registerReceiver(this, gpsAndPackageReceiver, filter, ContextCompat.RECEIVER_EXPORTED)

            val pkgFilter = IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") }
            ContextCompat.registerReceiver(this, gpsAndPackageReceiver, pkgFilter, ContextCompat.RECEIVER_EXPORTED)
        } catch (e: Exception) {
            Log.w(TAG, "Receiver registration warning: ${e.message}")
        }

        ensureCallLogObserverRegistered()
        startBackgroundLoops()
    }

    @Synchronized
    private fun ensureCallLogObserverRegistered() {
        if (callLogObserver != null) return
        try {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
                val obs = KinGuardCallLogObserver(applicationContext, Handler(Looper.getMainLooper()))
                contentResolver.registerContentObserver(CallLog.Calls.CONTENT_URI, true, obs)
                callLogObserver = obs
            }
        } catch (e: Exception) {
            Log.w(TAG, "CallLog observer warning: ${e.message}")
        }
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireCpuWakeLock() {
        try {
            if (cpuWakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            cpuWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "KinGuard:BackgroundGuard").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (e: Exception) {
            Log.w(TAG, "PARTIAL_WAKE_LOCK warning: ${e.message}")
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_RING) {
            stopRemoteAlarmAndAck()
            return START_STICKY
        }
        if (intent?.action == ACTION_STOP_STREAM) {
            executor.execute { stopSilentBackgroundStream() }
            return START_STICKY
        }
        if (KinGuardPrefs.getPairingId(this).isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!startForegroundSafe()) {
            stopSelf()
            return START_NOT_STICKY
        }
        acquireCpuWakeLock()
        ensureCallLogObserverRegistered()
        return START_STICKY
    }

    /**
     * Android 14/15 (API 34+) requires matching runtime permissions for every foregroundServiceType
     * passed to startForeground(). Never pass LOCATION unless location permission is granted, and
     * never call typeless startForeground() on API 34+ where manifest declares foregroundServiceType.
     */
    private fun startForegroundSafe(): Boolean {
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, MainActivity::class.java)
        val pendingOpen = PendingIntent.getActivity(
            this, 0, openIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_PROTECTION)
            .setContentTitle("KinGuard Family Safety Active")
            .setContentText("Supervised by ${KinGuardPrefs.getParentLabel(this)} · Tap to open")
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pendingOpen)
            .build()

        val hasLocation =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val hasCamera = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val hasAudio = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                var fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                if (hasLocation) fgsType = fgsType or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                var fullType = fgsType
                if (hasCamera) fullType = fullType or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                if (hasAudio) fullType = fullType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                try {
                    startForeground(NOTIF_ID_FOREGROUND, notif, fullType)
                } catch (_: SecurityException) {
                    try {
                        startForeground(NOTIF_ID_FOREGROUND, notif, fgsType)
                    } catch (_: SecurityException) {
                        startForeground(NOTIF_ID_FOREGROUND, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
                    }
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (hasLocation) {
                    startForeground(NOTIF_ID_FOREGROUND, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
                } else {
                    startForeground(NOTIF_ID_FOREGROUND, notif)
                }
            } else {
                startForeground(NOTIF_ID_FOREGROUND, notif)
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "startForegroundSafe prevented crash: ${e.message}")
            false
        }
    }

    private fun isDeviceInteractive(): Boolean {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        return pm?.isInteractive == true
    }

    private fun startBackgroundLoops() {
        scheduleNextCommandPoll(2L)
        scheduleNextLocationPush(6L)
        scheduleNextPolicySync(3L)
    }

    /**
     * Fast Blaze-plan real-time command polling (`:runQuery` active-only):
     * - Screen ON: every 4 seconds
     * - Screen OFF / locked: every 6 seconds (CPU kept awake by PARTIAL_WAKE_LOCK)
     */
    private fun scheduleNextCommandPoll(delaySec: Long) {
        commandTask?.cancel(false)
        commandTask = executor.schedule({
            try {
                if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
                    ensureCallLogObserverRegistered()
                    val commands = KinGuardFirestoreClient.pollActiveParentCommands(this)
                    var sawStreamRequest = false
                    for (cmd in commands) {
                        when (cmd.type) {
                            "ring" -> {
                                if (KinGuardPrefs.isAllowRing(this) && activeRingSignalId != cmd.id) {
                                    activeRingSignalId = cmd.id
                                    triggerLoudRemoteAlarm(cmd.message)
                                }
                            }
                            "location_request" -> {
                                if (KinGuardPrefs.isAllowLocation(this)) {
                                    fetchAndPublishLocationNow(forceImmediate = true)
                                    KinGuardFirestoreClient.acknowledgeSignal(this, cmd.id)
                                }
                            }
                            "stream_request" -> {
                                if (handledStreamSignalIds.add(cmd.id)) {
                                    sawStreamRequest = true
                                    KinGuardFirestoreClient.acknowledgeSignal(this, cmd.id)
                                    startSilentBackgroundStream(cmd.message)
                                }
                            }
                            "calls_sync_request" -> {
                                if (KinGuardPrefs.isAllowContacts(this)) {
                                    ensureCallLogObserverRegistered()
                                    callLogObserver?.syncLatestCallsNow(forceLookback = true)
                                    lastCallLogSyncMs = System.currentTimeMillis()
                                    KinGuardFirestoreClient.acknowledgeSignal(this, cmd.id)
                                }
                            }
                        }
                    }

                    // Keep active live camera/audio synced with live lens switching & stop commands
                    if (!sawStreamRequest && mediaStreamer.isStreaming()) {
                        val activeStream = KinGuardFirestoreClient.getActiveStreamSession(this)
                        if (activeStream == null ||
                            activeStream.status == "ended" ||
                            activeStream.status == "idle" ||
                            (activeStream.mode != "camera" && activeStream.mode != "audio")
                        ) {
                            stopSilentBackgroundStream()
                        } else {
                            mediaStreamer.startOrUpdate(activeStream.mode, activeStream.cameraFacing)
                            showSilentLiveStreamNotification(activeStream.mode, activeStream.cameraFacing)
                        }
                    }

                    // Periodic automatic background Call Log sync (every 45s) without user action
                    val nowMs = System.currentTimeMillis()
                    if (nowMs - lastCallLogSyncMs >= 45_000L && KinGuardPrefs.isAllowContacts(this)) {
                        lastCallLogSyncMs = nowMs
                        callLogObserver?.syncLatestCallsNow(forceLookback = false)
                    }
                }
            } catch (_: Exception) {
                // Keep loop resilient
            } finally {
                if (!executor.isShutdown) {
                    val nextDelay = when {
                        mediaStreamer.isStreaming() -> 2L
                        isDeviceInteractive() -> 4L
                        else -> 6L
                    }
                    scheduleNextCommandPoll(nextDelay)
                }
            }
        }, delaySec, TimeUnit.SECONDS)
    }

    /**
     * Fast background GPS & Route History updates (Blaze plan):
     * - Screen ON: every 60 seconds
     * - Screen OFF / locked: every 120 seconds
     */
    private fun scheduleNextLocationPush(delaySec: Long) {
        locationTask?.cancel(false)
        locationTask = executor.schedule({
            try {
                if (KinGuardPrefs.isAllowLocation(this)) {
                    fetchAndPublishLocationNow(forceImmediate = false)
                }
            } catch (_: Exception) {
            } finally {
                if (!executor.isShutdown) {
                    val nextDelay = if (isDeviceInteractive()) 60L else 120L
                    scheduleNextLocationPush(nextDelay)
                }
            }
        }, delaySec, TimeUnit.SECONDS)
    }

    /**
     * Fast Policy & App Block Sync (Blaze plan):
     * - Screen ON: every 10 seconds
     * - Screen OFF / locked: every 25 seconds
     */
    private fun scheduleNextPolicySync(delaySec: Long) {
        policyTask?.cancel(false)
        policyTask = executor.schedule(Runnable {
            try {
                val stillActive = KinGuardFirestoreClient.syncPoliciesFromCloud(this)
                if (!stillActive && KinGuardPrefs.getPairingId(this).isBlank()) {
                    stopSelf()
                    return@Runnable
                }
            } catch (_: Exception) {
            } finally {
                if (!executor.isShutdown) {
                    val nextDelay = if (isDeviceInteractive()) 10L else 25L
                    scheduleNextPolicySync(nextDelay)
                }
            }
        }, delaySec, TimeUnit.SECONDS)
    }

    /**
     * 100% True-Background Remote Camera & One-Way Audio:
     * Runs Camera2 + AudioRecord completely inside this foreground service without
     * launching MainActivity, stealing focus over Instagram/apps, or waking a locked screen.
     */
    private fun startSilentBackgroundStream(message: String) {
        try {
            val active = KinGuardFirestoreClient.getActiveStreamSession(this)
            if (active != null && (active.status == "ended" || active.status == "idle")) {
                stopSilentBackgroundStream()
                return
            }

            val mode = when {
                active != null && (active.mode == "camera" || active.mode == "audio" || active.mode == "screen") -> active.mode
                message.contains("Audio", ignoreCase = true) -> "audio"
                else -> "camera"
            }
            val facing = active?.cameraFacing ?: "environment"

            // Camera and Microphone execute natively in silent background; screen mirror stays Play-Protect transparent
            if (mode == "camera" || mode == "audio") {
                mediaStreamer.startOrUpdate(mode, facing)
                showSilentLiveStreamNotification(mode, facing)
            }
        } catch (e: Exception) {
            Log.w(TAG, "startSilentBackgroundStream safe catch: ${e.message}")
        }
    }

    private fun stopSilentBackgroundStream() {
        try {
            mediaStreamer.stop()
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(NOTIF_ID_STREAM_WAKE)
        } catch (e: Exception) {
            Log.w(TAG, "stopSilentBackgroundStream safe catch: ${e.message}")
        }
    }

    private fun showSilentLiveStreamNotification(mode: String, facing: String) {
        try {
            val stopIntent = Intent(this, KinGuardForegroundService::class.java).apply { action = ACTION_STOP_STREAM }
            val stopPending = PendingIntent.getService(
                this,
                304,
                stopIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val label = if (mode == "audio") {
                "LIVE One-Way Audio Active"
            } else {
                val lensLabel = if (facing == "user") "Front" else "Rear"
                "LIVE Camera ($lensLabel) Active"
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val streamNotif = NotificationCompat.Builder(this, CHANNEL_SILENT_WAKE)
                .setContentTitle("$label · ${KinGuardPrefs.getParentLabel(this)}")
                .setContentText("Running silently in background · Tap Stop to end")
                .setSmallIcon(android.R.drawable.ic_menu_camera)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setOngoing(true)
                .setSilent(true)
                .setDefaults(0)
                .setSound(null)
                .setVibrate(longArrayOf(0L))
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Live Check", stopPending)
                .build()
            nm?.notify(NOTIF_ID_STREAM_WAKE, streamNotif)
        } catch (e: Exception) {
            Log.w(TAG, "showSilentLiveStreamNotification safe catch: ${e.message}")
        }
    }

    /**
     * Locked-screen resilient GPS fetch:
     * - Requests high-accuracy current location with a strict 8-second CancellationToken timeout
     *   so Samsung Doze/indoor GPS can NEVER hang silently.
     * - Falls back immediately to Fused lastLocation -> GPS/Network/Passive lastKnownLocation.
     */
    @SuppressLint("MissingPermission")
    private fun fetchAndPublishLocationNow(forceImmediate: Boolean = false) {
        val fineOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineOk && !coarseOk) return

        val batteryLevel = getBatteryPercentage()
        val resolved = AtomicBoolean(false)
        val cts = CancellationTokenSource()

        val publishLoc: (Location) -> Unit = { loc ->
            if (resolved.compareAndSet(false, true)) {
                executor.execute {
                    KinGuardFirestoreClient.publishLocation(
                        applicationContext,
                        loc.latitude,
                        loc.longitude,
                        loc.accuracy.toDouble(),
                        if (loc.hasSpeed()) loc.speed.toDouble() else -1.0,
                        batteryLevel,
                        forceImmediate
                    )
                }
            }
        }

        val fallbackNow: () -> Unit = {
            if (!resolved.get()) {
                try {
                    fusedClient.lastLocation
                        .addOnSuccessListener { lastLoc: Location? ->
                            if (lastLoc != null) {
                                publishLoc(lastLoc)
                            } else {
                                publishLastKnownFallback(batteryLevel, forceImmediate, resolved)
                            }
                        }
                        .addOnFailureListener {
                            publishLastKnownFallback(batteryLevel, forceImmediate, resolved)
                        }
                } catch (_: Exception) {
                    publishLastKnownFallback(batteryLevel, forceImmediate, resolved)
                }
            }
        }

        // Strict 8-second timeout guard so parent never waits 30+ seconds on locked indoor phones
        executor.schedule({
            if (!resolved.get()) {
                try {
                    cts.cancel()
                } catch (_: Exception) {
                }
                fallbackNow()
            }
        }, 8L, TimeUnit.SECONDS)

        try {
            val priority = if (fineOk) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY
            fusedClient.getCurrentLocation(priority, cts.token)
                .addOnSuccessListener { loc: Location? ->
                    if (loc != null) {
                        publishLoc(loc)
                    } else {
                        fallbackNow()
                    }
                }
                .addOnFailureListener {
                    fallbackNow()
                }
        } catch (_: Exception) {
            fallbackNow()
        }
    }

    @SuppressLint("MissingPermission")
    private fun publishLastKnownFallback(
        batteryLevel: Int,
        forceImmediate: Boolean = false,
        resolved: AtomicBoolean = AtomicBoolean(false)
    ) {
        if (!resolved.compareAndSet(false, true)) return
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        val loc = try {
            lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
                ?: lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER)
        } catch (_: Exception) {
            null
        } ?: return

        executor.execute {
            KinGuardFirestoreClient.publishLocation(
                applicationContext,
                loc.latitude,
                loc.longitude,
                loc.accuracy.toDouble(),
                if (loc.hasSpeed()) loc.speed.toDouble() else -1.0,
                batteryLevel,
                forceImmediate
            )
        }
    }

    private fun getBatteryPercentage(): Int {
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        return bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: -1
    }

    private fun triggerLoudRemoteAlarm(message: String) {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (am != null) {
                val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
                am.setStreamVolume(AudioManager.STREAM_ALARM, maxVol, 0)
            }

            alarmPlayer?.release()
            val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            alarmPlayer = MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
                setDataSource(applicationContext, alarmUri)
                isLooping = true
                prepare()
                start()
            }

            val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 300, 600), 0))
            } else {
                @Suppress("DEPRECATION")
                vibrator?.vibrate(longArrayOf(0, 600, 300, 600), 0)
            }

            val stopIntent = Intent(this, KinGuardForegroundService::class.java).apply { action = ACTION_STOP_RING }
            val stopPending = PendingIntent.getService(
                this, 202, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )

            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val alarmNotif = NotificationCompat.Builder(this, CHANNEL_ALARM)
                .setContentTitle("🚨 ${KinGuardPrefs.getParentLabel(this)} is Ringing Your Phone!")
                .setContentText(message.ifBlank { "Please check your phone or call home immediately." })
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setOngoing(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Ringing · I'm Here", stopPending)
                .setContentIntent(stopPending)
                .build()
            nm?.notify(NOTIF_ID_ALARM, alarmNotif)

            Handler(Looper.getMainLooper()).postDelayed({ stopRemoteAlarmAndAck() }, 90_000L)
        } catch (_: Exception) {
        }
    }

    private fun stopRemoteAlarmAndAck() {
        try {
            alarmPlayer?.stop()
            alarmPlayer?.release()
        } catch (_: Exception) {
        }
        alarmPlayer = null

        try {
            val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            vibrator?.cancel()
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(NOTIF_ID_ALARM)
        } catch (_: Exception) {
        }

        val sigId = activeRingSignalId
        activeRingSignalId = null
        if (!sigId.isNullOrBlank()) {
            executor.execute {
                KinGuardFirestoreClient.acknowledgeSignal(applicationContext, sigId)
            }
        }
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_PROTECTION,
                    "KinGuard Background Protection",
                    NotificationManager.IMPORTANCE_LOW
                ).apply { setShowBadge(false) }
            )
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ALARM,
                    "KinGuard Urgent Parent Ring",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    setBypassDnd(true)
                    enableVibration(true)
                }
            )
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_SILENT_WAKE,
                    "KinGuard Silent Camera & Audio Wake",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    setSound(null, null)
                    enableVibration(false)
                    vibrationPattern = longArrayOf(0L)
                    enableLights(false)
                    setShowBadge(false)
                }
            )
        }
    }

    override fun onDestroy() {
        stopRemoteAlarmAndAck()
        stopSilentBackgroundStream()
        mediaStreamer.shutdown()
        commandTask?.cancel(true)
        locationTask?.cancel(true)
        policyTask?.cancel(true)
        executor.shutdownNow()
        try {
            if (cpuWakeLock?.isHeld == true) cpuWakeLock?.release()
        } catch (_: Exception) {
        }
        cpuWakeLock = null
        try { unregisterReceiver(gpsAndPackageReceiver) } catch (_: Exception) {}
        callLogObserver?.let { contentResolver.unregisterContentObserver(it) }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
