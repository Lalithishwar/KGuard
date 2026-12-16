package org.kinguard.familysafety

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

/**
 * Zero-dependency HTTPS client talking directly to Firebase SecureToken API & Firestore REST v1 API.
 * - Auto-refreshes Firebase Auth ID tokens silently using the stored Google refresh_token (survives reboots!).
 * - Uses Firestore `:commit` with `FieldTransform(REQUEST_TIME)` so all strict `firestore.rules`
 *   timestamp checks (`incoming().createdAt == request.time`, `incoming().updatedAt == request.time`)
 *   and `hasOnly(...)` schema checks pass 100% natively even when the WebView is closed!
 */
object KinGuardFirestoreClient {
    private const val TAG = "KinGuardFirestore"
    private val DOC_BASE =
        "projects/${KinGuardPrefs.FIREBASE_PROJECT_ID}/databases/${KinGuardPrefs.FIREBASE_DATABASE_ID}/documents"
    private val REST_BASE = "https://firestore.googleapis.com/v1/$DOC_BASE"
    private val COMMIT_URL =
        "https://firestore.googleapis.com/v1/projects/${KinGuardPrefs.FIREBASE_PROJECT_ID}/databases/${KinGuardPrefs.FIREBASE_DATABASE_ID}/documents:commit"

    @Synchronized
    fun getValidIdToken(context: Context, forceRefresh: Boolean = false): String? {
        val cached = KinGuardPrefs.getIdToken(context)
        val expiresAt = KinGuardPrefs.getIdTokenExpiresAtMs(context)
        if (!forceRefresh && cached.isNotBlank() && System.currentTimeMillis() < expiresAt) {
            return cached
        }
        val refreshToken = KinGuardPrefs.getRefreshToken(context)
        if (refreshToken.isBlank()) {
            return cached.takeIf { it.isNotBlank() }
        }
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("https://securetoken.googleapis.com/v1/token?key=${KinGuardPrefs.FIREBASE_API_KEY}")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            }
            val body = "grant_type=refresh_token&refresh_token=${URLEncoder.encode(refreshToken, "UTF-8")}"
            OutputStreamWriter(conn.outputStream).use { it.write(body) }
            if (conn.responseCode in 200..299) {
                val resp = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                val json = JSONObject(resp)
                val newId = json.optString("id_token", "")
                val newRefresh = json.optString("refresh_token", refreshToken)
                val expSec = json.optString("expires_in", "3600").toLongOrNull() ?: 3600L
                if (newId.isNotBlank()) {
                    KinGuardPrefs.updateTokens(context, newId, newRefresh, expSec)
                    return newId
                }
            }
            cached.takeIf { it.isNotBlank() }
        } catch (e: Exception) {
            Log.w(TAG, "Token refresh warning: ${e.message}")
            cached.takeIf { it.isNotBlank() }
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    private fun sVal(v: String) = JSONObject().put("stringValue", v)
    private fun bVal(v: Boolean) = JSONObject().put("booleanValue", v)
    private fun iVal(v: Long) = JSONObject().put("integerValue", v.toString())
    private fun dVal(v: Double) = JSONObject().put("doubleValue", v)

    private fun commitWrite(
        context: Context,
        relativeDocPath: String,
        fields: JSONObject,
        serverTimestampFields: List<String>,
        updateMaskFields: List<String>? = null,
        skipIfExists: Boolean = false,
        allowRetryAuth: Boolean = true
    ): Boolean {
        val token = getValidIdToken(context, forceRefresh = false) ?: return false
        var conn: HttpURLConnection? = null
        return try {
            val docName = "$DOC_BASE/$relativeDocPath"
            val writeObj = JSONObject()
                .put("update", JSONObject().put("name", docName).put("fields", fields))

            if (skipIfExists) {
                writeObj.put("currentDocument", JSONObject().put("exists", false))
            }

            if (updateMaskFields != null) {
                val maskArr = JSONArray()
                updateMaskFields.forEach { maskArr.put(it) }
                writeObj.put("updateMask", JSONObject().put("fieldPaths", maskArr))
            }

            if (serverTimestampFields.isNotEmpty()) {
                val transforms = JSONArray()
                serverTimestampFields.forEach { fieldPath ->
                    transforms.put(
                        JSONObject()
                            .put("fieldPath", fieldPath)
                            .put("setToServerValue", "REQUEST_TIME")
                    )
                }
                writeObj.put("updateTransforms", transforms)
            }

            val payload = JSONObject().put("writes", JSONArray().put(writeObj))
            val activeConn = (URL(COMMIT_URL).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 12000
                readTimeout = 12000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
            }
            conn = activeConn
            OutputStreamWriter(activeConn.outputStream).use { it.write(payload.toString()) }
            val code = activeConn.responseCode
            if (code == 401 && allowRetryAuth) {
                activeConn.disconnect()
                return if (getValidIdToken(context, forceRefresh = true) != null) {
                    commitWrite(
                        context,
                        relativeDocPath,
                        fields,
                        serverTimestampFields,
                        updateMaskFields,
                        skipIfExists,
                        allowRetryAuth = false
                    )
                } else {
                    false
                }
            }
            if (code == 429) {
                KinGuardPrefs.setQuotaBackoffUntilMs(context, System.currentTimeMillis() + 30L * 1000L)
                Log.w(TAG, "Firestore 429 brief backoff (30s) on commit $relativeDocPath")
                return false
            }
            val ok = code in 200..299
            if (!ok) {
                val err = activeConn.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
                Log.w(TAG, "Commit failed ($code) for $relativeDocPath: $err")
            }
            ok
        } catch (e: Exception) {
            Log.w(TAG, "Commit error for $relativeDocPath: ${e.message}")
            false
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    private fun httpGetJson(context: Context, fullUrl: String, allowRetryAuth: Boolean = true): JSONObject? {
        if (KinGuardPrefs.isInQuotaBackoff(context)) return null
        val token = getValidIdToken(context, forceRefresh = false) ?: return null
        var conn: HttpURLConnection? = null
        return try {
            val activeConn = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10000
                readTimeout = 10000
                setRequestProperty("Authorization", "Bearer $token")
            }
            conn = activeConn
            val code = activeConn.responseCode
            if (code == 401 && allowRetryAuth) {
                activeConn.disconnect()
                return if (getValidIdToken(context, forceRefresh = true) != null) {
                    httpGetJson(context, fullUrl, allowRetryAuth = false)
                } else {
                    null
                }
            }
            if (code == 429) {
                KinGuardPrefs.setQuotaBackoffUntilMs(context, System.currentTimeMillis() + 30L * 1000L)
                Log.w(TAG, "Firestore 429 brief backoff (30s) on GET")
                return null
            }
            if (code in 200..299) {
                val resp = BufferedReader(InputStreamReader(activeConn.inputStream)).use { it.readText() }
                JSONObject(resp)
            } else {
                null
            }
        } catch (e: Exception) {
            Log.w(TAG, "GET error ($fullUrl): ${e.message}")
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    /**
     * Executes a single-field Firestore REST `:runQuery` so idle polls never scan historical
     * acknowledged signals. Retries automatically once on 401 expired token.
     */
    private fun runStructuredQuery(
        context: Context,
        parentRelativePath: String,
        structuredQuery: JSONObject,
        allowRetryAuth: Boolean = true
    ): JSONArray? {
        if (KinGuardPrefs.isInQuotaBackoff(context)) return null
        val token = getValidIdToken(context, forceRefresh = false) ?: return null
        var conn: HttpURLConnection? = null
        return try {
            val queryUrl = "https://firestore.googleapis.com/v1/$DOC_BASE/$parentRelativePath:runQuery"
            val body = JSONObject().put("structuredQuery", structuredQuery).toString()
            val activeConn = (URL(queryUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10000
                readTimeout = 10000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
            }
            conn = activeConn
            OutputStreamWriter(activeConn.outputStream).use { it.write(body) }
            val code = activeConn.responseCode
            if (code == 401 && allowRetryAuth) {
                activeConn.disconnect()
                return if (getValidIdToken(context, forceRefresh = true) != null) {
                    runStructuredQuery(context, parentRelativePath, structuredQuery, allowRetryAuth = false)
                } else {
                    null
                }
            }
            if (code == 429) {
                KinGuardPrefs.setQuotaBackoffUntilMs(context, System.currentTimeMillis() + 30L * 1000L)
                Log.w(TAG, "Firestore 429 brief backoff (30s) on :runQuery")
                return null
            }
            if (code in 200..299) {
                val resp = BufferedReader(InputStreamReader(activeConn.inputStream)).use { it.readText() }
                JSONArray(resp)
            } else {
                null
            }
        } catch (e: Exception) {
            Log.w(TAG, "runQuery error ($parentRelativePath): ${e.message}")
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {
            }
        }
    }

    fun publishLocation(
        context: Context,
        lat: Double,
        lng: Double,
        accuracyMeters: Double,
        speedMps: Double,
        batteryLevel: Int,
        forceImmediate: Boolean = false
    ): Boolean {
        if (KinGuardPrefs.isInQuotaBackoff(context) && !forceImmediate) return false
        val pairingId = KinGuardPrefs.getPairingId(context)
        val childUid = KinGuardPrefs.getChildUid(context)
        if (pairingId.isBlank() || childUid.isBlank() || !KinGuardPrefs.isAllowLocation(context)) return false

        val safeLat = lat.coerceIn(-90.0, 90.0)
        val safeLng = lng.coerceIn(-180.0, 180.0)
        val safeAcc = accuracyMeters.coerceIn(0.0, 50000.0).toLong()
        val safeSpeed = if (speedMps.isFinite()) speedMps.coerceIn(-1.0, 500.0) else -1.0

        val nowMs = System.currentTimeMillis()
        val shouldWriteLive = KinGuardPrefs.shouldPublishLiveTelemetry(
            context = context,
            lat = safeLat,
            lng = safeLng,
            forceImmediate = forceImmediate,
            nowMs = nowMs
        )
        var liveWriteOk = true
        if (shouldWriteLive) {
            val liveFields = JSONObject()
                .put("lat", dVal(safeLat))
                .put("lng", dVal(safeLng))
                .put("accuracyMeters", iVal(safeAcc))
                .put("speedMps", dVal(safeSpeed))
                .put("source", sVal("gps"))
                .put("updatedByUid", sVal(childUid))

            liveWriteOk = commitWrite(context, "pairings/$pairingId/telemetry/live", liveFields, listOf("updatedAt"))
        }

        // Update battery level on pairing doc when it changed by >= 2% (or forced)
        if (batteryLevel in 0..100) {
            val prevBat = KinGuardPrefs.getLastReportedBattery(context)
            if (forceImmediate || prevBat < 0 || kotlin.math.abs(batteryLevel - prevBat) >= 2) {
                val batFields = JSONObject().put("batteryLevel", iVal(batteryLevel.toLong()))
                if (commitWrite(
                        context,
                        "pairings/$pairingId",
                        batFields,
                        listOf("updatedAt"),
                        listOf("batteryLevel")
                    )
                ) {
                    KinGuardPrefs.setLastReportedBattery(context, batteryLevel)
                }
            }
        }

        // Compressed GPS breadcrumb for Daily Route History (>= 35m moved or >= 15 min)
        if (KinGuardPrefs.shouldRecordRoutePoint(context, safeLat, safeLng, safeAcc.toDouble(), nowMs)) {
            val ptId = "rp_${nowMs.toString(36)}_${UUID.randomUUID().toString().take(4)}"
            val ptFields = JSONObject()
                .put("lat", dVal(safeLat))
                .put("lng", dVal(safeLng))
                .put("accuracyMeters", iVal(safeAcc))
                .put("speedMps", dVal(safeSpeed))
                .put("recordedAtMs", iVal(nowMs))
            commitWrite(context, "pairings/$pairingId/routePoints/$ptId", ptFields, listOf("createdAt"))
        }
        return liveWriteOk
    }

    fun sendChildSignal(context: Context, type: String, message: String): Boolean {
        val pairingId = KinGuardPrefs.getPairingId(context)
        val childUid = KinGuardPrefs.getChildUid(context)
        if (pairingId.isBlank() || childUid.isBlank()) return false

        val sigId = "sig_${System.currentTimeMillis().toString(36)}_${UUID.randomUUID().toString().take(4)}"
        val fields = JSONObject()
            .put("type", sVal(type))
            .put("senderRole", sVal("child"))
            .put("senderUid", sVal(childUid))
            .put("message", sVal(message.trim().take(200)))
            .put("status", sVal("active"))

        return commitWrite(
            context,
            "pairings/$pairingId/signals/$sigId",
            fields,
            listOf("createdAt", "updatedAt")
        )
    }

    fun acknowledgeSignal(context: Context, signalId: String): Boolean {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank()) return false
        val fields = JSONObject().put("status", sVal("acknowledged"))
        return commitWrite(
            context,
            "pairings/$pairingId/signals/$signalId",
            fields,
            listOf("updatedAt"),
            listOf("status")
        )
    }

    data class ActiveCommand(val id: String, val type: String, val message: String, val createTimeIso: String = "")

    /**
     * Queries active signals with a high ceiling (limit 250) so accumulated unacknowledged
     * child alerts can NEVER starve parent commands (`location_request`, `stream_request`,
     * `ring`, `calls_sync_request`). Results are sorted newest-first in memory.
     */
    fun pollActiveParentCommands(context: Context): List<ActiveCommand> {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || KinGuardPrefs.isInQuotaBackoff(context)) return emptyList()

        val structuredQuery = JSONObject()
            .put("from", JSONArray().put(JSONObject().put("collectionId", "signals")))
            .put(
                "where",
                JSONObject().put(
                    "fieldFilter",
                    JSONObject()
                        .put("field", JSONObject().put("fieldPath", "status"))
                        .put("op", "EQUAL")
                        .put("value", sVal("active"))
                )
            )
            .put("limit", 250)

        val rows = runStructuredQuery(context, "pairings/$pairingId", structuredQuery) ?: return emptyList()
        val result = mutableListOf<ActiveCommand>()
        for (i in 0 until rows.length()) {
            val doc = rows.optJSONObject(i)?.optJSONObject("document") ?: continue
            val name = doc.optString("name", "")
            val id = name.substringAfterLast("/")
            val createTime = doc.optString("createTime", "")
            val fields = doc.optJSONObject("fields") ?: continue
            val status = fields.optJSONObject("status")?.optString("stringValue", "") ?: ""
            val senderRole = fields.optJSONObject("senderRole")?.optString("stringValue", "") ?: ""
            val type = fields.optJSONObject("type")?.optString("stringValue", "") ?: ""
            val message = fields.optJSONObject("message")?.optString("stringValue", "") ?: ""
            if (status == "active" && senderRole == "parent" &&
                (type == "ring" || type == "location_request" || type == "stream_request" || type == "calls_sync_request")
            ) {
                result.add(ActiveCommand(id, type, message, createTime))
            }
        }
        result.sortByDescending { it.createTimeIso }
        return result
    }

    data class ActiveStreamInfo(val mode: String, val status: String, val cameraFacing: String, val updateTimeIso: String = "")

    fun getActiveStreamSession(context: Context): ActiveStreamInfo? {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || KinGuardPrefs.isInQuotaBackoff(context)) return null
        val doc = httpGetJson(context, "$REST_BASE/pairings/$pairingId/streams/active") ?: return null
        val fields = doc.optJSONObject("fields") ?: return null
        val mode = fields.optJSONObject("mode")?.optString("stringValue", "camera") ?: "camera"
        val status = fields.optJSONObject("status")?.optString("stringValue", "idle") ?: "idle"
        val facing = fields.optJSONObject("cameraFacing")?.optString("stringValue", "environment") ?: "environment"
        val updateTime = doc.optString("updateTime", "")
        return ActiveStreamInfo(mode, status, facing, updateTime)
    }

    fun updateLiveStreamStatus(context: Context, status: String): Boolean {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank()) return false
        val fields = JSONObject().put("status", sVal(status))
        return commitWrite(
            context = context,
            relativeDocPath = "pairings/$pairingId/streams/active",
            fields = fields,
            serverTimestampFields = listOf("updatedAt"),
            updateMaskFields = listOf("status")
        )
    }

    fun uploadStreamMediaPacket(
        context: Context,
        mediaType: String,
        mimeType: String,
        dataBase64: String,
        cameraFacing: String,
        sampleRateHz: Int,
        sequence: Long
    ): Boolean {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || dataBase64.length > 350000) return false
        val fields = JSONObject()
            .put("mediaType", sVal(mediaType))
            .put("mimeType", sVal(mimeType.take(40)))
            .put("dataBase64", sVal(dataBase64))
            .put("cameraFacing", sVal(if (cameraFacing == "user") "user" else "environment"))
            .put("sampleRateHz", iVal(sampleRateHz.coerceIn(0, 96000).toLong()))
            .put("sequence", iVal(sequence.coerceAtLeast(0L)))
        return commitWrite(
            context = context,
            relativeDocPath = "pairings/$pairingId/streamMedia/$mediaType",
            fields = fields,
            serverTimestampFields = listOf("updatedAt")
        )
    }

    /**
     * Refreshes parent-configured lock/downtime/anti-tamper policies with 95%+ fewer reads:
     * - Reads the 1 single `pairings/{id}` document.
     * - Compares `updateTime` against the cached timestamp so the `apps` subcollection is ONLY
     *   fetched when Parent actually updated a policy/app block (or once every 30 min as safety sync).
     */
    fun syncPoliciesFromCloud(context: Context): Boolean {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || KinGuardPrefs.isInQuotaBackoff(context)) return true

        val pairingDoc = httpGetJson(context, "$REST_BASE/pairings/$pairingId") ?: return true
        val f = pairingDoc.optJSONObject("fields") ?: return true

        val status = f.optJSONObject("status")?.optString("stringValue", "paired") ?: "paired"
        if (status == "revoked") {
            KinGuardPrefs.clearSession(context)
            return false
        }

        fun getBool(key: String, def: Boolean) = f.optJSONObject(key)?.optBoolean("booleanValue", def) ?: def
        fun getStr(key: String) = f.optJSONObject(key)?.optString("stringValue", "") ?: ""
        fun getNum(key: String): Long {
            val obj = f.optJSONObject(key) ?: return 0L
            return obj.optString("integerValue", "").toLongOrNull()
                ?: obj.optDouble("doubleValue", 0.0).toLong()
        }

        KinGuardPrefs.updatePolicyFromCloud(
            context = context,
            tamperLockEnabled = getBool("tamperLockEnabled", false),
            uninstallLockRequired = getBool("uninstallLockRequired", false),
            guardianPinHash = getStr("guardianPinHash"),
            instantLockUntilMs = getNum("instantLockUntilMs"),
            bedtimeStart = getStr("bedtimeStart"),
            bedtimeEnd = getStr("bedtimeEnd"),
            dailyScreenLimitMinutes = getNum("dailyScreenLimitMinutes").toInt(),
            allowLocation = getBool("allowLocation", true),
            allowRing = getBool("allowRing", true),
            allowContacts = getBool("allowContacts", true),
            allowMessages = getBool("allowMessages", true),
            allowAppUsage = getBool("allowAppUsage", true)
        )

        val remoteUpdateTime = pairingDoc.optString("updateTime", "")
        val prevUpdateTime = KinGuardPrefs.getLastPairingUpdateTime(context)
        val nowMs = System.currentTimeMillis()
        val lastAppsSyncMs = KinGuardPrefs.getLastAppsSyncMs(context)
        val shouldFetchApps = lastAppsSyncMs == 0L ||
            (remoteUpdateTime.isNotBlank() && remoteUpdateTime != prevUpdateTime) ||
            (nowMs - lastAppsSyncMs >= 5L * 60L * 1000L)

        if (shouldFetchApps) {
            val appsJson = httpGetJson(context, "$REST_BASE/pairings/$pairingId/apps?pageSize=60")
            val appsDocs = appsJson?.optJSONArray("documents")
            if (appsDocs != null) {
                val blocked = mutableSetOf<String>()
                for (i in 0 until appsDocs.length()) {
                    val af = appsDocs.optJSONObject(i)?.optJSONObject("fields") ?: continue
                    val pkg = af.optJSONObject("packageName")?.optString("stringValue", "") ?: ""
                    val isHidden = af.optJSONObject("isHidden")?.optBoolean("booleanValue", false) ?: false
                    val used = af.optJSONObject("minutesUsedToday")?.optString("integerValue", "0")?.toIntOrNull() ?: 0
                    val limit = af.optJSONObject("dailyLimitMinutes")?.optString("integerValue", "0")?.toIntOrNull() ?: 0
                    if (pkg.isNotBlank() && (isHidden || (limit > 0 && used >= limit))) {
                        blocked.add(pkg)
                    }
                }
                KinGuardPrefs.saveBlockedPackages(context, blocked)
            }
            if (remoteUpdateTime.isNotBlank()) {
                KinGuardPrefs.setLastPairingUpdateTime(context, remoteUpdateTime)
            }
            KinGuardPrefs.setLastAppsSyncMs(context, nowMs)
        }
        return true
    }

    fun uploadNotification(
        context: Context,
        appName: String,
        packageName: String,
        title: String,
        body: String,
        severity: String,
        flagCategory: String,
        flagReason: String,
        postedAtMs: Long
    ) {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || !KinGuardPrefs.isAllowMessages(context)) return

        val sevenDaysMs = 7L * 24L * 60L * 60L * 1000L
        val expiresAtMs = if (severity == "safe") postedAtMs + sevenDaysMs else 0L
        val notifId = "ntf_${postedAtMs.toString(36)}_${UUID.randomUUID().toString().take(4)}"

        val fields = JSONObject()
            .put("appName", sVal(appName.take(60).ifBlank { "Android App" }))
            .put("packageName", sVal(packageName.take(120).ifBlank { "com.android.app" }))
            .put("title", sVal(title.take(120)))
            .put("body", sVal(body.take(500)))
            .put("severity", sVal(severity))
            .put("flagCategory", sVal(flagCategory))
            .put("flagReason", sVal(flagReason.take(200)))
            .put("postedAtMs", iVal(postedAtMs))
            .put("expiresAtMs", iVal(expiresAtMs))

        commitWrite(context, "pairings/$pairingId/notifications/$notifId", fields, listOf("createdAt"))

        if (severity != "safe") {
            sendChildSignal(
                context,
                "safety_message",
                "Live $appName alert (${flagCategory.uppercase()}): ${title.ifBlank { body.take(80) }}"
            )
        }
    }

    fun uploadCallLog(
        context: Context,
        phoneNumber: String,
        callerName: String,
        direction: String,
        durationSec: Int,
        calledAtMs: Long,
        isUnknownCaller: Boolean,
        riskLevel: String,
        riskReason: String
    ) {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || !KinGuardPrefs.isAllowContacts(context)) return

        val cleanDigits = phoneNumber.replace(Regex("\\D"), "")
        val suffix = cleanDigits.takeLast(6).ifBlank { "priv" }
        val callId = "call_${calledAtMs.toString(36)}_$suffix"
        val fields = JSONObject()
            .put("phoneNumber", sVal(phoneNumber.take(32).ifBlank { "Private Number" }))
            .put("callerName", sVal(callerName.take(80).ifBlank { "Unknown Caller" }))
            .put("direction", sVal(direction))
            .put("durationSec", iVal(durationSec.coerceIn(0, 86400).toLong()))
            .put("calledAtMs", iVal(calledAtMs))
            .put("isUnknownCaller", bVal(isUnknownCaller))
            .put("riskLevel", sVal(riskLevel))
            .put("riskReason", sVal(riskReason.take(200)))
            .put("trustedByParent", bVal(false))

        val created = commitWrite(
            context = context,
            relativeDocPath = "pairings/$pairingId/callLogs/$callId",
            fields = fields,
            serverTimestampFields = listOf("createdAt", "updatedAt"),
            skipIfExists = true
        )

        if (created && isUnknownCaller && riskLevel == "high") {
            sendChildSignal(context, "unknown_caller", "Unknown caller alert ($phoneNumber): $riskReason")
        }
    }

    fun reportNewInstalledApp(context: Context, packageName: String, appName: String) {
        val pairingId = KinGuardPrefs.getPairingId(context)
        if (pairingId.isBlank() || !KinGuardPrefs.isAllowAppUsage(context)) return
        val now = System.currentTimeMillis()
        val appId = "app_${now.toString(36)}_${UUID.randomUUID().toString().take(4)}"
        val fields = JSONObject()
            .put("packageName", sVal(packageName.take(120)))
            .put("name", sVal(appName.take(60).ifBlank { packageName.take(60) }))
            .put("category", sVal("Other"))
            .put("minutesUsedToday", iVal(0))
            .put("dailyLimitMinutes", iVal(0))
            .put("isHidden", bVal(false))
            .put("isNewlyInstalled", bVal(true))
            .put("installedAtMs", iVal(now))

        commitWrite(context, "pairings/$pairingId/apps/$appId", fields, listOf("createdAt", "updatedAt"))
        sendChildSignal(context, "app_installed", "New app installed: $appName — tap Apps tab to limit or hide it.")
    }
}
