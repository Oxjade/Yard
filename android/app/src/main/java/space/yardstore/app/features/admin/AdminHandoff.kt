package space.yardstore.app.features.admin

import okhttp3.HttpUrl
import space.yardstore.app.core.Config
import space.yardstore.app.features.auth.AuthHandoffCallback
import java.net.URI

/**
 * Admin sign-in goes through the website (docs/APP.md › Admin sign-in): the Control Center's own
 * sign-in (password + authenticator) in a Custom Tab at /api/auth/admin/app-start, then back to the
 * app on the site's own https callback `https://<site host>/app/admin/complete` (never a custom
 * scheme: any app can claim `yard://`), then POST /api/auth/admin/app-exchange { code, verifier }.
 * Only the real app receives the callback: MainActivity's `autoVerify` App Link filter, verified
 * against /.well-known/assetlinks.json. The pure parts (unit-tested); [AdminStore] runs the flow.
 * Mirrors AdminHandoff.swift.
 */
object AdminHandoff {
    const val START_PATH = "api/auth/admin/app-start"
    const val EXCHANGE_PATH = "/api/auth/admin/app-exchange"
    /** The callback's path on the site (src/lib/auth/admin-app.ts ADMIN_APP_CALLBACK_PATH; the manifest filter). */
    const val CALLBACK_PATH = "/app/admin/complete"

    /** The challenge the server accepts: base64url SHA-256, 43 characters. */
    private val CHALLENGE = Regex("^[A-Za-z0-9_-]{43}$")

    fun isValidChallenge(challenge: String): Boolean = CHALLENGE.matches(challenge)

    /** GET {base}/api/auth/admin/app-start?client=android&challenge=… (no other parameter: the server refuses them). */
    fun startUrl(challenge: String, base: HttpUrl = Config.baseHttpUrl): String =
        base.newBuilder()
            .encodedPath("/")
            .query(null)
            .fragment(null)
            .addPathSegments(START_PATH)
            .addQueryParameter("client", "android")
            .addQueryParameter("challenge", challenge)
            .build()
            .toString()

    const val FALLBACK = "Admin sign-in could not be completed. Try again."

    /**
     * The app's own words per refusal (the callback carries only `result`; any other parameter,
     * such as an old `message`, is never shown).
     */
    val MESSAGES: Map<String, String> = mapOf(
        "expired" to "This sign-in took too long or was already used. Try again.",
        "not_signed_in" to "You weren't signed in to the Control Center. Try again.",
        "reauth_required" to "Enter a fresh authenticator code. Try again.",
        "not_allowed" to "This account can't use Yard Admin.",
        "rate_limited" to "Too many sign-in attempts. Wait a few minutes, then try again.",
        "error" to FALLBACK,
    )

    /** The words for a failed hand-off: the app's own for a known `result`, else the default. */
    fun failureMessage(result: String): String = MESSAGES[result] ?: FALLBACK
}

/**
 * `https://<site host>/app/admin/complete?code=…&result=signed_in`, or `?result=<refusal>` (no
 * code). Only that exact scheme, host and path parse; the retired `yard://admin/complete` never
 * does. Other parameters (an old `message`) are ignored.
 */
data class AdminHandoffCallback(
    /** The single-use code (only on success). */
    val code: String?,
    /** "signed_in", or expired | not_signed_in | reauth_required | not_allowed | rate_limited | error. */
    val result: String,
) {
    /** True when the link carries a code to exchange. */
    val isSuccess: Boolean get() = result == "signed_in" && !code.isNullOrEmpty()

    /** What to show when it isn't a success. */
    val failureMessage: String get() = AdminHandoff.failureMessage(result)

    companion object {
        /**
         * True for `https://<host of base>/app/admin/complete` (with or without a query or a
         * trailing slash; the default port only; no user info). [base] is the site the app talks to.
         */
        fun matches(url: String, base: HttpUrl = Config.baseHttpUrl): Boolean {
            val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return false
            return uri.scheme.equals("https", ignoreCase = true) &&
                uri.host.equals(base.host, ignoreCase = true) &&
                (uri.port == -1 || uri.port == 443) &&
                uri.rawUserInfo == null &&
                (uri.path ?: "").trimEnd('/') == AdminHandoff.CALLBACK_PATH
        }

        /** Parses the link; null when it isn't one. A missing result is "error". */
        fun parse(url: String, base: HttpUrl = Config.baseHttpUrl): AdminHandoffCallback? {
            if (!matches(url, base)) return null
            val query = AuthHandoffCallback.queryOf(url)
            return AdminHandoffCallback(
                code = query["code"]?.takeIf { it.isNotEmpty() },
                result = query["result"]?.takeIf { it.isNotEmpty() } ?: "error",
            )
        }

        /** The retired custom-scheme callback `yard://admin/complete…`: no longer accepted, and not an "open Admin" link (ignored). */
        fun isRetired(url: String): Boolean {
            val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return false
            return uri.scheme.equals("yard", ignoreCase = true) &&
                uri.host.equals("admin", ignoreCase = true) &&
                (uri.path ?: "").trimEnd('/') == "/complete"
        }
    }
}
