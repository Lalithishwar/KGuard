package org.kinguard.familysafety

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import java.util.concurrent.Executors

/**
 * Android Device Administrator Receiver providing real OS-level Uninstall Lock.
 * While active, Android blocks uninstalling KinGuard directly. If someone attempts
 * to deactivate Device Admin in Settings, KinGuard immediately pushes a tamper alert
 * straight to the parent's Firestore dashboard!
 */
class KinGuardDeviceAdminReceiver : DeviceAdminReceiver() {

    companion object {
        private const val TAG = "KinGuardDeviceAdmin"
        private val ioExecutor = Executors.newSingleThreadExecutor()
    }

    override fun onEnabled(context: Context, intent: Intent) {
        super.onEnabled(context, intent)
        Log.i(TAG, "KinGuard Device Admin Uninstall Lock enabled")
    }

    override fun onDisableRequested(context: Context, intent: Intent): CharSequence {
        ioExecutor.execute {
            KinGuardFirestoreClient.sendChildSignal(
                context,
                "tamper",
                "Alert: Someone requested to disable KinGuard Uninstall Lock (Device Admin)!"
            )
        }
        return "Disabling KinGuard Uninstall Lock will immediately notify your parent."
    }

    override fun onDisabled(context: Context, intent: Intent) {
        super.onDisabled(context, intent)
        Log.w(TAG, "KinGuard Device Admin Uninstall Lock disabled")
        ioExecutor.execute {
            KinGuardFirestoreClient.sendChildSignal(
                context,
                "tamper",
                "Warning: KinGuard Uninstall Lock (Device Admin) was disabled on the child phone."
            )
        }
    }
}
