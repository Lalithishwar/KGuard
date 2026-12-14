package org.kinguard.familysafety

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Real-Time Auto-Sync of All App Notifications (WhatsApp, Instagram, Snapchat, SMS, Telegram, YouTube).
 * Runs natively in Android's background even when KinGuard is closed or the screen is off.
 * Deduplicates within 60-second windows and scans deterministically for scams, grooming, threats, and bullying.
 */
class KinGuardNotificationListener : NotificationListenerService() {

    private val executor = Executors.newSingleThreadExecutor()
    private val recentFingerprints = ConcurrentHashMap<String, Long>()

    private val ignoredPackages = setOf(
        "android",
        "com.android.systemui",
        "org.kinguard.familysafety"
    )

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.isOngoing) return
        val pkg = sbn.packageName ?: return
        if (ignoredPackages.contains(pkg)) return
        if (KinGuardPrefs.getPairingId(this).isBlank() || !KinGuardPrefs.isAllowMessages(this)) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val body = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim() ?: ""

        if (title.isBlank() && body.isBlank()) return

        val postedAtMs = sbn.postTime.takeIf { it > 0 } ?: System.currentTimeMillis()
        val minuteBucket = postedAtMs / 60_000L
        val appName = resolveAppName(pkg)
        val fp = "${appName.lowercase()}|${title.lowercase().take(48)}|${body.lowercase().take(80)}|$minuteBucket"

        if (recentFingerprints.putIfAbsent(fp, postedAtMs) != null) return
        if (recentFingerprints.size > 400) recentFingerprints.clear()

        val scan = classifySafety("$title $body")
        executor.execute {
            KinGuardFirestoreClient.uploadNotification(
                context = applicationContext,
                appName = appName,
                packageName = pkg,
                title = title,
                body = body,
                severity = scan.severity,
                flagCategory = scan.category,
                flagReason = scan.reason,
                postedAtMs = postedAtMs
            )
        }
    }

    private fun resolveAppName(pkg: String): String = try {
        val ai = packageManager.getApplicationInfo(pkg, 0)
        packageManager.getApplicationLabel(ai).toString()
    } catch (_: Exception) {
        when (pkg) {
            "com.whatsapp" -> "WhatsApp"
            "com.instagram.android" -> "Instagram"
            "com.snapchat.android" -> "Snapchat"
            "org.telegram.messenger" -> "Telegram"
            "com.google.android.youtube" -> "YouTube"
            else -> pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() }
        }
    }

    data class SafetyScan(val severity: String, val category: String, val reason: String)

    private fun classifySafety(text: String): SafetyScan {
        val lower = text.lowercase()
        val selfHarm = listOf("kill myself", "suicide", "want to die", "hurt myself", "end my life")
        val grooming = listOf("home alone", "don't tell your parents", "dont tell your parents", "keep it secret", "meet me alone", "send nude", "send pic alone")
        val scam = listOf("share the otp", "send otp", "your otp", "upi pin", "free diamonds", "won cash", "claim prize", "bank kyc", "bit.ly/")
        val threat = listOf("kill you", "beat you", "blackmail", "leak your photo", "expose you")
        val bullying = listOf("everyone hates you", "loser", "nobody likes you", "ugly freak")

        return when {
            selfHarm.any { lower.contains(it) } -> SafetyScan("high", "self_harm", "Potential self-harm distress language detected.")
            grooming.any { lower.contains(it) } -> SafetyScan("high", "grooming", "Possible stranger coercion or secrecy request detected.")
            scam.any { lower.contains(it) } -> SafetyScan("high", "scam", "Suspected OTP phishing, UPI fraud, or fake reward scam detected.")
            threat.any { lower.contains(it) } -> SafetyScan("high", "threat", "Possible threat, extortion, or blackmail language detected.")
            bullying.any { lower.contains(it) } -> SafetyScan("medium", "bullying", "Potential cyberbullying or harassment language detected.")
            else -> SafetyScan("safe", "none", "")
        }
    }
}
