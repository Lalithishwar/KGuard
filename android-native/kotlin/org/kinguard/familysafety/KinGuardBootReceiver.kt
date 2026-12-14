package org.kinguard.familysafety

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Automatically restarts KinGuardForegroundService after phone reboot or app update
 * so supervision stays permanently active without the child needing to open the app.
 */
class KinGuardBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                if (KinGuardPrefs.getPairingId(context).isNotBlank()) {
                    KinGuardForegroundService.start(context)
                }
            }
        }
    }
}
