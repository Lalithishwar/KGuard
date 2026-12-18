package org.kinguard.familysafety

import android.Manifest
import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.ContactsContract
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native Android WebView bridge exposed to JavaScript as `window.KinGuardNative`.
 * Connects the React/Vite UI to 24/7 native Kotlin background services, OS permissions,
 * Device Admin uninstall lock, Call Logs, Contacts, and Accessibility App Blocker.
 */
class KinGuardNativeBridge(private val activity: MainActivity) {

    private val ctx: Context = activity.applicationContext

    @JavascriptInterface
    fun isNativeAndroid(): Boolean = true

    /**
     * Starts 100% Native In-App Google Sign-In (`GoogleSignInClient` account sheet) first.
     * Falls back seamlessly to an In-App Chrome Custom Tab only if SHA-1 isn't registered yet.
     */
    @JavascriptInterface
    fun startNativeGoogleSignIn(authBridgeUrl: String): Boolean {
        return try {
            val targetUrl = authBridgeUrl.trim().ifBlank { "https://kingrd.ai.studio/?apkAuth=1" }
            activity.runOnUiThread { activity.launchNativeGoogleSignIn(targetUrl) }
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Consumes any pending Google OAuth credential returned via `kinguard://auth#...` deep link.
     */
    @JavascriptInterface
    fun consumePendingAuthJson(): String {
        val payload = MainActivity.pendingAuthPayloadJson ?: ""
        MainActivity.pendingAuthPayloadJson = null
        return payload
    }

    /**
     * Returns true once if MainActivity was woken by a Remote Camera / One-Way Audio request
     * (prevents cold-start race conditions on locked screens).
     */
    @JavascriptInterface
    fun consumePendingAutoStreamWake(): Boolean {
        val hadPending = MainActivity.pendingAutoStreamWake
        MainActivity.pendingAutoStreamWake = false
        return hadPending
    }

    /**
     * Persists the active Child pairing session, Firebase ID/refresh tokens, OS policies,
     * and known contact phone digits into KinGuardPrefs, then starts KinGuardForegroundService.
     */
    @JavascriptInterface
    fun syncAuthSession(payloadJson: String): Boolean {
        return try {
            val json = JSONObject(payloadJson)
            val pairingId = json.optString("pairingId", "").trim()
            val childUid = json.optString("childUid", "").trim()
            if (pairingId.isBlank() || childUid.isBlank()) return false

            KinGuardPrefs.saveAuthAndSession(
                context = ctx,
                pairingId = pairingId,
                childUid = childUid,
                parentLabel = json.optString("parentLabel", "Parent"),
                childLabel = json.optString("childLabel", "Child Android"),
                idToken = json.optString("idToken", ""),
                refreshToken = json.optString("refreshToken", ""),
                allowLocation = json.optBoolean("allowLocation", true),
                allowRing = json.optBoolean("allowRing", true),
                allowContacts = json.optBoolean("allowContacts", true),
                allowMessages = json.optBoolean("allowMessages", true),
                allowAppUsage = json.optBoolean("allowAppUsage", true),
                tamperLockEnabled = json.optBoolean("tamperLockEnabled", false),
                uninstallLockRequired = json.optBoolean("uninstallLockRequired", false),
                guardianPinHash = json.optString("guardianPinHash", ""),
                instantLockUntilMs = json.optLong("instantLockUntilMs", 0L),
                bedtimeStart = json.optString("bedtimeStart", ""),
                bedtimeEnd = json.optString("bedtimeEnd", ""),
                dailyScreenLimitMinutes = json.optInt("dailyScreenLimitMinutes", 0)
            )

            val blockedArr = json.optJSONArray("blockedPackages")
            if (blockedArr != null) {
                val pkgs = mutableListOf<String>()
                for (i in 0 until blockedArr.length()) {
                    val pkg = blockedArr.optString(i, "").trim()
                    if (pkg.isNotEmpty()) pkgs.add(pkg)
                }
                KinGuardPrefs.saveBlockedPackages(ctx, pkgs)
            }

            val knownDigitsArr = json.optJSONArray("knownPhoneDigits")
            if (knownDigitsArr != null) {
                val digits = mutableSetOf<String>()
                for (i in 0 until knownDigitsArr.length()) {
                    val d = KinGuardPrefs.normalizePhoneDigits(knownDigitsArr.optString(i, ""))
                    if (d.length >= 4) digits.add(d)
                }
                KinGuardPrefs.saveKnownPhoneDigits(ctx, digits)
            }

            try {
                KinGuardDeviceAdminReceiver.syncDeviceOwnerPolicy(ctx)
            } catch (_: Exception) {
            }

            KinGuardForegroundService.start(ctx)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun clearAuthSession(): Boolean {
        return try {
            KinGuardPrefs.clearSession(ctx)
            ctx.stopService(Intent(ctx, KinGuardForegroundService::class.java))
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun enforceOsLock(lockedUntilMs: Long, hiddenPackagesJson: String): Boolean {
        return try {
            val arr = JSONArray(hiddenPackagesJson.ifBlank { "[]" })
            val pkgs = mutableListOf<String>()
            for (i in 0 until arr.length()) {
                val p = arr.optString(i, "").trim()
                if (p.isNotEmpty()) pkgs.add(p)
            }
            KinGuardPrefs.saveBlockedPackages(ctx, pkgs)
            KinGuardPrefs.updatePolicyFromCloud(
                context = ctx,
                tamperLockEnabled = KinGuardPrefs.isTamperLockEnabled(ctx),
                uninstallLockRequired = KinGuardPrefs.isUninstallLockRequired(ctx),
                guardianPinHash = KinGuardPrefs.getGuardianPinHash(ctx),
                instantLockUntilMs = lockedUntilMs,
                bedtimeStart = KinGuardPrefs.getBedtimeStart(ctx),
                bedtimeEnd = KinGuardPrefs.getBedtimeEnd(ctx),
                dailyScreenLimitMinutes = KinGuardPrefs.getDailyScreenLimitMinutes(ctx),
                allowLocation = KinGuardPrefs.isAllowLocation(ctx),
                allowRing = KinGuardPrefs.isAllowRing(ctx),
                allowContacts = KinGuardPrefs.isAllowContacts(ctx),
                allowMessages = KinGuardPrefs.isAllowMessages(ctx),
                allowAppUsage = KinGuardPrefs.isAllowAppUsage(ctx)
            )
            try {
                KinGuardDeviceAdminReceiver.syncDeviceOwnerPolicy(ctx)
            } catch (_: Exception) {
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun enableDeviceAdminUninstallLock(enabled: Boolean): Boolean {
        return try {
            val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return false
            val comp = ComponentName(ctx, KinGuardDeviceAdminReceiver::class.java)
            if (enabled) {
                if (dpm.isAdminActive(comp)) return true
                val intent = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
                    putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, comp)
                    putExtra(
                        DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                        "Enable KinGuard Uninstall Lock so this safety app cannot be removed without parent permission."
                    )
                }
                activity.runOnUiThread { activity.startActivity(intent) }
                true
            } else {
                if (dpm.isAdminActive(comp)) {
                    dpm.removeActiveAdmin(comp)
                }
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun releaseDeviceOwnerWithPin(pin: String): Boolean {
        return try {
            val pairingId = KinGuardPrefs.getPairingId(ctx)
            val expectedHash = KinGuardPrefs.getGuardianPinHash(ctx)
            if (expectedHash.isBlank()) return false
            if (!KinGuardPrefs.verifyGuardianPin(pin.trim(), pairingId, expectedHash)) {
                return false
            }
            val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return false
            if (!dpm.isDeviceOwnerApp(ctx.packageName)) return false
            KinGuardDeviceAdminReceiver.applyDeviceOwnerProtections(ctx, locked = false)
            @Suppress("DEPRECATION")
            dpm.clearDeviceOwnerApp(ctx.packageName)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun readDeviceCallLogsJson(limit: Int): String {
        return KinGuardCallLogObserver.readRecentCallsJson(ctx, limit.coerceIn(1, 200))
    }

    @JavascriptInterface
    fun readDeviceContactsJson(limit: Int): String {
        val arr = JSONArray()
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return arr.toString()
        }
        try {
            val seen = mutableSetOf<String>()
            val cursor = ctx.contentResolver.query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                arrayOf(
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER
                ),
                null,
                null,
                "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
            ) ?: return arr.toString()

            cursor.use { c ->
                while (c.moveToNext() && arr.length() < limit.coerceIn(1, 1500)) {
                    val name = c.getString(0)?.trim() ?: ""
                    val phone = c.getString(1)?.trim() ?: ""
                    val norm = KinGuardPrefs.normalizePhoneDigits(phone)
                    if (norm.length >= 4 && seen.add(norm)) {
                        arr.put(
                            JSONObject()
                                .put("name", name.ifBlank { phone })
                                .put("phone", phone)
                        )
                    }
                }
            }
        } catch (_: Exception) {
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun requestRuntimePermissions(): Boolean {
        activity.runOnUiThread { activity.requestAllKinGuardRuntimePermissions() }
        return true
    }

    @JavascriptInterface
    fun triggerImmediateLocationSync(): Boolean {
        return try {
            KinGuardForegroundService.start(
                ctx,
                customAction = KinGuardForegroundService.ACTION_FORCE_LOC_SYNC
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun triggerImmediateStreamCheck(): Boolean {
        return try {
            KinGuardForegroundService.start(ctx, wakeSync = true)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openPermissionScreen(screen: String): Boolean {
        return try {
            val intent: Intent = when (screen) {
                "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                "notifications" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                "usage_stats" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
                "battery" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                            data = Uri.parse("package:${ctx.packageName}")
                        }
                    } else {
                        Intent(Settings.ACTION_SETTINGS)
                    }
                }
                "overlay" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${ctx.packageName}"))
                    } else {
                        Intent(Settings.ACTION_SETTINGS)
                    }
                }
                "device_admin" -> {
                    enableDeviceAdminUninstallLock(true)
                    return true
                }
                "background_location" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
                    } else {
                        Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
                    }
                }
                else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.runOnUiThread { activity.startActivity(intent) }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun getNativePermissionsStatusJson(): String {
        val fineLocation = hasPerm(Manifest.permission.ACCESS_FINE_LOCATION)
        val backgroundLocation = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            hasPerm(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        } else {
            fineLocation
        }
        val camera = hasPerm(Manifest.permission.CAMERA)
        val audio = hasPerm(Manifest.permission.RECORD_AUDIO)
        val callLogs = hasPerm(Manifest.permission.READ_CALL_LOG)
        val contacts = hasPerm(Manifest.permission.READ_CONTACTS)
        val postNotifications = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            hasPerm(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            true
        }

        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryUnrestricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true
        } else {
            true
        }

        val dpm = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
        val deviceAdmin = dpm?.isAdminActive(ComponentName(ctx, KinGuardDeviceAdminReceiver::class.java)) == true
        val deviceOwner = dpm?.isDeviceOwnerApp(ctx.packageName) == true

        val enabledNotifListeners = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners") ?: ""
        val notificationListener = enabledNotifListeners.contains(ctx.packageName)

        val enabledAcc = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
        val accessibility = KinGuardAppBlockerService.isServiceRunning || enabledAcc.contains(ctx.packageName)

        val usageStats = hasUsageStatsPermission()
        val overlay = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) Settings.canDrawOverlays(ctx) else true

        return JSONObject()
            .put("fineLocation", fineLocation)
            .put("backgroundLocation", backgroundLocation)
            .put("camera", camera)
            .put("audio", audio)
            .put("callLogs", callLogs)
            .put("contacts", contacts)
            .put("postNotifications", postNotifications)
            .put("batteryUnrestricted", batteryUnrestricted)
            .put("deviceAdmin", deviceAdmin)
            .put("deviceOwner", deviceOwner)
            .put("notificationListener", notificationListener)
            .put("accessibility", accessibility)
            .put("usageStats", usageStats)
            .put("overlay", overlay)
            .toString()
    }

    private fun hasPerm(permission: String): Boolean =
        ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED

    private fun hasUsageStatsPermission(): Boolean {
        return try {
            val appOps = ctx.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
            } else {
                @Suppress("DEPRECATION")
                appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
            }
            mode == AppOpsManager.MODE_ALLOWED
        } catch (_: Exception) {
            false
        }
    }
}
