package space.yardstore.app.core

import android.content.Context
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * Whether Android hands links on a site to Yard (the `autoVerify` App Links). When it doesn't (the
 * site's /.well-known/assetlinks.json didn't match this copy of the app, or "Open supported links"
 * is off), an https callback such as the admin sign-in's stays in the browser instead.
 */
object AppLinkStatus {
    /** True or false from Android 12 on; null when the phone can't say (older Android, or a site this app doesn't declare). */
    fun isLinked(context: Context, host: String): Boolean? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) read(context, host) else null

    @RequiresApi(Build.VERSION_CODES.S)
    private fun read(context: Context, host: String): Boolean? = runCatching {
        val state = context.getSystemService(DomainVerificationManager::class.java)?.getDomainVerificationUserState(context.packageName)
        state?.let { linked(it.isLinkHandlingAllowed, it.hostToStateMap[host.lowercase()]) }
    }.getOrNull()

    /** The rule (unit-tested): links are on for the app, and the host is verified or picked by the person. */
    internal fun linked(handlingAllowed: Boolean, hostState: Int?): Boolean? = when (hostState) {
        null -> null
        STATE_SELECTED, STATE_VERIFIED -> handlingAllowed
        else -> false
    }

    // DomainVerificationUserState's values (Android 12+), as constants so the rule runs in plain unit tests.
    internal const val STATE_NONE = DomainVerificationUserState.DOMAIN_STATE_NONE
    internal const val STATE_SELECTED = DomainVerificationUserState.DOMAIN_STATE_SELECTED
    internal const val STATE_VERIFIED = DomainVerificationUserState.DOMAIN_STATE_VERIFIED
}
