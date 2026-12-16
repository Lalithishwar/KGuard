package org.kinguard.familysafety

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import java.security.MessageDigest
import kotlin.math.*

/**
 * Thread-safe persistent store for KinGuard's permanent pairing session,
 * Firebase Auth refresh/ID tokens, OS lock policies, and GPS compression state.
 * Survives app closes, swipe-from-recents, and full Android device reboots.
 */
object KinGuardPrefs {
    private const val PREFS_NAME = "kinguard_native_prefs_v1"

    // Exact Firebase configuration matching the live KinGuard Parent Web Dashboard
    const val FIREBASE_PROJECT_ID = "arched-ruler-tw1rw"
    const val FIREBASE_DATABASE_ID = "ai-studio-8f9ef337-c4cf-41d7-b99e-0fb1eb977ebb"
    const val FIREBASE_API_KEY = "AIzaSyAxbmioucrY3PfOoMNXd_L7Kxb23Mii1Z4"

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var pairingId: String
        get() = ""
        set(_) {}

    fun getPairingId(context: Context): String = prefs(context).getString("pairingId", "") ?: ""
    fun getChildUid(context: Context): String = prefs(context).getString("childUid", "") ?: ""
    fun getParentLabel(context: Context): String = prefs(context).getString("parentLabel", "Parent") ?: "Parent"
    fun getChildLabel(context: Context): String = prefs(context).getString("childLabel", "Child Android") ?: "Child Android"
    fun getIdToken(context: Context): String = prefs(context).getString("idToken", "") ?: ""
    fun getRefreshToken(context: Context): String = prefs(context).getString("refreshToken", "") ?: ""
    fun getIdTokenExpiresAtMs(context: Context): Long = prefs(context).getLong("idTokenExpiresAtMs", 0L)

    fun isAllowLocation(context: Context): Boolean = prefs(context).getBoolean("allowLocation", true)
    fun isAllowRing(context: Context): Boolean = prefs(context).getBoolean("allowRing", true)
    fun isAllowContacts(context: Context): Boolean = prefs(context).getBoolean("allowContacts", true)
    fun isAllowMessages(context: Context): Boolean = prefs(context).getBoolean("allowMessages", true)
    fun isAllowAppUsage(context: Context): Boolean = prefs(context).getBoolean("allowAppUsage", true)
    fun isTamperLockEnabled(context: Context): Boolean = prefs(context).getBoolean("tamperLockEnabled", false)
    fun isUninstallLockRequired(context: Context): Boolean = prefs(context).getBoolean("uninstallLockRequired", false)
    fun getGuardianPinHash(context: Context): String = prefs(context).getString("guardianPinHash", "") ?: ""
    fun getInstantLockUntilMs(context: Context): Long = prefs(context).getLong("instantLockUntilMs", 0L)
    fun getBedtimeStart(context: Context): String = prefs(context).getString("bedtimeStart", "") ?: ""
    fun getBedtimeEnd(context: Context): String = prefs(context).getString("bedtimeEnd", "") ?: ""
    fun getDailyScreenLimitMinutes(context: Context): Int = prefs(context).getInt("dailyScreenLimitMinutes", 0)

    fun getLocalBypassToken(context: Context): String = prefs(context).getString("localBypassToken", "") ?: ""
    fun setLocalBypassToken(context: Context, token: String) {
        prefs(context).edit().putString("localBypassToken", token).apply()
    }

    fun getBlockedPackages(context: Context): Set<String> {
        val raw = prefs(context).getString("blockedPackages", "[]") ?: "[]"
        return try {
            val arr = JSONArray(raw)
            val set = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                val pkg = arr.optString(i, "").trim()
                if (pkg.isNotEmpty()) set.add(pkg)
            }
            set
        } catch (_: Exception) {
            emptySet()
        }
    }

    fun saveBlockedPackages(context: Context, packages: Collection<String>) {
        val arr = JSONArray()
        packages.distinct().forEach { arr.put(it) }
        prefs(context).edit().putString("blockedPackages", arr.toString()).apply()
    }

    // --- 95% Firestore Quota Optimization state ---
    fun getLastPairingUpdateTime(context: Context): String =
        prefs(context).getString("lastPairingUpdateTime", "") ?: ""

    fun setLastPairingUpdateTime(context: Context, updateTime: String) {
        prefs(context).edit().putString("lastPairingUpdateTime", updateTime).apply()
    }

    fun getLastAppsSyncMs(context: Context): Long =
        prefs(context).getLong("lastAppsSyncMs", 0L)

    fun setLastAppsSyncMs(context: Context, nowMs: Long) {
        prefs(context).edit().putLong("lastAppsSyncMs", nowMs).apply()
    }

    fun getQuotaBackoffUntilMs(context: Context): Long =
        prefs(context).getLong("quotaBackoffUntilMs", 0L)

    fun setQuotaBackoffUntilMs(context: Context, untilMs: Long) {
        prefs(context).edit().putLong("quotaBackoffUntilMs", untilMs).apply()
    }

    fun isInQuotaBackoff(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean =
        nowMs < getQuotaBackoffUntilMs(context)

    fun getLastReportedBattery(context: Context): Int =
        prefs(context).getInt("lastReportedBattery", -999)

    fun setLastReportedBattery(context: Context, batteryLevel: Int) {
        prefs(context).edit().putInt("lastReportedBattery", batteryLevel).apply()
    }

    fun getLastSyncedCallDateMs(context: Context): Long {
        val saved = prefs(context).getLong("lastSyncedCallDateMs", 0L)
        return if (saved > 0L) saved else (System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
    }

    fun setLastSyncedCallDateMs(context: Context, tsMs: Long) {
        val prev = prefs(context).getLong("lastSyncedCallDateMs", 0L)
        if (tsMs > prev) {
            prefs(context).edit().putLong("lastSyncedCallDateMs", tsMs).apply()
        }
    }

    /**
     * Skips redundant duplicate background writes within 60 seconds when stationary
     * (< 15m moved), while always allowing immediate writes when moving or requested by Parent.
     */
    fun shouldPublishLiveTelemetry(
        context: Context,
        lat: Double,
        lng: Double,
        forceImmediate: Boolean,
        nowMs: Long = System.currentTimeMillis()
    ): Boolean {
        saveLastKnownLocation(context, lat, lng, nowMs)
        val p = prefs(context)
        val lastMs = p.getLong("lastLiveGpsAtMs", 0L)
        if (forceImmediate || lastMs == 0L) {
            saveLastLiveTelemetry(context, lat, lng, nowMs)
            return true
        }
        val lastLat = java.lang.Double.longBitsToDouble(p.getLong("lastLiveGpsLatBits", 0L))
        val lastLng = java.lang.Double.longBitsToDouble(p.getLong("lastLiveGpsLngBits", 0L))
        val dist = haversineMeters(lastLat, lastLng, lat, lng)
        val elapsed = nowMs - lastMs
        return if (dist >= 15.0 || elapsed >= 60L * 1000L) {
            saveLastLiveTelemetry(context, lat, lng, nowMs)
            true
        } else {
            false
        }
    }

    private fun saveLastLiveTelemetry(context: Context, lat: Double, lng: Double, nowMs: Long) {
        prefs(context).edit()
            .putLong("lastLiveGpsLatBits", java.lang.Double.doubleToRawLongBits(lat))
            .putLong("lastLiveGpsLngBits", java.lang.Double.doubleToRawLongBits(lng))
            .putLong("lastLiveGpsAtMs", nowMs)
            .apply()
    }

    fun saveLastKnownLocation(context: Context, lat: Double, lng: Double, nowMs: Long = System.currentTimeMillis()) {
        prefs(context).edit()
            .putLong("cachedLastLatBits", java.lang.Double.doubleToRawLongBits(lat))
            .putLong("cachedLastLngBits", java.lang.Double.doubleToRawLongBits(lng))
            .putLong("cachedLastLocAtMs", nowMs)
            .apply()
    }

    fun getLastKnownLocation(context: Context): Triple<Double, Double, Long>? {
        val p = prefs(context)
        val ts = p.getLong("cachedLastLocAtMs", 0L)
        if (ts <= 0L) return null
        val lat = java.lang.Double.longBitsToDouble(p.getLong("cachedLastLatBits", 0L))
        val lng = java.lang.Double.longBitsToDouble(p.getLong("cachedLastLngBits", 0L))
        if (!lat.isFinite() || !lng.isFinite() || (lat == 0.0 && lng == 0.0)) return null
        return Triple(lat, lng, ts)
    }

    fun saveAuthAndSession(
        context: Context,
        pairingId: String,
        childUid: String,
        parentLabel: String,
        childLabel: String,
        idToken: String,
        refreshToken: String,
        allowLocation: Boolean,
        allowRing: Boolean,
        allowContacts: Boolean,
        allowMessages: Boolean,
        allowAppUsage: Boolean,
        tamperLockEnabled: Boolean,
        uninstallLockRequired: Boolean,
        guardianPinHash: String,
        instantLockUntilMs: Long,
        bedtimeStart: String,
        bedtimeEnd: String,
        dailyScreenLimitMinutes: Int
    ) {
        val ed = prefs(context).edit()
            .putString("pairingId", pairingId)
            .putString("childUid", childUid)
            .putString("parentLabel", parentLabel)
            .putString("childLabel", childLabel)
            .putBoolean("allowLocation", allowLocation)
            .putBoolean("allowRing", allowRing)
            .putBoolean("allowContacts", allowContacts)
            .putBoolean("allowMessages", allowMessages)
            .putBoolean("allowAppUsage", allowAppUsage)
            .putBoolean("tamperLockEnabled", tamperLockEnabled)
            .putBoolean("uninstallLockRequired", uninstallLockRequired)
            .putString("guardianPinHash", guardianPinHash)
            .putLong("instantLockUntilMs", instantLockUntilMs)
            .putString("bedtimeStart", bedtimeStart)
            .putString("bedtimeEnd", bedtimeEnd)
            .putInt("dailyScreenLimitMinutes", dailyScreenLimitMinutes)

        if (idToken.isNotBlank()) {
            ed.putString("idToken", idToken)
                .putLong("idTokenExpiresAtMs", System.currentTimeMillis() + 50L * 60L * 1000L)
        }
        if (refreshToken.isNotBlank()) {
            ed.putString("refreshToken", refreshToken)
        }
        ed.apply()
    }

    fun updateTokens(context: Context, idToken: String, refreshToken: String?, expiresInSec: Long) {
        val safeExpiry = System.currentTimeMillis() + max(60L, expiresInSec - 300L) * 1000L
        val ed = prefs(context).edit()
            .putString("idToken", idToken)
            .putLong("idTokenExpiresAtMs", safeExpiry)
        if (!refreshToken.isNullOrBlank()) {
            ed.putString("refreshToken", refreshToken)
        }
        ed.apply()
    }

    fun updatePolicyFromCloud(
        context: Context,
        tamperLockEnabled: Boolean,
        uninstallLockRequired: Boolean,
        guardianPinHash: String,
        instantLockUntilMs: Long,
        bedtimeStart: String,
        bedtimeEnd: String,
        dailyScreenLimitMinutes: Int,
        allowLocation: Boolean,
        allowRing: Boolean,
        allowContacts: Boolean,
        allowMessages: Boolean,
        allowAppUsage: Boolean
    ) {
        prefs(context).edit()
            .putBoolean("tamperLockEnabled", tamperLockEnabled)
            .putBoolean("uninstallLockRequired", uninstallLockRequired)
            .putString("guardianPinHash", guardianPinHash)
            .putLong("instantLockUntilMs", instantLockUntilMs)
            .putString("bedtimeStart", bedtimeStart)
            .putString("bedtimeEnd", bedtimeEnd)
            .putInt("dailyScreenLimitMinutes", dailyScreenLimitMinutes)
            .putBoolean("allowLocation", allowLocation)
            .putBoolean("allowRing", allowRing)
            .putBoolean("allowContacts", allowContacts)
            .putBoolean("allowMessages", allowMessages)
            .putBoolean("allowAppUsage", allowAppUsage)
            .apply()
    }

    fun clearSession(context: Context) {
        prefs(context).edit().clear().apply()
    }

    // Saved phone digits index for O(1) unknown-caller cross-referencing
    fun saveKnownPhoneDigits(context: Context, digits: Set<String>) {
        val arr = JSONArray()
        digits.take(2000).forEach { arr.put(it) }
        prefs(context).edit().putString("knownPhoneDigits", arr.toString()).apply()
    }

    fun getKnownPhoneDigits(context: Context): Set<String> {
        val raw = prefs(context).getString("knownPhoneDigits", "[]") ?: "[]"
        return try {
            val arr = JSONArray(raw)
            val set = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                val d = arr.optString(i, "")
                if (d.length >= 4) set.add(d)
            }
            set
        } catch (_: Exception) {
            emptySet()
        }
    }

    // Last route point breadcrumb compression (matches src/utils/routeHistory.ts: >= 35m or >= 15 min)
    fun shouldRecordRoutePoint(context: Context, lat: Double, lng: Double, accuracyMeters: Double, nowMs: Long): Boolean {
        if (accuracyMeters > 120.0) return false
        val p = prefs(context)
        val lastMs = p.getLong("lastRouteAtMs", 0L)
        if (lastMs == 0L) {
            saveLastRoutePoint(context, lat, lng, nowMs)
            return true
        }
        val lastLat = java.lang.Double.longBitsToDouble(p.getLong("lastRouteLatBits", 0L))
        val lastLng = java.lang.Double.longBitsToDouble(p.getLong("lastRouteLngBits", 0L))
        val dist = haversineMeters(lastLat, lastLng, lat, lng)
        val elapsed = nowMs - lastMs
        return if (dist >= 35.0 || elapsed >= 15L * 60L * 1000L) {
            saveLastRoutePoint(context, lat, lng, nowMs)
            true
        } else {
            false
        }
    }

    private fun saveLastRoutePoint(context: Context, lat: Double, lng: Double, nowMs: Long) {
        prefs(context).edit()
            .putLong("lastRouteLatBits", java.lang.Double.doubleToRawLongBits(lat))
            .putLong("lastRouteLngBits", java.lang.Double.doubleToRawLongBits(lng))
            .putLong("lastRouteAtMs", nowMs)
            .apply()
    }

    fun haversineMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = sin(dLat / 2).pow(2) + cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2).pow(2)
        return 2 * r * atan2(sqrt(a), sqrt(1 - a))
    }

    /**
     * Exact byte-for-byte match with src/utils/appControls.ts hashGuardianPin()
     * so Parent Guardian PIN set in the Web Dashboard unlocks native Android lock overlays seamlessly.
     */
    fun verifyGuardianPin(pin: String, pairingId: String, expectedHash: String): Boolean {
        if (expectedHash.isBlank()) return true
        val cleanPin = pin.replace(Regex("\\D"), "")
        if (cleanPin.length !in 4..6) return false
        val padded = cleanPin.padEnd(6, '0')
        val pass = "PIN${pairingId.take(8)}".replace(Regex("[^a-zA-Z0-9]"), "").uppercase()
        val raw = "kinguard:v1:$padded:$pass"
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(raw.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        return digest.take(32) == expectedHash
    }

    fun normalizePhoneDigits(raw: String): String {
        val digits = raw.replace(Regex("\\D"), "")
        return if (digits.length > 10) digits.takeLast(10) else digits
    }

    fun isDowntimeActiveNow(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean {
        val instantUntil = getInstantLockUntilMs(context)
        val bedtimeStart = getBedtimeStart(context)
        val bedtimeEnd = getBedtimeEnd(context)
        val lockToken = "${getPairingId(context)}:$instantUntil:$bedtimeStart"
        if (getLocalBypassToken(context) == lockToken) return false

        if (instantUntil > nowMs) return true

        val startMin = parseClockMinutes(bedtimeStart)
        val endMin = parseClockMinutes(bedtimeEnd)
        if (startMin != null && endMin != null && startMin != endMin) {
            val cal = java.util.Calendar.getInstance().apply { timeInMillis = nowMs }
            val curMin = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE)
            return if (startMin < endMin) {
                curMin in startMin until endMin
            } else {
                curMin >= startMin || curMin < endMin
            }
        }
        return false
    }

    private fun parseClockMinutes(hhmm: String): Int? {
        val parts = hhmm.trim().split(":")
        if (parts.size != 2) return null
        val h = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        if (h !in 0..23 || m !in 0..59) return null
        return h * 60 + m
    }
}
