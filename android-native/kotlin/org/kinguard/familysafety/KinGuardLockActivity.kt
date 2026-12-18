package org.kinguard.familysafety

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputFilter
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.concurrent.Executors

/**
 * Native full-screen Guardian Lock Screen shown by KinGuardAppBlockerService when:
 * - A blocked/over-limit app is opened
 * - Study / Bedtime Downtime is active
 * - Someone attempts to uninstall or disable KinGuard in Settings
 *
 * Features Guardian PIN unlock (exact SHA-256 parity with Parent Web Dashboard)
 * and an always-available Emergency SOS button.
 */
class KinGuardLockActivity : Activity() {

    companion object {
        const val EXTRA_REASON = "extra_reason"
        const val EXTRA_DETAIL = "extra_detail"
        const val EXTRA_BLOCKED_PKG = "extra_blocked_pkg"
        const val EXTRA_IS_TAMPER = "extra_is_tamper"

        private val signalExecutor = Executors.newSingleThreadExecutor()
    }

    private val handler = Handler(Looper.getMainLooper())
    private var countdownView: TextView? = null
    private var statusView: TextView? = null
    private var isTamperLock = false
    private var tamperAlertSentOnLeave = false

    private val tickRunnable = object : Runnable {
        override fun run() {
            updateCountdown()
            handler.postDelayed(this, 1000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val reason = intent.getStringExtra(EXTRA_REASON) ?: "Device Locked by KinGuard"
        val detail = intent.getStringExtra(EXTRA_DETAIL)
            ?: "This app or device is currently restricted by your parent."
        isTamperLock = intent.getBooleanExtra(EXTRA_IS_TAMPER, false)

        val rootScroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0F172A"))
            isFillViewport = true
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(36), dp(24), dp(36))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(28), dp(24), dp(28))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(20).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }

        val badge = TextView(this).apply {
            text = "KINGUARD FAMILY PROTECTION"
            setTextColor(Color.parseColor("#38BDF8"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.12f
            gravity = Gravity.CENTER
        }

        val titleView = TextView(this).apply {
            text = reason
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(8))
        }

        val detailView = TextView(this).apply {
            text = detail
            setTextColor(Color.parseColor("#CBD5E1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(16))
        }

        countdownView = TextView(this).apply {
            setTextColor(Color.parseColor("#FBBF24"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(16))
        }

        val pinInput = EditText(this).apply {
            hint = "Enter 4–6 Digit Guardian PIN"
            setHintTextColor(Color.parseColor("#94A3B8"))
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(InputFilter.LengthFilter(6))
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                cornerRadius = dp(12).toFloat()
                setStroke(dp(1), Color.parseColor("#475569"))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = dp(12)
            }
        }

        statusView = TextView(this).apply {
            text = ""
            setTextColor(Color.parseColor("#F87171"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(12))
        }

        val unlockBtn = Button(this).apply {
            text = if (isTamperLock) "Unlock for 5 Minutes" else "Unlock with Guardian PIN"
            isAllCaps = false
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#2563EB"))
                cornerRadius = dp(12).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(48)
            ).apply {
                bottomMargin = dp(12)
            }
            setOnClickListener {
                val entered = pinInput.text?.toString()?.trim() ?: ""
                val pairingId = KinGuardPrefs.getPairingId(this@KinGuardLockActivity)
                val expectedHash = KinGuardPrefs.getGuardianPinHash(this@KinGuardLockActivity)

                if (expectedHash.isBlank()) {
                    statusView?.setTextColor(Color.parseColor("#FBBF24"))
                    statusView?.text = "Ask your parent to unlock from the KinGuard Parent Dashboard or set a Guardian PIN."
                    return@setOnClickListener
                }

                if (KinGuardPrefs.verifyGuardianPin(entered, pairingId, expectedHash)) {
                    if (isTamperLock) {
                        // Allow 5-minute parent maintenance window in Android Settings
                        KinGuardAppBlockerService.tamperBypassUntilMs = System.currentTimeMillis() + 5L * 60L * 1000L
                        KinGuardAppBlockerService.settingsCooldownUntilMs = 0L
                        tamperAlertSentOnLeave = true
                        try {
                            KinGuardDeviceAdminReceiver.applyDeviceOwnerProtections(
                                this@KinGuardLockActivity,
                                locked = false
                            )
                        } catch (_: Exception) {
                        }
                        statusView?.setTextColor(Color.parseColor("#34D399"))
                        statusView?.text = "Parent PIN verified! Settings & Uninstall unlocked for 5 minutes."
                    } else {
                        val lockToken = "$pairingId:${KinGuardPrefs.getInstantLockUntilMs(this@KinGuardLockActivity)}:${KinGuardPrefs.getBedtimeStart(this@KinGuardLockActivity)}"
                        KinGuardPrefs.setLocalBypassToken(this@KinGuardLockActivity, lockToken)
                        statusView?.setTextColor(Color.parseColor("#34D399"))
                        statusView?.text = "Guardian PIN verified! Unlocking..."
                    }
                    handler.postDelayed({ finish() }, 450L)
                } else {
                    statusView?.setTextColor(Color.parseColor("#F87171"))
                    if (isTamperLock) {
                        statusView?.text = "Incorrect Parent PIN. Your parent has been alerted."
                        sendTamperSignalAsync(
                            "Failed Parent PIN attempt on ${KinGuardPrefs.getChildLabel(this@KinGuardLockActivity)} while trying to uninstall or change KinGuard settings."
                        )
                    } else {
                        statusView?.text = "Incorrect Guardian PIN. Please try again."
                    }
                    pinInput.setText("")
                }
            }
        }

        val sosBtn = Button(this).apply {
            text = "Send Emergency SOS to Parent"
            isAllCaps = false
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#DC2626"))
                cornerRadius = dp(12).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(48)
            ).apply {
                bottomMargin = dp(12)
            }
            setOnClickListener {
                isEnabled = false
                text = "Sending Emergency SOS..."
                signalExecutor.execute {
                    val sent = KinGuardFirestoreClient.sendChildSignal(
                        this@KinGuardLockActivity.applicationContext,
                        "sos",
                        "Emergency SOS triggered from KinGuard Lock Screen!"
                    )
                    handler.post {
                        isEnabled = true
                        text = "Send Emergency SOS to Parent"
                        if (sent) {
                            statusView?.setTextColor(Color.parseColor("#34D399"))
                            statusView?.text = "Emergency SOS sent to your parent immediately!"
                        } else {
                            statusView?.setTextColor(Color.parseColor("#F87171"))
                            statusView?.text = "No internet connection — use your phone dialer for emergency calls."
                        }
                    }
                }
            }
        }

        val homeBtn = Button(this).apply {
            text = "Go to Home Screen"
            isAllCaps = false
            setTextColor(Color.parseColor("#CBD5E1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            background = GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                cornerRadius = dp(12).toFloat()
                setStroke(dp(1), Color.parseColor("#475569"))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(44)
            )
            setOnClickListener {
                if (isTamperLock) {
                    sendTamperLeaveAlertOnce()
                }
                val homeIntent = Intent(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK
                }
                startActivity(homeIntent)
                finish()
            }
        }

        card.addView(badge)
        card.addView(titleView)
        card.addView(detailView)
        card.addView(countdownView)
        card.addView(pinInput)
        card.addView(statusView)
        card.addView(unlockBtn)
        card.addView(sosBtn)
        card.addView(homeBtn)
        container.addView(card)
        rootScroll.addView(container)

        setContentView(rootScroll)
        updateCountdown()
        handler.postDelayed(tickRunnable, 1000L)
    }

    private fun sendTamperSignalAsync(message: String) {
        val appCtx = applicationContext
        signalExecutor.execute {
            KinGuardFirestoreClient.sendChildSignal(appCtx, "tamper", message)
        }
    }

    private fun sendTamperLeaveAlertOnce() {
        if (tamperAlertSentOnLeave) return
        tamperAlertSentOnLeave = true
        sendTamperSignalAsync(
            "Blocked unauthorized attempt to access KinGuard settings or uninstall on ${KinGuardPrefs.getChildLabel(this)}."
        )
    }

    private fun updateCountdown() {
        if (isTamperLock) {
            countdownView?.text = ""
            return
        }
        val until = KinGuardPrefs.getInstantLockUntilMs(this)
        val remaining = until - System.currentTimeMillis()
        if (remaining > 0L) {
            val totalSec = remaining / 1000L
            val mins = totalSec / 60L
            val secs = totalSec % 60L
            countdownView?.text = String.format("Unlock timer: %02d:%02d remaining", mins, secs)
        } else {
            val start = KinGuardPrefs.getBedtimeStart(this)
            val end = KinGuardPrefs.getBedtimeEnd(this)
            if (start.isNotBlank() && end.isNotBlank() && KinGuardPrefs.isDowntimeActiveNow(this)) {
                countdownView?.text = "Scheduled Bedtime: $start – $end"
            } else {
                countdownView?.text = ""
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (isTamperLock) {
            sendTamperLeaveAlertOnce()
        }
        // Keep lock screen active until Guardian PIN or Home Screen is chosen
        val homeIntent = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        startActivity(homeIntent)
    }

    override fun onDestroy() {
        handler.removeCallbacks(tickRunnable)
        super.onDestroy()
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
