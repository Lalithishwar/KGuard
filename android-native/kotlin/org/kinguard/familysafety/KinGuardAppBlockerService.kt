package org.kinguard.familysafety

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.concurrent.Executors

/**
 * True OS-level Android AccessibilityService enforcing:
 * 1. Parent-hidden and over-daily-limit app blocking
 * 2. Instant Study Lock & Bedtime Downtime blocking (while always permitting Phone Dialer & Emergency SOS)
 * 3. Anti-Tamper / Uninstall Lock protection against disabling KinGuard in Android Settings
 *
 * Works 24/7 across the entire OS even when KinGuard's WebView is closed.
 */
class KinGuardAppBlockerService : AccessibilityService() {

    companion object {
        private const val TAG = "KinGuardBlocker"

        @Volatile
        var isServiceRunning: Boolean = false

        @Volatile
        var tamperBypassUntilMs: Long = 0L

        private val EXEMPT_PACKAGES = setOf(
            "org.kinguard.familysafety",
            "com.android.systemui",
            "com.android.phone",
            "com.android.emergency",
            "com.android.server.telecom",
            "com.android.dialer",
            "com.google.android.dialer",
            "com.samsung.android.dialer",
            "com.samsung.android.incallui",
            "com.android.incallui",
            "com.android.contacts",
            "com.google.android.contacts",
            "com.android.inputmethod.latin",
            "com.google.android.inputmethod.latin"
        )

        private val SETTINGS_OR_INSTALLER_PACKAGES = setOf(
            "com.android.settings",
            "com.google.android.packageinstaller",
            "com.android.packageinstaller",
            "com.miui.securitycenter",
            "com.samsung.android.lool"
        )

        private val TAMPER_KEYWORDS = listOf(
            "kinguard",
            "uninstall",
            "force stop",
            "device admin",
            "deactivate",
            "accessibility",
            "notification access"
        )
    }

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var defaultLauncherPackage: String? = null
    private var lastBlockLaunchMs = 0L
    private var lastTamperAlertMs = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        isServiceRunning = true
        defaultLauncherPackage = resolveDefaultLauncherPackage()
        Log.i(TAG, "KinGuard App Blocker AccessibilityService connected (launcher=$defaultLauncherPackage)")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString()?.trim() ?: return
        if (pkg.isEmpty()) return

        // Only enforce when paired as child
        if (KinGuardPrefs.getPairingId(this).isBlank()) return

        // Always allow KinGuard itself, Emergency Dialer, SystemUI, keyboard, and default Home launcher
        if (isAlwaysExempt(pkg)) return

        val now = System.currentTimeMillis()
        if (now - lastBlockLaunchMs < 750L) return

        // 1. Anti-Tamper & Uninstall Protection in Android Settings / Package Installer
        if ((KinGuardPrefs.isTamperLockEnabled(this) || KinGuardPrefs.isUninstallLockRequired(this)) &&
            pkg in SETTINGS_OR_INSTALLER_PACKAGES &&
            now > tamperBypassUntilMs
        ) {
            if (containsTamperScreenText(event)) {
                lastBlockLaunchMs = now
                notifyTamperThrottled(now, "Blocked unauthorized attempt to modify or uninstall KinGuard in Android Settings.")
                launchLockOverlay(
                    reason = "Uninstall & Settings Protection Active",
                    detail = "Guardian PIN is required before changing KinGuard permissions, Device Admin, or uninstalling.",
                    blockedPackage = pkg,
                    isTamperLock = true
                )
                return
            }
        }

        // 2. Study Lock / Bedtime Downtime (blocks all non-exempt apps except Settings when not tampering)
        if (KinGuardPrefs.isDowntimeActiveNow(this, now) && pkg !in SETTINGS_OR_INSTALLER_PACKAGES) {
            lastBlockLaunchMs = now
            launchLockOverlay(
                reason = "Study & Downtime Lock Active",
                detail = "Your phone is currently in Downtime. Phone calls and Emergency SOS remain available.",
                blockedPackage = pkg,
                isTamperLock = false
            )
            return
        }

        // 3. Individual Blocked / Over-Limit Apps
        val blockedSet = KinGuardPrefs.getBlockedPackages(this)
        if (pkg in blockedSet) {
            lastBlockLaunchMs = now
            val label = resolveAppLabel(pkg)
            launchLockOverlay(
                reason = "$label is Locked",
                detail = "Your parent has hidden this app or its daily screen-time limit has been reached.",
                blockedPackage = pkg,
                isTamperLock = false
            )
        }
    }

    override fun onInterrupt() {
        Log.w(TAG, "KinGuard App Blocker AccessibilityService interrupted")
    }

    override fun onDestroy() {
        isServiceRunning = false
        ioExecutor.shutdownNow()
        super.onDestroy()
    }

    private fun isAlwaysExempt(pkg: String): Boolean {
        if (pkg in EXEMPT_PACKAGES) return true
        if (pkg == defaultLauncherPackage) return true
        val lower = pkg.lowercase()
        if (lower.contains("launcher") || lower.contains("trebuchet") || lower.endsWith(".home")) {
            return true
        }
        return false
    }

    private fun containsTamperScreenText(event: AccessibilityEvent): Boolean {
        val sb = StringBuilder()
        event.text?.forEach { sb.append(it).append(' ') }
        event.contentDescription?.let { sb.append(it).append(' ') }

        try {
            val root = rootInActiveWindow
            if (root != null) {
                collectNodeText(root, sb, 0)
            }
        } catch (_: Exception) {
            // Ignore transient window hierarchy races
        }

        val combined = sb.toString().lowercase()
        if (!combined.contains("kinguard")) {
            // Protect only screens targeting KinGuard or Device Admin deactivation
            return combined.contains("device admin") && (combined.contains("deactivate") || combined.contains("remove"))
        }
        return TAMPER_KEYWORDS.any { kw -> kw != "kinguard" && combined.contains(kw) }
    }

    private fun collectNodeText(node: AccessibilityNodeInfo?, out: StringBuilder, depth: Int) {
        if (node == null || depth > 5 || out.length > 2500) return
        node.text?.let { out.append(it).append(' ') }
        node.contentDescription?.let { out.append(it).append(' ') }
        val count = node.childCount.coerceAtMost(24)
        for (i in 0 until count) {
            collectNodeText(node.getChild(i), out, depth + 1)
        }
    }

    private fun launchLockOverlay(
        reason: String,
        detail: String,
        blockedPackage: String,
        isTamperLock: Boolean
    ) {
        try {
            performGlobalAction(GLOBAL_ACTION_HOME)
        } catch (_: Exception) {
        }
        val intent = Intent(this, KinGuardLockActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra(KinGuardLockActivity.EXTRA_REASON, reason)
            putExtra(KinGuardLockActivity.EXTRA_DETAIL, detail)
            putExtra(KinGuardLockActivity.EXTRA_BLOCKED_PKG, blockedPackage)
            putExtra(KinGuardLockActivity.EXTRA_IS_TAMPER, isTamperLock)
        }
        try {
            startActivity(intent)
        } catch (e: Exception) {
            Log.w(TAG, "Unable to launch lock activity: ${e.message}")
        }
    }

    private fun notifyTamperThrottled(now: Long, message: String) {
        if (now - lastTamperAlertMs < 45_000L) return
        lastTamperAlertMs = now
        ioExecutor.execute {
            KinGuardFirestoreClient.sendChildSignal(this, "tamper", message)
        }
    }

    private fun resolveDefaultLauncherPackage(): String? {
        return try {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            val info = packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
            info?.activityInfo?.packageName
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveAppLabel(pkg: String): String {
        return try {
            val appInfo = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(appInfo).toString().ifBlank { pkg }
        } catch (_: Exception) {
            pkg
        }
    }
}
