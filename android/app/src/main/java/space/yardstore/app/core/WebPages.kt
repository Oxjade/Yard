package space.yardstore.app.core

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.CustomTabsService

/**
 * Opens web pages the app doesn't have (legal pages, hosted payment, help) in a Custom Tab
 * (iOS: SFSafariViewController / Safari). Falls back to the default browser.
 *
 *   WebPages.open(context, Config.webUrl(LegalPage.Terms.path), darkTheme = isDark)
 */
object WebPages {
    fun open(context: Context, url: String, darkTheme: Boolean = true) {
        launch(context, Uri.parse(url), builder(darkTheme).build())
    }

    /**
     * The admin sign-in: an ephemeral Custom Tab (no cookies or history shared with the browser, and
     * nothing left behind) when the browser that would open it supports one; otherwise a normal tab.
     * Its "Open the Yard app" tap redirects to the verified App Link `https://<site>/app/admin/complete`,
     * which Chrome hands to the app: the navigation has a user gesture, an ephemeral tab isn't
     * Incognito (Chrome keeps only Incognito tabs from launching apps), and the app is a new handler
     * compared with the sign-in page it comes from (Chrome's same-host rule).
     * androidx.browser 1.9's `setEphemeralBrowsingEnabled` needs compileSdk 36, so this sends the same
     * extra and makes the same support check (`CustomTabsClient.isEphemeralBrowsingSupported`) itself.
     * False when no browser could open the page.
     */
    fun openEphemeral(context: Context, url: String, darkTheme: Boolean = true): Boolean {
        val intent = builder(darkTheme).build()
        val browser = runCatching { CustomTabsClient.getPackageName(context, null) }.getOrNull()
        if (browser != null && supportsEphemeral(context, browser)) {
            intent.intent.setPackage(browser)
            intent.intent.putExtra(EXTRA_ENABLE_EPHEMERAL_BROWSING, true)
        }
        return launch(context, Uri.parse(url), intent)
    }

    /** `androidx.browser.customtabs.CustomTabsIntent.EXTRA_ENABLE_EPHEMERAL_BROWSING` (browser 1.9). */
    internal const val EXTRA_ENABLE_EPHEMERAL_BROWSING = "androidx.browser.customtabs.extra.ENABLE_EPHEMERAL_BROWSING"

    /** `androidx.browser.customtabs.CustomTabsService.CATEGORY_EPHEMERAL_BROWSING` (browser 1.9). */
    internal const val CATEGORY_EPHEMERAL_BROWSING = "androidx.browser.customtabs.category.EphemeralBrowsing"

    /** Same as browser 1.9's `CustomTabsClient.isEphemeralBrowsingSupported`: the browser's Custom Tabs service declares the category. */
    private fun supportsEphemeral(context: Context, packageName: String): Boolean = runCatching {
        context.packageManager
            .queryIntentServices(Intent(CustomTabsService.ACTION_CUSTOM_TABS_CONNECTION), PackageManager.GET_RESOLVED_FILTER)
            .any { it.serviceInfo?.packageName == packageName && it.filter?.hasCategory(CATEGORY_EPHEMERAL_BROWSING) == true }
    }.getOrDefault(false)

    private fun builder(darkTheme: Boolean): CustomTabsIntent.Builder {
        val toolbar = if (darkTheme) 0xFF080808.toInt() else 0xFFF6F5F1.toInt()
        val params = CustomTabColorSchemeParams.Builder().setToolbarColor(toolbar).setNavigationBarColor(toolbar).build()
        return CustomTabsIntent.Builder()
            .setDefaultColorSchemeParams(params)
            .setColorScheme(if (darkTheme) CustomTabsIntent.COLOR_SCHEME_DARK else CustomTabsIntent.COLOR_SCHEME_LIGHT)
            .setShowTitle(true)
    }

    /** False when nothing on the phone opens a web page. */
    private fun launch(context: Context, uri: Uri, intent: CustomTabsIntent): Boolean =
        try {
            intent.launchUrl(context, uri)
            true
        } catch (_: ActivityNotFoundException) {
            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
        }
}
