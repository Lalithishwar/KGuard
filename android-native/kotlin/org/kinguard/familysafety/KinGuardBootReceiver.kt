package org.kinguard.familysafety

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Automatically restarts and wakes KinGuardForegroundService after phone reboot,
 * app update, task removal (swipe-away from Recents), or Doze keepalive alarms
 * so Location, Camera, Audio, and Safety Policies stay active 24/7.
 */
class KinGuardBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (KinGuardPrefs.getPairingId(context).isBlank()) return
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_USER_PRESENT,
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            KinGuardForegroundService.ACTION_KEEPALIVE_ALARM -> {
                KinGuardForegroundService.start(context, wakeSync = true)
            }
        }
    }
}
