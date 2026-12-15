package org.kinguard.familysafety

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.ApiException
import org.json.JSONObject
import java.net.URLDecoder

/**
 * KinGuard Native Android MainActivity:
 * - Hosts the KinGuard React SPA inside Capacitor's BridgeActivity WebView.
 * - Exposes `window.KinGuardNative` via KinGuardNativeBridge.
 * - Native In-App Google Sign-In FIRST (`GoogleSignInClient` native Android account sheet —
 *   zero external browser!). If SHA-1 is not yet added to Firebase Console (`DEVELOPER_ERROR`),
 *   smoothly falls back to an In-App Chrome Custom Tab (`CustomTabsIntent`) and handles
 *   `kinguard://auth#...` safely without ever crashing.
 * - Auto-grants WebView Camera, Microphone, and Geolocation requests ONCE Android runtime
 *   permissions have been approved during one-time family setup (AirDroid-style zero re-prompt).
 * - Wakes cleanly over locked screens when Parent triggers Remote Camera or One-Way Audio.
 */
class MainActivity : BridgeActivity() {

    companion object {
        private const val TAG = "KinGuardMain"
        private const val REQ_RUNTIME_PERMS = 4091
        private const val REQ_GOOGLE_SIGN_IN = 4092
        const val EXTRA_AUTO_STREAM = "kinguard_auto_stream"

        // Matches firebase-applet-config.json oAuthClientId for project arched-ruler-tw1rw
        private const val FIREBASE_WEB_CLIENT_ID =
            "970399124811-t05b6jueinr81oatba6jliiehb8v65v1.apps.googleusercontent.com"

        @Volatile
        var pendingAuthPayloadJson: String? = null
    }

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingAuthBridgeUrl: String = "https://kingrd.ai.studio/?apkAuth=1"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        applyWakeFlagsIfNeeded(intent)

        try {
            val capBridge = bridge
            val webView = capBridge?.webView
            if (capBridge != null && webView != null) {
                webView.settings.mediaPlaybackRequiresUserGesture = false
                webView.addJavascriptInterface(KinGuardNativeBridge(this), "KinGuardNative")
                webView.webChromeClient = object : BridgeWebChromeClient(capBridge) {
                    override fun onPermissionRequest(request: PermissionRequest?) {
                        if (request == null) return
                        runOnUiThread {
                            try {
                                val neededAndroidPerms = mutableListOf<String>()
                                for (res in request.resources) {
                                    if (res == PermissionRequest.RESOURCE_VIDEO_CAPTURE &&
                                        ContextCompat.checkSelfPermission(
                                            this@MainActivity,
                                            Manifest.permission.CAMERA
                                        ) != PackageManager.PERMISSION_GRANTED
                                    ) {
                                        neededAndroidPerms.add(Manifest.permission.CAMERA)
                                    }
                                    if (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                                        ContextCompat.checkSelfPermission(
                                            this@MainActivity,
                                            Manifest.permission.RECORD_AUDIO
                                        ) != PackageManager.PERMISSION_GRANTED
                                    ) {
                                        neededAndroidPerms.add(Manifest.permission.RECORD_AUDIO)
                                    }
                                }

                                if (neededAndroidPerms.isEmpty()) {
                                    // One-time Android permission already granted — auto-grant WebRTC camera/mic immediately!
                                    request.grant(request.resources)
                                } else {
                                    pendingWebPermissionRequest?.deny()
                                    pendingWebPermissionRequest = request
                                    ActivityCompat.requestPermissions(
                                        this@MainActivity,
                                        neededAndroidPerms.toTypedArray(),
                                        REQ_RUNTIME_PERMS
                                    )
                                }
                            } catch (e: Exception) {
                                Log.w(TAG, "onPermissionRequest safe catch: ${e.message}")
                            }
                        }
                    }

                    override fun onGeolocationPermissionsShowPrompt(
                        origin: String?,
                        callback: GeolocationPermissions.Callback?
                    ) {
                        callback?.invoke(origin, true, true)
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "WebView bridge init warning: ${e.message}")
        }

        handleDeepLinkIntent(intent)

        if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
            KinGuardForegroundService.start(this)
        }
    }

    override fun onNewIntent(intent: Intent) {
        try {
            super.onNewIntent(intent)
        } catch (e: Exception) {
            Log.w(TAG, "super.onNewIntent warning: ${e.message}")
        }
        try {
            setIntent(intent)
            applyWakeFlagsIfNeeded(intent)
            handleDeepLinkIntent(intent)
        } catch (e: Exception) {
            Log.w(TAG, "onNewIntent safe catch: ${e.message}")
        }
    }

    /**
     * Launches 100% Native In-App Google Account Picker first (Play Services GoogleSignInClient).
     * Automatically falls back to an In-App Chrome Custom Tab only if SHA-1 is not yet added to Firebase.
     */
    fun launchNativeGoogleSignIn(authBridgeUrl: String) {
        pendingAuthBridgeUrl = authBridgeUrl.trim().ifBlank { "https://kingrd.ai.studio/?apkAuth=1" }
        try {
            val gso = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestIdToken(FIREBASE_WEB_CLIENT_ID)
                .requestEmail()
                .build()
            val client = GoogleSignIn.getClient(this, gso)
            // Sign out cached Play Services selection briefly so user can pick any Gmail account cleanly
            client.signOut().addOnCompleteListener {
                try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(client.signInIntent, REQ_GOOGLE_SIGN_IN)
                } catch (e: Exception) {
                    Log.w(TAG, "Native GoogleSignIn launch fallback: ${e.message}")
                    openInAppAuthCustomTab(pendingAuthBridgeUrl)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "GoogleSignIn init fallback: ${e.message}")
            openInAppAuthCustomTab(pendingAuthBridgeUrl)
        }
    }

    private fun openInAppAuthCustomTab(targetUrl: String) {
        try {
            val uri = Uri.parse(targetUrl)
            val colorScheme = androidx.browser.customtabs.CustomTabColorSchemeParams.Builder()
                .setToolbarColor(Color.parseColor("#0D6E6E"))
                .build()
            val customTabsIntent = CustomTabsIntent.Builder()
                .setShowTitle(true)
                .setDefaultColorSchemeParams(colorScheme)
                .build()
            customTabsIntent.launchUrl(this, uri)
        } catch (e: Exception) {
            Log.w(TAG, "CustomTabs fallback to browser: ${e.message}")
            try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
            } catch (_: Exception) {
                notifyJsAuthCancelled()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_GOOGLE_SIGN_IN) {
            try {
                val task = GoogleSignIn.getSignedInAccountFromIntent(data)
                val account = task.getResult(ApiException::class.java)
                val idToken = account?.idToken?.trim() ?: ""
                if (idToken.isNotBlank()) {
                    deliverAuthCredentials(idToken = idToken, accessToken = "")
                } else {
                    Log.w(TAG, "GoogleSignIn returned blank idToken; falling back to In-App Custom Tab")
                    openInAppAuthCustomTab(pendingAuthBridgeUrl)
                }
            } catch (e: ApiException) {
                val code = e.statusCode
                Log.w(TAG, "GoogleSignIn ApiException statusCode=$code")
                if (code == 12501 || code == 16) {
                    // User pressed Back / cancelled Google account sheet
                    notifyJsAuthCancelled()
                } else {
                    // Status 10 (DEVELOPER_ERROR: SHA-1 not yet registered in Firebase) or 12500:
                    // Seamlessly open In-App Chrome Custom Tab so sign-in STILL succeeds immediately!
                    openInAppAuthCustomTab(pendingAuthBridgeUrl)
                }
            } catch (e: Exception) {
                Log.w(TAG, "GoogleSignIn unexpected error: ${e.message}")
                openInAppAuthCustomTab(pendingAuthBridgeUrl)
            }
            return
        }
        try {
            super.onActivityResult(requestCode, resultCode, data)
        } catch (e: Exception) {
            Log.w(TAG, "super.onActivityResult warning: ${e.message}")
        }
    }

    private fun deliverAuthCredentials(idToken: String, accessToken: String) {
        if (idToken.isBlank() && accessToken.isBlank()) return
        pendingAuthPayloadJson = JSONObject()
            .put("idToken", idToken)
            .put("accessToken", accessToken)
            .toString()

        runOnUiThread {
            try {
                bridge?.webView?.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('kinguard-native-auth'));",
                    null
                )
            } catch (e: Exception) {
                Log.w(TAG, "evaluateJavascript native-auth warning: ${e.message}")
            }
        }
    }

    private fun notifyJsAuthCancelled() {
        runOnUiThread {
            try {
                bridge?.webView?.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('kinguard-native-auth-cancelled'));",
                    null
                )
            } catch (_: Exception) {
            }
        }
    }

    private fun applyWakeFlagsIfNeeded(incomingIntent: Intent?) {
        if (incomingIntent?.getBooleanExtra(EXTRA_AUTO_STREAM, false) != true) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true)
                setTurnScreenOn(true)
            } else {
                @Suppress("DEPRECATION")
                window.addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                )
            }
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

            runOnUiThread {
                try {
                    bridge?.webView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('kinguard-auto-stream-wake'));",
                        null
                    )
                } catch (_: Exception) {
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "applyWakeFlags warning: ${e.message}")
        }
    }

    private fun handleDeepLinkIntent(incomingIntent: Intent?) {
        try {
            val uri: Uri = incomingIntent?.data ?: return
            if (uri.scheme != "kinguard" || uri.host != "auth") return

            val params = mutableMapOf<String, String>()
            val rawFragment = uri.encodedFragment ?: ""
            if (rawFragment.isNotBlank()) {
                for (pair in rawFragment.split("&")) {
                    val eq = pair.indexOf('=')
                    if (eq > 0) {
                        try {
                            val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                            val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                            params[k] = v
                        } catch (_: Exception) {
                        }
                    }
                }
            }
            try {
                uri.getQueryParameter("id_token")?.let { if (it.isNotBlank()) params["id_token"] = it }
                uri.getQueryParameter("access_token")?.let { if (it.isNotBlank()) params["access_token"] = it }
            } catch (_: Exception) {
            }

            val idToken = params["id_token"] ?: ""
            val accessToken = params["access_token"] ?: ""
            if (idToken.isBlank() && accessToken.isBlank()) return

            deliverAuthCredentials(idToken, accessToken)
        } catch (e: Exception) {
            Log.w(TAG, "handleDeepLinkIntent safe catch: ${e.message}")
        }
    }

    fun requestAllKinGuardRuntimePermissions() {
        val desired = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
            Manifest.permission.CAMERA,
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.READ_CALL_LOG,
            Manifest.permission.READ_CONTACTS
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            desired.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = desired.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_RUNTIME_PERMS)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_RUNTIME_PERMS) {
            val pending = pendingWebPermissionRequest
            pendingWebPermissionRequest = null
            if (pending != null) {
                try {
                    val cameraOk = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                    val audioOk = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    val grantedResources = pending.resources.filter { res ->
                        (res == PermissionRequest.RESOURCE_VIDEO_CAPTURE && cameraOk) ||
                            (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE && audioOk) ||
                            (res != PermissionRequest.RESOURCE_VIDEO_CAPTURE && res != PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    }
                    if (grantedResources.isNotEmpty()) {
                        pending.grant(grantedResources.toTypedArray())
                    } else {
                        pending.deny()
                    }
                } catch (_: Exception) {
                }
            }
            if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
                KinGuardForegroundService.start(this)
            }
        }
    }
}
