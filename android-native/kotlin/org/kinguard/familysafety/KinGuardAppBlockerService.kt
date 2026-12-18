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

        @Volatile
        var settingsCooldownUntilMs: Long = 0L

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
            "com.samsung.android.app.settings",
            "com.google.android.permissioncontroller",
            "com.android.permissioncontroller",
            "com.google.android.packageinstaller",
            "com.android.packageinstaller",
            "com.samsung.android.packageinstaller",
            "com.miui.securitycenter",
            "com.samsung.android.lool",
            "com.samsung.android.sm",
            "com.coloros.safecenter",
            "com.oplus.safecenter",
            "com.vivo.permissionmanager",
            "com.iqoo.secure",
            "com.huawei.systemmanager"
        )

        private val PERMISSION_CONTROLLER_PACKAGES = setOf(
            "com.google.android.permissioncontroller",
            "com.android.permissioncontroller",
            "com.vivo.permissionmanager"
        )

        private val TAMPER_KEYWORDS = listOf(
            "kinguard",
            "uninstall",
            "force stop",
            "clear data",
            "clear storage",
            "disable",
            "app info",
            "device admin",
            "deactivate",
            "remove active admin",
            "accessibility",
            "notification access",
            "special app access",
            "battery",
            "unrestricted",
            "appear on top",
            "display over",
            "draw over",
            "usage access",
            "permission",
            "permissions",
            "allow",
            "allow only",
            "don't allow",
            "deny",
            "revoke",
            "modify"
        )

        private val PERMISSION_ACTION_KEYWORDS = listOf(
            "permission",
            "permissions",
            "allow",
            "allow only",
            "don't allow",
            "deny",
            "revoke",
            "modify",
            "location",
            "camera",
            "microphone",
            "call logs",
            "contacts"
        )

        private const val KINGUARD_SETTINGS_GRACE_MS = 6_000L
        private const val SETTINGS_COOLDOWN_MS = 10_000L
        private const val TAMPER_DEBOUNCE_MS = 180L
        private const val TAMPER_ALERT_THROTTLE_MS = 20_000L
    }

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var defaultLauncherPackage: String? = null
    private var lastBlockLaunchMs = 0L
    private var lastTamperAlertMs = 0L

    @Volatile
    private var lastSawKinGuardInSettingsAtMs = 0L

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
        val isSettingsPkg = pkg in SETTINGS_OR_INSTALLER_PACKAGES

        // 1. Anti-Tamper, Permission Controller & Uninstall Protection in Android Settings / Package Installer
        if ((KinGuardPrefs.isTamperLockEnabled(this) || KinGuardPrefs.isUninstallLockRequired(this)) &&
            isSettingsPkg &&
            now > tamperBypassUntilMs
        ) {
            if (now - lastBlockLaunchMs >= TAMPER_DEBOUNCE_MS) {
                // Fast cooldown wall: blocks rapid Recents spam-switching straight back into Settings
                if (now < settingsCooldownUntilMs) {
                    lastBlockLaunchMs = now
                    settingsCooldownUntilMs = now + SETTINGS_COOLDOWN_MS
                    notifyTamperThrottled(
                        now,
                        "Blocked repeated attempt to reopen Android Settings during KinGuard tamper cooldown."
                    )
                    launchLockOverlay(
                        reason = "Sorry to see you go",
                        detail = "Enter your Parent PIN to uninstall or change KinGuard settings.",
                        blockedPackage = pkg,
                        isTamperLock = true
                    )
                    return
                }

                val target = detectTamperTarget(event, pkg, now)
                if (target != null) {
                    lastBlockLaunchMs = now
                    settingsCooldownUntilMs = now + SETTINGS_COOLDOWN_MS
                    notifyTamperThrottled(
                        now,
                        "Blocked unauthorized attempt to access KinGuard $target in Android Settings."
                    )
                    launchLockOverlay(
                        reason = "Sorry to see you go",
                        detail = "Enter your Parent PIN to uninstall or change KinGuard settings.",
                        blockedPackage = pkg,
                        isTamperLock = true
                    )
                    return
                }
            }
            return
        }

        if (now - lastBlockLaunchMs < 750L) return

        // 2. Study Lock / Bedtime Downtime (blocks all non-exempt apps except Settings when not tampering)
        if (KinGuardPrefs.isDowntimeActiveNow(this, now) && !isSettingsPkg) {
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

    private fun detectTamperTarget(event: AccessibilityEvent, pkg: String, now: Long): String? {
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

        // Also scan top interactive windows so Samsung One UI bottom sheets/dialogs are caught immediately
        if (sb.length < 5500) {
            try {
                val activeWindows = windows
                if (activeWindows != null) {
                    val limit = activeWindows.size.coerceAtMost(4)
                    for (i in 0 until limit) {
                        val winRoot = activeWindows[i]?.root
                        if (winRoot != null) {
                            collectNodeText(winRoot, sb, 0)
                            if (sb.length > 5500) break
                        }
                    }
                }
            } catch (_: Exception) {
                // Ignore transient window list errors
            }
        }

        val combined = sb.toString().lowercase()
        // Immediate catch for Samsung/Android "Deactivate and uninstall" confirmation popup
        if (combined.contains("deactivate and uninstall")) {
            lastSawKinGuardInSettingsAtMs = now
            return "Uninstall / Device Admin"
        }

        val mentionsKinGuard =
            combined.contains("kinguard") || combined.contains("org.kinguard.familysafety")
        if (mentionsKinGuard) {
            lastSawKinGuardInSettingsAtMs = now
        }

        val recentlyViewedKinGuard =
            lastSawKinGuardInSettingsAtMs > 0L &&
                (now - lastSawKinGuardInSettingsAtMs) in 0L..KINGUARD_SETTINGS_GRACE_MS

        // Catch Permission Controller immediately after tapping KinGuard -> Permissions
        if (pkg in PERMISSION_CONTROLLER_PACKAGES && (mentionsKinGuard || recentlyViewedKinGuard)) {
            if (PERMISSION_ACTION_KEYWORDS.any { kw -> combined.contains(kw) }) {
                return "Permissions"
            }
        }

        if (!mentionsKinGuard) {
            // Still catch generic Device Admin deactivation dialogs
            val deactivatingAdmin =
                combined.contains("device admin") &&
                    (combined.contains("deactivate") || combined.contains("remove"))
            return if (deactivatingAdmin) "Device Admin" else null
        }

        if (combined.contains("uninstall") || combined.contains("delete app") || combined.contains("remove app")) {
            return "Uninstall / App Info"
        }
        if (combined.contains("device admin") ||
            combined.contains("deactivate") ||
            combined.contains("remove active admin")
        ) {
            return "Device Admin"
        }
        if (combined.contains("accessibility") ||
            combined.contains("notification access") ||
            combined.contains("usage access") ||
            combined.contains("special app access") ||
            combined.contains("appear on top") ||
            combined.contains("display over") ||
            combined.contains("draw over") ||
            combined.contains("battery") ||
            combined.contains("unrestricted")
        ) {
            return "Accessibility / Special Access"
        }
        if (combined.contains("permission") ||
            combined.contains("permissions") ||
            combined.contains("don't allow") ||
            combined.contains("deny") ||
            combined.contains("allow only") ||
            combined.contains("revoke")
        ) {
            return "Permissions"
        }
        if (combined.contains("app info") ||
            combined.contains("force stop") ||
            combined.contains("clear data") ||
            combined.contains("clear storage") ||
            combined.contains("disable")
        ) {
            return "App Info / Controls"
        }

        return if (TAMPER_KEYWORDS.any { kw -> kw != "kinguard" && combined.contains(kw) }) {
            "Settings"
        } else {
            null
        }
    }

    private fun collectNodeText(node: AccessibilityNodeInfo?, out: StringBuilder, depth: Int) {
        if (node == null || depth > 14 || out.length > 6000) return
        node.text?.let { out.append(it).append(' ') }
        node.contentDescription?.let { out.append(it).append(' ') }
        val count = node.childCount.coerceAtMost(48)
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
        if (isTamperLock) {
            // Dismiss the open Settings popup/bottom sheet first so Recents does not keep it ready to tap
            try {
                performGlobalAction(GLOBAL_ACTION_BACK)
            } catch (_: Exception) {
            }
        }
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
        if (now - lastTamperAlertMs < TAMPER_ALERT_THROTTLE_MS) return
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
