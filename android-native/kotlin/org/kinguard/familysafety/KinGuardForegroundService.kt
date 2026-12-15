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
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * 24/7 Persistent Android Foreground Service (START_STICKY):
 * - Android 14/15 crash-proof foreground service type selection (only claims LOCATION when granted).
 * - Runs continuously even when KinGuard is swiped closed or screen is OFF.
 * - Publishes high-accuracy GPS + compressed Route History every 3 minutes.
 * - Polls Parent commands every 6 seconds for:
 *   1. Loud Remote Ring (max volume ALARM stream even on Silent/DND/Locked Screen)
 *   2. Instant GPS Location fetch
 *   3. AirDroid-style Remote Camera & One-Way Audio auto-wake (wakes MainActivity over other apps
 *      or locked screens with visible LIVE safety banner — zero child approval taps needed!)
 * - Watches GPS toggle state & newly installed packages for instant Tamper & New-App alerts.
 * - Registers KinGuardCallLogObserver for automatic background call log syncing.
 */
class KinGuardForegroundService : Service() {

    companion object {
        private const val TAG = "KinGuardFGS"
        const val CHANNEL_PROTECTION = "kinguard_protection_channel"
        const val CHANNEL_ALARM = "kinguard_remote_ring_channel"
        const val NOTIF_ID_FOREGROUND = 1001
        const val NOTIF_ID_ALARM = 1002
        const val NOTIF_ID_STREAM_WAKE = 1003
        const val ACTION_STOP_RING = "org.kinguard.familysafety.ACTION_STOP_RING"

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
                // Never crash on Android 12+ ForegroundServiceStartNotAllowedException
                Log.w(TAG, "Safe foreground start catch: ${e.message}")
            }
        }
    }

    private val executor = Executors.newScheduledThreadPool(2)
    private var commandTask: ScheduledFuture<*>? = null
    private var locationTask: ScheduledFuture<*>? = null
    private var policyTask: ScheduledFuture<*>? = null

    private lateinit var fusedClient: FusedLocationProviderClient
    private var callLogObserver: KinGuardCallLogObserver? = null
    private var alarmPlayer: MediaPlayer? = null
    private var activeRingSignalId: String? = null
    private val handledStreamSignalIds = Collections.synchronizedSet(mutableSetOf<String>())
    private var lastGpsEnabledState: Boolean = true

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
        createNotificationChannels()
        if (!startForegroundSafe()) {
            stopSelf()
            return
        }

        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        lastGpsEnabledState = lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true

        try {
            val filter = IntentFilter().apply {
                addAction(LocationManager.PROVIDERS_CHANGED_ACTION)
            }
            ContextCompat.registerReceiver(this, gpsAndPackageReceiver, filter, ContextCompat.RECEIVER_EXPORTED)

            val pkgFilter = IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") }
            ContextCompat.registerReceiver(this, gpsAndPackageReceiver, pkgFilter, ContextCompat.RECEIVER_EXPORTED)
        } catch (e: Exception) {
            Log.w(TAG, "Receiver registration warning: ${e.message}")
        }

        // Register real-time CallLog observer if permission is granted
        try {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
                callLogObserver = KinGuardCallLogObserver(applicationContext, Handler(Looper.getMainLooper()))
                contentResolver.registerContentObserver(CallLog.Calls.CONTENT_URI, true, callLogObserver!!)
            }
        } catch (e: Exception) {
            Log.w(TAG, "CallLog observer warning: ${e.message}")
        }

        startBackgroundLoops()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_RING) {
            stopRemoteAlarmAndAck()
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
        return START_STICKY
    }

    /**
     * Android 14/15 (API 34+) requires matching runtime permissions for every foregroundServiceType
     * passed to startForeground(). Never pass LOCATION unless location permission is granted, and
     * never call typeless startForeground() on API 34+ where manifest declares location|dataSync.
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

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val fgsType = if (hasLocation) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                }
                try {
                    startForeground(NOTIF_ID_FOREGROUND, notif, fgsType)
                } catch (_: SecurityException) {
                    // Fallback strictly to DATA_SYNC if location foreground permission was revoked mid-flight
                    startForeground(NOTIF_ID_FOREGROUND, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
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

    private fun startBackgroundLoops() {
        // 1. Poll Parent commands (Ring, Instant GPS, Remote Camera / Audio Auto-Wake) every 6 seconds
        commandTask?.cancel(false)
        commandTask = executor.scheduleWithFixedDelay({
            try {
                if (KinGuardPrefs.getPairingId(this).isBlank()) return@scheduleWithFixedDelay
                val commands = KinGuardFirestoreClient.pollActiveParentCommands(this)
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
                                fetchAndPublishLocationNow()
                                KinGuardFirestoreClient.acknowledgeSignal(this, cmd.id)
                            }
                        }
                        "stream_request" -> {
                            if (handledStreamSignalIds.add(cmd.id)) {
                                // Acknowledge immediately so we wake cleanly once per Parent request
                                KinGuardFirestoreClient.acknowledgeSignal(this, cmd.id)
                                wakeForAutoLiveStream(cmd.message)
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Keep loop resilient
            }
        }, 2, 6, TimeUnit.SECONDS)

        // 2. Live GPS & Route History breadcrumb every 3 minutes
        locationTask?.cancel(false)
        locationTask = executor.scheduleWithFixedDelay({
            try {
                if (KinGuardPrefs.isAllowLocation(this)) {
                    fetchAndPublishLocationNow()
                }
            } catch (_: Exception) {
            }
        }, 5, 180, TimeUnit.SECONDS)

        // 3. Sync Lock/Downtime/Hidden App policies every 25 seconds
        policyTask?.cancel(false)
        policyTask = executor.scheduleWithFixedDelay({
            try {
                val stillActive = KinGuardFirestoreClient.syncPoliciesFromCloud(this)
                if (!stillActive && KinGuardPrefs.getPairingId(this).isBlank()) {
                    stopSelf()
                }
            } catch (_: Exception) {
            }
        }, 2, 25, TimeUnit.SECONDS)
    }

    /**
     * AirDroid-style Remote Camera & One-Way Audio auto-wake:
     * Wakes KinGuard over Instagram/YouTube or a locked screen using Display Over Other Apps
     * (`SYSTEM_ALERT_WINDOW`) + Full-Screen Safety Intent so WebRTC auto-connects with
     * one-time Camera/Mic permission and visible Play Protect LIVE indicator — zero child taps!
     */
    @Suppress("DEPRECATION")
    private fun wakeForAutoLiveStream(message: String) {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            if (pm != null && !pm.isInteractive) {
                try {
                    val wl = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
                        "KinGuard:LiveStreamWake"
                    )
                    wl.acquire(10_000L)
                } catch (_: Exception) {
                }
            }

            val wakeIntent = Intent(this, MainActivity::class.java).apply {
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                )
                putExtra(MainActivity.EXTRA_AUTO_STREAM, true)
            }

            val canDrawOverlays = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this)
            if (canDrawOverlays) {
                try {
                    startActivity(wakeIntent)
                } catch (e: Exception) {
                    Log.w(TAG, "Direct wake startActivity warning: ${e.message}")
                }
            }

            // Always also post a high-priority fullScreenIntent safety notification as backup wake
            // (handles locked screens & OEMs like Xiaomi/Vivo/Oppo/Samsung)
            val fullScreenPending = PendingIntent.getActivity(
                this,
                303,
                wakeIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val streamNotif = NotificationCompat.Builder(this, CHANNEL_ALARM)
                .setContentTitle("LIVE Safety Check · ${KinGuardPrefs.getParentLabel(this)}")
                .setContentText(message.ifBlank { "Connecting Remote Camera / Audio automatically…" })
                .setSmallIcon(android.R.drawable.ic_menu_camera)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setAutoCancel(true)
                .setFullScreenIntent(fullScreenPending, true)
                .setContentIntent(fullScreenPending)
                .build()
            nm?.notify(NOTIF_ID_STREAM_WAKE, streamNotif)

            // Auto-clear wake notification banner after 15 seconds once MainActivity is live
            Handler(Looper.getMainLooper()).postDelayed({
                try {
                    nm?.cancel(NOTIF_ID_STREAM_WAKE)
                } catch (_: Exception) {
                }
            }, 15_000L)
        } catch (e: Exception) {
            Log.w(TAG, "wakeForAutoLiveStream safe catch: ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    private fun fetchAndPublishLocationNow() {
        val fineOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineOk && !coarseOk) return

        val batteryLevel = getBatteryPercentage()
        try {
            fusedClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener { loc: Location? ->
                    if (loc != null) {
                        executor.execute {
                            KinGuardFirestoreClient.publishLocation(
                                applicationContext,
                                loc.latitude,
                                loc.longitude,
                                loc.accuracy.toDouble(),
                                if (loc.hasSpeed()) loc.speed.toDouble() else -1.0,
                                batteryLevel
                            )
                        }
                    } else {
                        publishLastKnownFallback(batteryLevel)
                    }
                }
                .addOnFailureListener {
                    publishLastKnownFallback(batteryLevel)
                }
        } catch (_: Exception) {
            publishLastKnownFallback(batteryLevel)
        }
    }

    @SuppressLint("MissingPermission")
    private fun publishLastKnownFallback(batteryLevel: Int) {
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        val loc = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
            ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            ?: return
        executor.execute {
            KinGuardFirestoreClient.publishLocation(
                applicationContext,
                loc.latitude,
                loc.longitude,
                loc.accuracy.toDouble(),
                if (loc.hasSpeed()) loc.speed.toDouble() else -1.0,
                batteryLevel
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

            // Vibrate even on Silent mode
            val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 600, 300, 600), 0))
            } else {
                @Suppress("DEPRECATION")
                vibrator?.vibrate(longArrayOf(0, 600, 300, 600), 0)
            }

            // High-priority full-screen Alarm notification with 1-tap Stop button
            val stopIntent = Intent(this, KinGuardForegroundService::class.java).apply { action = ACTION_STOP_RING }
            val stopPending = PendingIntent.getService(
                this, 202, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )

            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
            nm.notify(NOTIF_ID_ALARM, alarmNotif)

            // Auto-silence after 90 seconds to prevent infinite battery drain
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
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(NOTIF_ID_ALARM)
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
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
                    "KinGuard Urgent Parent Ring & Safety Wake",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    setBypassDnd(true)
                    enableVibration(true)
                }
            )
        }
    }

    override fun onDestroy() {
        stopRemoteAlarmAndAck()
        commandTask?.cancel(true)
        locationTask?.cancel(true)
        policyTask?.cancel(true)
        executor.shutdownNow()
        try { unregisterReceiver(gpsAndPackageReceiver) } catch (_: Exception) {}
        callLogObserver?.let { contentResolver.unregisterContentObserver(it) }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
