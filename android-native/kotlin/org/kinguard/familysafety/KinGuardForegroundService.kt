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
import android.location.LocationListener
import android.location.LocationManager
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.wifi.WifiManager
import android.os.*
import android.provider.CallLog
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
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
 * - Survives app close, swipe-from-recents (`onTaskRemoved`), Doze (`AlarmManager.setAndAllowWhileIdle`
 *   keepalive watchdog + `PARTIAL_WAKE_LOCK`), and device reboots.
 * - Hybrid Background Location Engine:
 *   - Continuous FusedLocationProviderClient updates on dedicated background Looper (`PRIORITY_BALANCED_POWER_ACCURACY`)
 *   - High-accuracy parallel `getCurrentLocation` + `LocationManager` (GPS + Network + Passive) + `WifiLock`
 *     when Parent requests instant coordinates (`location_request`) or on periodic 45s/90s cycles.
 * - Direct `streams/active` & `:runQuery` command polling every 2–5s so Camera, Audio, Location,
 *   and Remote Ring connect seamlessly even when locked or closed.
 * - 100% SILENT Remote Camera & One-Way Audio (`CHANNEL_SILENT_WAKE`, zero sound/vibration/screen wake).
 * - Full API 30–35 foreground service type elevation (`LOCATION | CAMERA | MICROPHONE | DATA_SYNC`).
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
        const val ACTION_KEEPALIVE_ALARM = "org.kinguard.familysafety.ACTION_KEEPALIVE_ALARM"
        const val ACTION_WAKE_SYNC = "org.kinguard.familysafety.ACTION_WAKE_SYNC"
        const val ACTION_FORCE_LOC_SYNC = "org.kinguard.familysafety.ACTION_FORCE_LOC_SYNC"
        const val ACTION_REFRESH_FGS_TYPES = "org.kinguard.familysafety.ACTION_REFRESH_FGS_TYPES"
        const val RING_DURATION_MS = 10_000L
        const val RING_GAP_MS = 10_000L

        fun start(
            context: Context,
            wakeSync: Boolean = false,
            customAction: String? = null
        ) {
            if (KinGuardPrefs.getPairingId(context).isBlank()) return
            try {
                val intent = Intent(context, KinGuardForegroundService::class.java).apply {
                    if (!customAction.isNullOrBlank()) {
                        action = customAction
                    } else if (wakeSync) {
                        action = ACTION_WAKE_SYNC
                    }
                }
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

    private val executor = Executors.newScheduledThreadPool(4)
    private var commandTask: ScheduledFuture<*>? = null
    private var locationTask: ScheduledFuture<*>? = null
    private var policyTask: ScheduledFuture<*>? = null

    private lateinit var fusedClient: FusedLocationProviderClient
    private lateinit var mediaStreamer: KinGuardBackgroundMediaStreamer
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private var callLogObserver: KinGuardCallLogObserver? = null
    private var alarmPlayer: MediaPlayer? = null
    @Volatile
    private var activeRingSignalId: String? = null
    @Volatile
    private var lastRingEndedAtMs: Long = 0L
    private val ringHandler = Handler(Looper.getMainLooper())
    private val stopRingRunnable = Runnable { stopRemoteAlarmAndAck() }
    private val handledStreamSignalIds = Collections.synchronizedSet(mutableSetOf<String>())
    private var lastGpsEnabledState: Boolean = true
    private var lastCallLogSyncMs: Long = 0L

    private var locThread: HandlerThread? = null
    private var locHandler: Handler? = null
    @Volatile
    private var continuousLocationActive: Boolean = false
    @Volatile
    private var latestFix: Location? = null
    private val commandPollInFlight = AtomicBoolean(false)

    private val continuousLocCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val loc = result.lastLocation ?: return
            latestFix = loc
            KinGuardPrefs.saveLastKnownLocation(applicationContext, loc.latitude, loc.longitude)
            if (KinGuardPrefs.isAllowLocation(applicationContext) && !executor.isShutdown) {
                val battery = getBatteryPercentage()
                executor.execute {
                    KinGuardFirestoreClient.publishLocation(
                        applicationContext,
                        loc.latitude,
                        loc.longitude,
                        loc.accuracy.toDouble(),
                        if (loc.hasSpeed()) loc.speed.toDouble() else -1.0,
                        battery,
                        forceImmediate = false
                    )
                }
            }
        }
    }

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
                    if (gpsOn) {
                        ensureContinuousLocationUpdates()
                    }
                }
                Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> {
                    if (!executor.isShutdown) {
                        ensureContinuousLocationUpdates()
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
        mediaStreamer = KinGuardBackgroundMediaStreamer(applicationContext) {
            // Re-elevate FGS microphone/camera capabilities & retry on OS restriction
            Handler(Looper.getMainLooper()).post {
                startForegroundSafe()
            }
        }
        createNotificationChannels()
        if (!startForegroundSafe()) {
            stopSelf()
            return
        }

        acquireCpuWakeLock()
        locThread = HandlerThread("KinGuardLocBg").apply { start() }
        locHandler = Handler(locThread!!.looper)

        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        lastGpsEnabledState = lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true ||
            lm?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true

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
        ensureContinuousLocationUpdates()
        scheduleWatchdogAlarm(90_000L)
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

    @SuppressLint("MissingPermission")
    @Synchronized
    private fun ensureContinuousLocationUpdates() {
        if (continuousLocationActive) return
        if (!KinGuardPrefs.isAllowLocation(this)) return
        val fineOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineOk && !coarseOk) return
        val looper = locThread?.looper ?: Looper.getMainLooper()

        try {
            val req = LocationRequest.Builder(
                if (fineOk) Priority.PRIORITY_BALANCED_POWER_ACCURACY else Priority.PRIORITY_LOW_POWER,
                30_000L
            )
                .setMinUpdateIntervalMillis(15_000L)
                .setMaxUpdateDelayMillis(60_000L)
                .setWaitForAccurateLocation(false)
                .build()
            fusedClient.requestLocationUpdates(req, continuousLocCallback, looper)
            continuousLocationActive = true
        } catch (e: Exception) {
            Log.w(TAG, "Continuous location registration warning: ${e.message}")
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

    /**
     * Schedules a Doze-piercing wakeup alarm via AlarmManager.setAndAllowWhileIdle
     * so Xiaomi/Samsung/OnePlus/Realme deep sleep cannot silence KinGuard overnight.
     */
    private fun scheduleWatchdogAlarm(delayMs: Long) {
        if (KinGuardPrefs.getPairingId(this).isBlank()) return
        try {
            val am = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(this, KinGuardBootReceiver::class.java).apply {
                action = ACTION_KEEPALIVE_ALARM
            }
            val pi = PendingIntent.getBroadcast(
                this,
                7001,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val triggerAt = SystemClock.elapsedRealtime() + delayMs
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            } else {
                am.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Watchdog alarm schedule warning: ${e.message}")
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // When user swipes app from Recents, immediately schedule self-revival so 24/7 protection continues
        if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
            scheduleWatchdogAlarm(1_000L)
            start(applicationContext, wakeSync = true)
        }
        super.onTaskRemoved(rootIntent)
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
        ensureContinuousLocationUpdates()
        scheduleWatchdogAlarm(90_000L)

        when (intent?.action) {
            ACTION_WAKE_SYNC, ACTION_KEEPALIVE_ALARM -> {
                if (!executor.isShutdown) {
                    executor.execute { runCommandPollCycle() }
                    executor.execute {
                        if (KinGuardPrefs.isAllowLocation(this)) {
                            fetchAndPublishLocationNow(forceImmediate = false)
                        }
                    }
                }
            }
            ACTION_FORCE_LOC_SYNC -> {
                if (!executor.isShutdown && KinGuardPrefs.isAllowLocation(this)) {
                    executor.execute { fetchAndPublishLocationNow(forceImmediate = true) }
                }
            }
            ACTION_REFRESH_FGS_TYPES -> {
                if (!executor.isShutdown) {
                    executor.execute { runCommandPollCycle() }
                }
            }
        }
        return START_STICKY
    }

    /**
     * Dynamically grants all eligible Foreground Service Types across Android 10–15 (API 29–35+):
     * - API 30+ includes LOCATION, CAMERA, MICROPHONE, and DATA_SYNC when runtime permissions allow.
     * - Falls back cleanly if a restricted background launch prevents adding CAMERA/MICROPHONE yet.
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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                var baseType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                if (hasLocation) baseType = baseType or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                var fullType = baseType
                if (hasCamera) fullType = fullType or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                if (hasAudio) fullType = fullType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                try {
                    startForeground(NOTIF_ID_FOREGROUND, notif, fullType)
                } catch (_: SecurityException) {
                    try {
                        startForeground(NOTIF_ID_FOREGROUND, notif, baseType)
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
        scheduleNextCommandPoll(1L)
        scheduleNextLocationPush(4L)
        scheduleNextPolicySync(3L)
    }

    private fun runCommandPollCycle() {
        if (!commandPollInFlight.compareAndSet(false, true)) return
        try {
            if (KinGuardPrefs.getPairingId(this).isBlank()) return
            ensureCallLogObserverRegistered()
            ensureContinuousLocationUpdates()

            val commands = KinGuardFirestoreClient.pollActiveParentCommands(this)
            val ringCmds = mutableListOf<KinGuardFirestoreClient.ActiveCommand>()
            val locCmdIds = mutableListOf<String>()
            val streamCmdIds = mutableListOf<String>()
            val callSyncIds = mutableListOf<String>()
            var latestStreamMessage = ""

            for (cmd in commands) {
                when (cmd.type) {
                    "ring" -> {
                        ringCmds.add(cmd)
                    }
                    "location_request" -> {
                        locCmdIds.add(cmd.id)
                    }
                    "stream_request" -> {
                        streamCmdIds.add(cmd.id)
                        if (latestStreamMessage.isBlank()) {
                            latestStreamMessage = cmd.message
                        }
                    }
                    "calls_sync_request" -> {
                        callSyncIds.add(cmd.id)
                    }
                }
            }

            if (ringCmds.isNotEmpty()) {
                val newestRing = ringCmds.first()
                // Always collapse and acknowledge older duplicate ring signals so rings never queue up endlessly
                for (extra in ringCmds.drop(1)) {
                    KinGuardFirestoreClient.acknowledgeSignal(this, extra.id)
                }
                val nowRingMs = System.currentTimeMillis()
                val inRingOrGap = activeRingSignalId != null ||
                    (lastRingEndedAtMs > 0L && nowRingMs - lastRingEndedAtMs < RING_GAP_MS)
                if (!KinGuardPrefs.isAllowRing(this) || inRingOrGap) {
                    if (activeRingSignalId != newestRing.id) {
                        KinGuardFirestoreClient.acknowledgeSignal(this, newestRing.id)
                    }
                } else {
                    activeRingSignalId = newestRing.id
                    ringHandler.post { triggerLoudRemoteAlarm(newestRing.message) }
                }
            }

            if (locCmdIds.isNotEmpty() && KinGuardPrefs.isAllowLocation(this)) {
                fetchAndPublishLocationNow(forceImmediate = true) {
                    executor.execute {
                        for (id in locCmdIds) {
                            KinGuardFirestoreClient.acknowledgeSignal(this, id)
                        }
                    }
                }
            }

            var handledViaSignal = false
            if (streamCmdIds.isNotEmpty()) {
                val unseen = streamCmdIds.filter { handledStreamSignalIds.add(it) }
                for (id in streamCmdIds) {
                    KinGuardFirestoreClient.acknowledgeSignal(this, id)
                }
                if (unseen.isNotEmpty()) {
                    handledViaSignal = true
                    startSilentBackgroundStream(latestStreamMessage)
                }
            }

            if (callSyncIds.isNotEmpty() && KinGuardPrefs.isAllowContacts(this)) {
                ensureCallLogObserverRegistered()
                callLogObserver?.syncLatestCallsNow(forceLookback = true)
                lastCallLogSyncMs = System.currentTimeMillis()
                for (id in callSyncIds) {
                    KinGuardFirestoreClient.acknowledgeSignal(this, id)
                }
            }

            // Always inspect streams/active directly on every tick so even if signal lags,
            // Remote Camera / One-Way Audio and Rear <-> Front switch connect immediately!
            if (!handledViaSignal) {
                val activeStream = KinGuardFirestoreClient.getActiveStreamSession(this)
                if (activeStream != null) {
                    val isMediaMode = activeStream.mode == "camera" || activeStream.mode == "audio"
                    val isWantsStart = activeStream.status == "requested" ||
                        activeStream.status == "connecting" ||
                        (activeStream.status == "live" && isMediaMode)

                    if (isMediaMode && isWantsStart) {
                        if (!mediaStreamer.isStreaming() ||
                            mediaStreamer.getCurrentMode() != activeStream.mode ||
                            mediaStreamer.getCurrentFacing() != activeStream.cameraFacing
                        ) {
                            Handler(Looper.getMainLooper()).post { startForegroundSafe() }
                            mediaStreamer.startOrUpdate(activeStream.mode, activeStream.cameraFacing)
                            showSilentLiveStreamNotification(activeStream.mode, activeStream.cameraFacing)
                        }
                    } else if (mediaStreamer.isStreaming() &&
                        (activeStream.status == "ended" || activeStream.status == "idle" || !isMediaMode)
                    ) {
                        stopSilentBackgroundStream()
                    }
                }
            }

            // Periodic automatic background Call Log sync (every 45s) without user action
            val nowMs = System.currentTimeMillis()
            if (nowMs - lastCallLogSyncMs >= 45_000L && KinGuardPrefs.isAllowContacts(this)) {
                lastCallLogSyncMs = nowMs
                callLogObserver?.syncLatestCallsNow(forceLookback = false)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Command poll cycle safe catch: ${e.message}")
        } finally {
            commandPollInFlight.set(false)
        }
    }

    /**
     * Fast real-time command polling:
     * - While Camera/Audio streaming: every 2 seconds
     * - Screen ON: every 3 seconds
     * - Screen OFF / locked: every 5 seconds
     */
    private fun scheduleNextCommandPoll(delaySec: Long) {
        commandTask?.cancel(false)
        commandTask = executor.schedule(Runnable {
            try {
                runCommandPollCycle()
            } finally {
                if (!executor.isShutdown) {
                    val nextDelay = when {
                        mediaStreamer.isStreaming() -> 2L
                        isDeviceInteractive() -> 3L
                        else -> 5L
                    }
                    scheduleNextCommandPoll(nextDelay)
                }
            }
        }, delaySec, TimeUnit.SECONDS)
    }

    /**
     * Background GPS & Route History updates:
     * - Screen ON: every 45 seconds
     * - Screen OFF / locked: every 90 seconds
     */
    private fun scheduleNextLocationPush(delaySec: Long) {
        locationTask?.cancel(false)
        locationTask = executor.schedule(Runnable {
            try {
                if (KinGuardPrefs.isAllowLocation(this)) {
                    fetchAndPublishLocationNow(forceImmediate = false)
                }
            } catch (_: Exception) {
            } finally {
                if (!executor.isShutdown) {
                    val nextDelay = if (isDeviceInteractive()) 45L else 90L
                    scheduleNextLocationPush(nextDelay)
                }
            }
        }, delaySec, TimeUnit.SECONDS)
    }

    /**
     * Policy & App Block Sync:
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

            if (mode == "camera" || mode == "audio") {
                Handler(Looper.getMainLooper()).post { startForegroundSafe() }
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
     * Locked-screen & Indoor Resilient Location Pipeline:
     * 1) Acquires brief WifiLock during immediate fetch so indoor Wi-Fi location works while screen off.
     * 2) Races FusedLocationProviderClient.getCurrentLocation(CurrentLocationRequest) + LocationManager active updates.
     * 3) Strict 6-second timeout fallback -> continuous latestFix -> fusedClient.lastLocation ->
     *    freshest of LocationManager(GPS, NETWORK, PASSIVE) -> KinGuardPrefs cached coords.
     */
    @SuppressLint("MissingPermission")
    private fun fetchAndPublishLocationNow(
        forceImmediate: Boolean = false,
        onDelivered: (() -> Unit)? = null
    ) {
        val fineOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineOk && !coarseOk) return

        ensureContinuousLocationUpdates()

        val batteryLevel = getBatteryPercentage()
        val resolved = AtomicBoolean(false)
        val cts = CancellationTokenSource()
        val wifiLock = acquireTemporaryWifiLock(forceImmediate)

        val releaseLock = {
            try {
                if (wifiLock?.isHeld == true) wifiLock.release()
            } catch (_: Exception) {
            }
        }

        val publishCoords: (Double, Double, Double, Double) -> Unit = { lat, lng, acc, speed ->
            if (resolved.compareAndSet(false, true)) {
                releaseLock()
                if (!executor.isShutdown) {
                    executor.execute {
                        val ok = KinGuardFirestoreClient.publishLocation(
                            applicationContext,
                            lat,
                            lng,
                            acc,
                            speed,
                            batteryLevel,
                            forceImmediate
                        )
                        if (ok || !forceImmediate) {
                            onDelivered?.invoke()
                        }
                    }
                }
            }
        }

        val publishLocObj: (Location) -> Unit = { loc ->
            latestFix = loc
            publishCoords(
                loc.latitude,
                loc.longitude,
                loc.accuracy.toDouble(),
                if (loc.hasSpeed()) loc.speed.toDouble() else -1.0
            )
        }

        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        var oneShotListener: LocationListener? = null
        val removeOneShot = {
            val l = oneShotListener
            if (l != null && lm != null) {
                try {
                    lm.removeUpdates(l)
                } catch (_: Exception) {
                }
                oneShotListener = null
            }
        }

        val fallbackNow: () -> Unit = {
            removeOneShot()
            if (!resolved.get()) {
                try {
                    fusedClient.lastLocation
                        .addOnSuccessListener { lastLoc: Location? ->
                            val best = chooseBestLocation(lastLoc, latestFix, queryLastKnownSystemLocation(lm))
                            if (best != null) {
                                publishLocObj(best)
                            } else {
                                val cached = KinGuardPrefs.getLastKnownLocation(applicationContext)
                                if (cached != null) {
                                    publishCoords(cached.first, cached.second, 35.0, -1.0)
                                } else {
                                    releaseLock()
                                }
                            }
                        }
                        .addOnFailureListener {
                            val best = chooseBestLocation(latestFix, queryLastKnownSystemLocation(lm))
                            if (best != null) {
                                publishLocObj(best)
                            } else {
                                val cached = KinGuardPrefs.getLastKnownLocation(applicationContext)
                                if (cached != null) {
                                    publishCoords(cached.first, cached.second, 35.0, -1.0)
                                } else {
                                    releaseLock()
                                }
                            }
                        }
                } catch (_: Exception) {
                    val best = chooseBestLocation(latestFix, queryLastKnownSystemLocation(lm))
                    if (best != null) {
                        publishLocObj(best)
                    } else {
                        val cached = KinGuardPrefs.getLastKnownLocation(applicationContext)
                        if (cached != null) {
                            publishCoords(cached.first, cached.second, 35.0, -1.0)
                        } else {
                            releaseLock()
                        }
                    }
                }
            }
        }

        // Strict 6-second race deadline so locked indoor phones never stay stuck on "Fetching..."
        if (!executor.isShutdown) {
            executor.schedule(Runnable {
                if (!resolved.get()) {
                    try {
                        cts.cancel()
                    } catch (_: Exception) {
                    }
                    fallbackNow()
                }
            }, 6L, TimeUnit.SECONDS)
        }

        // Race 1: Parallel LocationManager GPS/Network single fix on background looper
        try {
            val looper = locThread?.looper ?: Looper.getMainLooper()
            val listener = object : LocationListener {
                override fun onLocationChanged(loc: Location) {
                    if (!resolved.get()) {
                        removeOneShot()
                        publishLocObj(loc)
                    }
                }
            }
            oneShotListener = listener
            if (lm != null && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0L, 0f, listener, looper)
            }
            if (fineOk && lm != null && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, listener, looper)
            }
        } catch (_: Exception) {
        }

        // Race 2: Play Services FusedLocationProvider getCurrentLocation
        try {
            val priority = if (fineOk) Priority.PRIORITY_HIGH_ACCURACY else Priority.PRIORITY_BALANCED_POWER_ACCURACY
            val req = CurrentLocationRequest.Builder()
                .setPriority(priority)
                .setMaxUpdateAgeMillis(if (forceImmediate) 15_000L else 45_000L)
                .setDurationMillis(5_500L)
                .build()

            fusedClient.getCurrentLocation(req, cts.token)
                .addOnSuccessListener { loc: Location? ->
                    removeOneShot()
                    if (loc != null) {
                        publishLocObj(loc)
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
    private fun queryLastKnownSystemLocation(lm: LocationManager?): Location? {
        if (lm == null) return null
        val candidates = listOfNotNull(
            try { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) } catch (_: Exception) { null },
            try { lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { null },
            try { lm.getLastKnownLocation(LocationManager.PASSIVE_PROVIDER) } catch (_: Exception) { null }
        )
        return candidates.maxByOrNull { it.time }
    }

    private fun chooseBestLocation(vararg locations: Location?): Location? {
        return locations.filterNotNull().maxByOrNull { it.time }
    }

    @Suppress("DEPRECATION")
    private fun acquireTemporaryWifiLock(active: Boolean): WifiManager.WifiLock? {
        if (!active) return null
        return try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
            val lock = wm.createWifiLock(WifiManager.WIFI_MODE_SCAN_ONLY, "KinGuard:WifiLoc")
            lock.setReferenceCounted(false)
            lock.acquire()
            lock
        } catch (_: Exception) {
            null
        }
    }

    private fun getBatteryPercentage(): Int {
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        return bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: -1
    }

    private fun triggerLoudRemoteAlarm(message: String) {
        try {
            ringHandler.removeCallbacks(stopRingRunnable)
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (am != null) {
                val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
                am.setStreamVolume(AudioManager.STREAM_ALARM, maxVol, 0)
            }

            try {
                alarmPlayer?.stop()
            } catch (_: Exception) {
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
                .setContentText(message.ifBlank { "10-second family safety ring · Tap to stop early." })
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setOngoing(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Ringing · I'm Here", stopPending)
                .setContentIntent(stopPending)
                .build()
            nm?.notify(NOTIF_ID_ALARM, alarmNotif)

            // Ring for exactly 10 seconds per ring command, then enforce 10s gap before next ring
            ringHandler.postDelayed(stopRingRunnable, RING_DURATION_MS)
        } catch (_: Exception) {
        }
    }

    private fun stopRemoteAlarmAndAck() {
        ringHandler.removeCallbacks(stopRingRunnable)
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

        lastRingEndedAtMs = System.currentTimeMillis()
        val sigId = activeRingSignalId
        activeRingSignalId = null
        if (!sigId.isNullOrBlank() && !executor.isShutdown) {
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
                    NotificationManager.IMPORTANCE_LOW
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
        if (continuousLocationActive) {
            try {
                fusedClient.removeLocationUpdates(continuousLocCallback)
            } catch (_: Exception) {
            }
            continuousLocationActive = false
        }
        try {
            locThread?.quitSafely()
        } catch (_: Exception) {
        }
        locThread = null
        locHandler = null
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
