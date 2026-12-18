package org.kinguard.familysafety

import android.Manifest
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.UserManager
import android.util.Log
import java.util.concurrent.Executors

/**
 * Android Device Administrator Receiver providing real OS-level Uninstall Lock.
 * While active, Android blocks uninstalling KinGuard directly. If someone attempts
 * to deactivate Device Admin in Settings, KinGuard immediately pushes a tamper alert
 * straight to the parent's Firestore dashboard!
 *
 * When provisioned in optional Android Device Owner mode, it additionally enforces
 * OS-level uninstall blocking, locked-ON runtime permissions, blocked Force Stop /
 * Clear Data (DISALLOW_APPS_CONTROL), and blocked Safe Mode (DISALLOW_SAFE_BOOT)
 * whenever Anti-Tamper or Uninstall Lock is enabled.
 */
class KinGuardDeviceAdminReceiver : DeviceAdminReceiver() {

    companion object {
        private const val TAG = "KinGuardDeviceAdmin"
        private val ioExecutor = Executors.newSingleThreadExecutor()

        private fun coreRuntimePermissions(): List<String> {
            val perms = mutableListOf(
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.CAMERA,
                Manifest.permission.RECORD_AUDIO,
                Manifest.permission.READ_CALL_LOG,
                Manifest.permission.READ_CONTACTS
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                perms.add(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            return perms
        }

        fun applyDeviceOwnerProtections(context: Context, locked: Boolean): Boolean {
            return try {
                val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
                    ?: return false
                if (!dpm.isDeviceOwnerApp(context.packageName)) return false

                val admin = ComponentName(context, KinGuardDeviceAdminReceiver::class.java)
                val pkg = context.packageName

                dpm.setUninstallBlocked(admin, pkg, locked)

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    val grantState = if (locked) {
                        DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
                    } else {
                        DevicePolicyManager.PERMISSION_GRANT_STATE_DEFAULT
                    }
                    for (perm in coreRuntimePermissions()) {
                        try {
                            dpm.setPermissionGrantState(admin, pkg, perm, grantState)
                        } catch (e: Exception) {
                            Log.w(TAG, "Unable to set permission grant state for $perm: ${e.message}")
                        }
                    }
                }

                if (locked) {
                    dpm.addUserRestriction(admin, UserManager.DISALLOW_APPS_CONTROL)
                    dpm.addUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
                } else {
                    dpm.clearUserRestriction(admin, UserManager.DISALLOW_APPS_CONTROL)
                    dpm.clearUserRestriction(admin, UserManager.DISALLOW_SAFE_BOOT)
                }
                true
            } catch (e: Exception) {
                Log.w(TAG, "Unable to apply Device Owner policy: ${e.message}")
                false
            }
        }

        fun syncDeviceOwnerPolicy(context: Context) {
            val shouldLock =
                KinGuardPrefs.isTamperLockEnabled(context) ||
                    KinGuardPrefs.isUninstallLockRequired(context)
            applyDeviceOwnerProtections(context, shouldLock)
        }
    }

    override fun onEnabled(context: Context, intent: Intent) {
        super.onEnabled(context, intent)
        Log.i(TAG, "KinGuard Device Admin Uninstall Lock enabled")
        syncDeviceOwnerPolicy(context)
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
