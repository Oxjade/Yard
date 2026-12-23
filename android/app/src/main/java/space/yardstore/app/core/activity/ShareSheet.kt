package space.yardstore.app.core.activity

import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat

/**
 * Opens the system share sheet for [send] and calls [onShared] when somewhere to share to was
 * picked. Closing the sheet calls nothing: a share that wasn't made isn't one.
 */
fun Context.openShareSheet(send: Intent, onShared: () -> Unit = {}) {
    try {
        startActivity(Intent.createChooser(send, null, ShareAnswer.waitFor(this, onShared)))
    } catch (_: ActivityNotFoundException) {
    }
}

/** The system's answer to the last share sheet that was opened. */
private object ShareAnswer {
    private const val ACTION = "space.yardstore.app.SHARED"
    private var onShared: (() -> Unit)? = null
    private var listening = false

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            onShared?.invoke()
            onShared = null
        }
    }

    fun waitFor(context: Context, onShared: () -> Unit): android.content.IntentSender {
        val app = context.applicationContext
        this.onShared = onShared
        if (!listening) {
            ContextCompat.registerReceiver(app, receiver, IntentFilter(ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
            listening = true
        }
        val answer = Intent(ACTION).setPackage(app.packageName)
        return PendingIntent.getBroadcast(app, 0, answer, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE).intentSender
    }
}
