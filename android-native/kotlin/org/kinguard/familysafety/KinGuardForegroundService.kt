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
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * 24/7 Persistent Android Foreground Service (START_STICKY):
 * - Runs continuously even when KinGuard is swiped closed or screen is OFF.
 * - Publishes high-accuracy GPS + compressed Route History every 2–5 minutes.
 * - Polls Parent commands every 10 seconds for Remote Ring (max volume ALARM stream
 *   even on Silent/DND/Locked Screen) and Instant Location fetch!
 * - Watches GPS toggle state & newly installed packages for instant Tamper & New-App alerts.
 * - Registers KinGuardCallLogObserver for automatic background call log syncing.
 */
class KinGuardForegroundService : Service() {

    companion object {
        const val CHANNEL_PROTECTION = "kinguard_protection_channel"
        const val CHANNEL_ALARM = "kinguard_remote_ring_channel"
        const val NOTIF_ID_FOREGROUND = 1001
        const val NOTIF_ID_ALARM = 1002
        const val ACTION_STOP_RING = "org.kinguard.familysafety.ACTION_STOP_RING"

        fun start(context: Context) {
            if (KinGuardPrefs.getPairingId(context).isBlank()) return
            val intent = Intent(context, KinGuardForegroundService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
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
        startForegroundSafe()

        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        lastGpsEnabledState = lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true

        val filter = IntentFilter().apply {
            addAction(LocationManager.PROVIDERS_CHANGED_ACTION)
        }
        ContextCompat.registerReceiver(this, gpsAndPackageReceiver, filter, ContextCompat.RECEIVER_EXPORTED)

        val pkgFilter = IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") }
        ContextCompat.registerReceiver(this, gpsAndPackageReceiver, pkgFilter, ContextCompat.RECEIVER_EXPORTED)

        // Register real-time CallLog observer if permission is granted
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
            callLogObserver = KinGuardCallLogObserver(applicationContext, Handler(Looper.getMainLooper()))
            contentResolver.registerContentObserver(CallLog.Calls.CONTENT_URI, true, callLogObserver!!)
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
        startForegroundSafe()
        return START_STICKY
    }

    private fun startForegroundSafe() {
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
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

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            }
            try {
                startForeground(NOTIF_ID_FOREGROUND, notif, types)
            } catch (_: Exception) {
                startForeground(NOTIF_ID_FOREGROUND, notif)
            }
        } else {
            startForeground(NOTIF_ID_FOREGROUND, notif)
        }
    }

    private fun startBackgroundLoops() {
        // 1. Poll Parent commands (Ring, Instant GPS, Stream Request) every 10 seconds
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
                            // Wake KinGuard activity smoothly if phone screen is awake so WebRTC auto-connects
                            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
                            if (pm?.isInteractive == true) {
                                val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                                }
                                if (launch != null) startActivity(launch)
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Keep loop resilient
            }
        }, 3, 10, TimeUnit.SECONDS)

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
                    "KinGuard Urgent Parent Ring",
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
