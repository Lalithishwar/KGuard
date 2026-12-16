package org.kinguard.familysafety

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.os.Handler
import android.provider.CallLog
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.concurrent.Executors

/**
 * Watches Android's native CallLog.Calls database in real time and automatically syncs
 * completed/missed calls to Firestore with O(1) phonebook cross-reference and unknown-caller risk scoring.
 */
class KinGuardCallLogObserver(
    private val context: Context,
    handler: Handler
) : ContentObserver(handler) {

    private val executor = Executors.newSingleThreadExecutor()

    override fun onChange(selfChange: Boolean) {
        super.onChange(selfChange)
        executor.execute { syncLatestCallsNow(false) }
    }

    @Synchronized
    fun syncLatestCallsNow(forceLookback: Boolean = false): Int {
        if (KinGuardPrefs.getPairingId(context).isBlank() || !KinGuardPrefs.isAllowContacts(context)) return 0
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) return 0

        val knownDigits = KinGuardPrefs.getKnownPhoneDigits(context)
        val sinceMs = if (forceLookback) {
            System.currentTimeMillis() - 7L * 24L * 60L * 60L * 1000L
        } else {
            KinGuardPrefs.getLastSyncedCallDateMs(context)
        }
        var syncedCount = 0
        var newestMs = sinceMs
        try {
            val cursor = context.contentResolver.query(
                CallLog.Calls.CONTENT_URI,
                arrayOf(
                    CallLog.Calls.NUMBER,
                    CallLog.Calls.CACHED_NAME,
                    CallLog.Calls.TYPE,
                    CallLog.Calls.DURATION,
                    CallLog.Calls.DATE
                ),
                "${CallLog.Calls.DATE} > ?",
                arrayOf(sinceMs.toString()),
                "${CallLog.Calls.DATE} DESC"
            ) ?: return 0

            val batch = mutableListOf<Array<Any>>()
            cursor.use { c ->
                while (c.moveToNext() && batch.size < 40) {
                    val number = c.getString(0) ?: "Private Number"
                    val cachedName = c.getString(1) ?: ""
                    val typeInt = c.getInt(2)
                    val duration = c.getInt(3).coerceAtLeast(0)
                    val calledAt = c.getLong(4)
                    batch.add(arrayOf(number, cachedName, typeInt, duration, calledAt))
                    if (calledAt > newestMs) newestMs = calledAt
                }
            }

            // Upload oldest-to-newest within the capped batch
            for (item in batch.asReversed()) {
                val number = item[0] as String
                val cachedName = item[1] as String
                val typeInt = item[2] as Int
                val duration = item[3] as Int
                val calledAt = item[4] as Long

                val direction = mapDirection(typeInt)
                val digits = KinGuardPrefs.normalizePhoneDigits(number)
                val isKnown = (digits.length >= 4 && knownDigits.contains(digits)) || cachedName.isNotBlank()

                val cal = Calendar.getInstance().apply { timeInMillis = calledAt }
                val hour = cal.get(Calendar.HOUR_OF_DAY)
                val isLateNight = hour >= 22 || hour < 6
                val isLongUnknown = !isKnown && duration >= 180

                val (riskLevel, riskReason) = when {
                    isKnown -> "safe" to "Saved contact"
                    isLateNight && isLongUnknown -> "high" to "Late-night long call (${duration / 60}m) with unsaved number"
                    isLateNight -> "high" to "Late-night call (10 PM–6 AM) from unsaved number"
                    isLongUnknown -> "high" to "Long ${duration / 60}m ${duration % 60}s call with unsaved number"
                    else -> "medium" to "Number not found in saved family phonebook."
                }

                KinGuardFirestoreClient.uploadCallLog(
                    context = context,
                    phoneNumber = number,
                    callerName = cachedName.ifBlank { "Unknown Caller" },
                    direction = direction,
                    durationSec = duration,
                    calledAtMs = calledAt,
                    isUnknownCaller = !isKnown,
                    riskLevel = riskLevel,
                    riskReason = riskReason
                )
                syncedCount++
            }
            if (newestMs > sinceMs) {
                KinGuardPrefs.setLastSyncedCallDateMs(context, newestMs)
            }
        } catch (_: Exception) {
        }
        return syncedCount
    }

    companion object {
        fun mapDirection(typeInt: Int): String = when (typeInt) {
            CallLog.Calls.INCOMING_TYPE -> "incoming"
            CallLog.Calls.OUTGOING_TYPE -> "outgoing"
            CallLog.Calls.MISSED_TYPE -> "missed"
            CallLog.Calls.REJECTED_TYPE -> "rejected"
            else -> "incoming"
        }

        fun readRecentCallsJson(context: Context, limit: Int = 100): String {
            val arr = JSONArray()
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) {
                return arr.toString()
            }
            try {
                val cursor = context.contentResolver.query(
                    CallLog.Calls.CONTENT_URI,
                    arrayOf(
                        CallLog.Calls.NUMBER,
                        CallLog.Calls.CACHED_NAME,
                        CallLog.Calls.TYPE,
                        CallLog.Calls.DURATION,
                        CallLog.Calls.DATE
                    ),
                    null,
                    null,
                    "${CallLog.Calls.DATE} DESC"
                ) ?: return arr.toString()

                cursor.use { c ->
                    var count = 0
                    while (c.moveToNext() && count < limit) {
                        arr.put(
                            JSONObject()
                                .put("phoneNumber", c.getString(0) ?: "Private Number")
                                .put("callerName", c.getString(1) ?: "")
                                .put("direction", mapDirection(c.getInt(2)))
                                .put("durationSec", c.getInt(3).coerceAtLeast(0))
                                .put("calledAtMs", c.getLong(4))
                        )
                        count++
                    }
                }
            } catch (_: Exception) {
            }
            return arr.toString()
        }
    }
}
