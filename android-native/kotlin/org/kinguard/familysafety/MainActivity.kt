package org.kinguard.familysafety

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient
import org.json.JSONObject
import java.net.URLDecoder

/**
 * KinGuard Native Android MainActivity:
 * - Extends Capacitor's BridgeActivity to host the KinGuard React SPA inside an Android WebView.
 * - Exposes `window.KinGuardNative` via KinGuardNativeBridge.
 * - Handles `kinguard://auth#id_token=...&access_token=...` deep-link callbacks from Chrome
 *   so Google Sign-In works 100% natively inside the APK without WebView OAuth blocks!
 * - Auto-grants WebView Camera, Microphone, and Geolocation requests ONCE Android runtime
 *   permissions have been approved during one-time family setup.
 * - Auto-starts KinGuardForegroundService when a child pairing session is active.
 */
class MainActivity : BridgeActivity() {

    companion object {
        private const val REQ_RUNTIME_PERMS = 4091

        @Volatile
        var pendingAuthPayloadJson: String? = null
    }

    private var pendingWebPermissionRequest: PermissionRequest? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val capBridge = bridge
        val webView = capBridge?.webView
        if (capBridge != null && webView != null) {
            webView.settings.mediaPlaybackRequiresUserGesture = false
            webView.addJavascriptInterface(KinGuardNativeBridge(this), "KinGuardNative")
            webView.webChromeClient = object : BridgeWebChromeClient(capBridge) {
                override fun onPermissionRequest(request: PermissionRequest?) {
                    if (request == null) return
                    runOnUiThread {
                        val neededAndroidPerms = mutableListOf<String>()
                        for (res in request.resources) {
                            if (res == PermissionRequest.RESOURCE_VIDEO_CAPTURE &&
                                ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                            ) {
                                neededAndroidPerms.add(Manifest.permission.CAMERA)
                            }
                            if (res == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                                ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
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

        handleDeepLinkIntent(intent)

        if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
            KinGuardForegroundService.start(this)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDeepLinkIntent(intent)
    }

    private fun handleDeepLinkIntent(incomingIntent: Intent?) {
        val uri: Uri = incomingIntent?.data ?: return
        if (uri.scheme != "kinguard" || uri.host != "auth") return

        val params = mutableMapOf<String, String>()
        // Parse fragment (#id_token=...&access_token=...) first, then query fallback
        val rawFragment = uri.encodedFragment ?: ""
        if (rawFragment.isNotBlank()) {
            for (pair in rawFragment.split("&")) {
                val eq = pair.indexOf('=')
                if (eq > 0) {
                    val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                    val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                    params[k] = v
                }
            }
        }
        uri.getQueryParameter("id_token")?.let { if (it.isNotBlank()) params["id_token"] = it }
        uri.getQueryParameter("access_token")?.let { if (it.isNotBlank()) params["access_token"] = it }

        val idToken = params["id_token"] ?: ""
        val accessToken = params["access_token"] ?: ""
        if (idToken.isBlank() && accessToken.isBlank()) return

        pendingAuthPayloadJson = JSONObject()
            .put("idToken", idToken)
            .put("accessToken", accessToken)
            .toString()

        // Notify the WebView immediately if already loaded; cold starts will also call consumePendingAuthJson()
        runOnUiThread {
            bridge?.webView?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('kinguard-native-auth'));",
                null
            )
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
            }
            if (KinGuardPrefs.getPairingId(this).isNotBlank()) {
                KinGuardForegroundService.start(this)
            }
        }
    }
}
