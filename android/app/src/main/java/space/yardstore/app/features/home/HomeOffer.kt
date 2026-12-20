package space.yardstore.app.features.home

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import space.yardstore.app.core.Config
import space.yardstore.app.core.models.Shopper
import space.yardstore.app.core.models.YardDate
import space.yardstore.app.core.networking.APIClient
import java.time.Duration
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException

// The offer strip at the top of Home: one line Yard's admins write in the admin panel ("Your first
// 3 months on us." + "Start selling now"). Same contract as the website and the iOS app (mirrors
// `HomeOffer.swift`, same rules and cases):
//
//   GET /api/announcement   (public, cached by the server for 60 s)
//   → { "announcement": null }
//   → { "announcement": { "id", "message", "linkLabel", "linkPath", "audience", "endsAt" } }
//
// The id changes on every publish or edit, so a strip dismissed on this device comes back once an
// admin changes it. Anything but a good 200 (an error, no network, bad JSON) shows no strip.
// The strip only shows words; it never changes prices, fees or commission.

/**
 * One offer from GET /api/announcement. Unknown fields are ignored. A missing id or an empty message
 * makes the announcement unreadable (no strip); a half link (a label without a path, or the reverse)
 * or a path that isn't a plain site path drops the link and keeps the words. iOS `HomeAnnouncement`.
 */
data class HomeAnnouncement(
    /** Opaque; changes on every edit. */
    val id: String,
    /** Plain text on one line, e.g. "Your first 3 months on us." */
    val message: String,
    /** Both the label and the path, or null. */
    val link: Link? = null,
    val audience: HomeOfferAudience = HomeOfferAudience.Everyone,
    /** ISO 8601, or null for no end date. */
    val endsAt: String? = null,
) {
    data class Link(
        /** "Start selling now" (the server allows up to 24 characters). */
        val label: String,
        /** A site path: starts with "/", never "//", no scheme ("/sell"). */
        val path: String,
    )

    /** [endsAt] as an instant (null when absent or unreadable). */
    val endsAtInstant: Instant? get() = YardDate.parse(endsAt)

    companion object {
        /**
         * Reads the `announcement` value leniently, field by field: null for JSON null, anything
         * that isn't an object, a missing or empty id, or an empty message. Text fields must be
         * strings; any other value reads as missing.
         */
        fun from(element: JsonElement?): HomeAnnouncement? {
            val o = element as? JsonObject ?: return null
            val id = o.text("id").orEmpty()
            if (id.isEmpty()) return null
            val message = HomeOfferRules.oneLine(o.text("message").orEmpty())
            if (message.isEmpty()) return null
            val ends = o.text("endsAt")?.trim().orEmpty()
            return HomeAnnouncement(
                id = id,
                message = message,
                link = HomeOfferRules.link(label = o.text("linkLabel"), path = o.text("linkPath")),
                audience = HomeOfferAudience.from(o.text("audience")),
                endsAt = ends.ifEmpty { null },
            )
        }

        private fun JsonObject.text(key: String): String? {
            val value = this[key] as? JsonPrimitive ?: return null
            return if (value.isString) value.content else null
        }
    }
}

/** Who the strip is for. iOS `HomeOfferAudience`. */
sealed interface HomeOfferAudience {
    /** Everyone, signed in or out. */
    data object Everyone : HomeOfferAudience

    /** Hidden for signed-in people who own or run a brand on Yard (they already sell). */
    data object NonSellers : HomeOfferAudience

    /** A value this app doesn't know: never shown (it may be meant for people the app can't tell apart). */
    data class Unknown(val value: String) : HomeOfferAudience

    companion object {
        /** "everyone" | "non_sellers"; missing or empty reads as [Everyone]. */
        fun from(raw: String?): HomeOfferAudience = when (val value = raw?.trim().orEmpty()) {
            "", "everyone" -> Everyone
            "non_sellers" -> NonSellers
            else -> Unknown(value)
        }
    }
}

/**
 * GET /api/announcement. A body that isn't a JSON object fails to decode (no strip); an unreadable
 * `announcement` reads as null ([offer]). Unknown fields are ignored (`YardJson`).
 */
@Serializable
data class HomeAnnouncementResponse(val announcement: JsonElement? = null) {
    /** The announcement, or null (none, or unreadable). */
    fun offer(): HomeAnnouncement? = HomeAnnouncement.from(announcement)
}

/** What tapping the strip's link does. iOS `HomeOfferLinkAction`. */
sealed interface HomeOfferLinkAction {
    /** The app's own seller application ("Slide to apply"), for a signed-in shopper. */
    data object SellerApplication : HomeOfferLinkAction

    /** A Yard page: the app's own screen when it has one (`Router.open`), else the website. */
    data class Page(val url: String) : HomeOfferLinkAction

    /** The website, in a Custom Tab. */
    data class Web(val url: String) : HomeOfferLinkAction
}

/** The offer strip's rules, as pure functions (unit-tested; same cases as the iOS app). */
object HomeOfferRules {
    /** The public endpoint. */
    const val PATH = "/api/announcement"

    /** Preferences key: the id of the strip dismissed on this device ("" = none). Same as iOS. */
    const val DISMISSED_ID_KEY = "yard.home.offerDismissedId"

    /**
     * Home asks again when it resumes once the server last answered this long ago, a good answer or
     * a failure (the server's Cache-Control max-age). Pull to refresh always asks.
     */
    const val RELOAD_AFTER_MS: Long = 60_000

    /**
     * The strip to show now, or null: none, dismissed here (same id), past its end, or not for this
     * person. [isSeller] is null while the session hasn't answered yet: a strip for non-sellers waits
     * for it, so it never flashes up for someone who already sells.
     */
    fun visible(announcement: HomeAnnouncement?, dismissedId: String, isSeller: Boolean?, now: Instant): HomeAnnouncement? {
        if (announcement == null) return null
        if (dismissedId.isNotEmpty() && announcement.id == dismissedId) return null
        val ends = announcement.endsAtInstant
        if (ends != null && !ends.isAfter(now)) return null
        return when (announcement.audience) {
            HomeOfferAudience.Everyone -> announcement
            HomeOfferAudience.NonSellers -> if (isSeller == false) announcement else null
            is HomeOfferAudience.Unknown -> null
        }
    }

    /**
     * Brand roles that count as running a brand (the website's `sellsOnYard`, src/lib/announcement.ts;
     * iOS `sellerRoles`): owner and admin. A designer, fulfilment, finance or viewer member, or Yard
     * staff setting up a founding brand, doesn't sell yet and still sees a non-sellers strip.
     */
    val SELLER_ROLES: Set<String> = setOf("owner", "admin")

    /**
     * Whether the person already sells on Yard: a signed-in account that owns or runs a brand (a
     * `shopper.brands` membership as owner or admin, any status). False when signed out; null until
     * the session has answered.
     */
    fun isSeller(sessionLoaded: Boolean, shopper: Shopper?): Boolean? {
        if (shopper != null) return shopper.brands.any { it.role in SELLER_ROLES }
        return if (sessionLoaded) false else null
    }

    /** A plain site path: starts with "/", not "//", no backslash, no spaces or control characters. */
    fun isSitePath(path: String): Boolean {
        if (!path.startsWith("/") || path.startsWith("//") || path.contains('\\')) return false
        return path.none { it.isWhitespace() || it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt() }
    }

    /** "/sell", "/sell/…" or "/sell?…": the seller sign-up. */
    fun isSellPath(path: String): Boolean =
        path == "/sell" || path.startsWith("/sell/") || path.startsWith("/sell?")

    /** The link when both halves are there and the path is a plain site path; else null. */
    fun link(label: String?, path: String?): HomeAnnouncement.Link? {
        val words = oneLine(label.orEmpty())
        val target = path.orEmpty().trim()
        if (words.isEmpty() || target.isEmpty() || !isSitePath(target)) return null
        return HomeAnnouncement.Link(label = words, path = target)
    }

    /**
     * What the link does: the seller sign-up opens the app's own application when signed in (the
     * website's page when signed out, as You's "Sell on Yard" does); any other path is a Yard page.
     * Null for a path that isn't a plain site path. [base] is the site (`Config.baseUrl`).
     */
    fun action(path: String, signedIn: Boolean, base: String): HomeOfferLinkAction? {
        if (!isSitePath(path)) return null
        val url = base.trimEnd('/') + path
        if (isSellPath(path)) {
            return if (signedIn) HomeOfferLinkAction.SellerApplication else HomeOfferLinkAction.Web(url)
        }
        return HomeOfferLinkAction.Page(url)
    }

    /** Text on one line: line breaks become single spaces, blank lines and outer spaces go. */
    fun oneLine(text: String): String =
        text.split(LINE_BREAKS)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .joinToString(" ")

    private val LINE_BREAKS = Regex("\r\n|[\n\r\u000B\u000C\u0085\u2028\u2029]")
}

/**
 * The strip dismissed on this device: its id, in SharedPreferences `yard` under
 * [HomeOfferRules.DISMISSED_ID_KEY] (iOS UserDefaults, same key). A new id shows again.
 */
object HomeOfferDismissal {
    /** Bumped by every dismissal (snapshot state: reading it in Compose follows [dismissedId]). */
    var changes: Int by mutableIntStateOf(0)
        private set

    /** Kept when there are no preferences (previews, unit tests). */
    private var inMemory: String = ""

    /** The id dismissed here ("" = none). */
    var dismissedId: String
        get() = Config.preferences?.let { it.getString(HomeOfferRules.DISMISSED_ID_KEY, null).orEmpty() } ?: inMemory
        private set(value) {
            inMemory = value
            Config.preferences?.edit()?.putString(HomeOfferRules.DISMISSED_ID_KEY, value)?.apply()
            changes++
        }

    /** × on the strip: hides [id] on this device until an admin edits it (a new id). */
    fun dismiss(id: String) {
        dismissedId = id
    }
}

/**
 * Home's offer: loads GET /api/announcement when Home resumes (at most once a minute after the server
 * last answered, good answer or failure, so a failing or not-yet-deployed route isn't asked on every
 * return to Home) and on pull to refresh. Keeps the last good answer while a new one loads; any
 * failure drops it (no strip). Owned by `HomeViewModel` (iOS `HomeOfferStore`, owned by `HomeView`).
 */
class HomeOfferStore(
    private val scope: CoroutineScope,
    private val api: APIClient = APIClient.shared,
    private val clock: () -> Instant = { Instant.now() },
) {
    /** The current offer, or null (none, or the last read failed). */
    var announcement: HomeAnnouncement? by mutableStateOf(null)
        private set

    /**
     * When the server last answered (a good answer or a failure; not a load cut short), so neither a
     * live strip nor a failing route is asked more than once a minute on resume.
     */
    private var askedAt: Instant? = null
    /** Bumped by every load: an older answer that lands late is dropped. */
    private var generation = 0
    private var loadJob: Job? = null
    /** Clears the offer when its `endsAt` passes while Home is open. */
    private var expiry: Job? = null

    /**
     * Loads unless the server answered less than [HomeOfferRules.RELOAD_AFTER_MS] ago (either way: a
     * failing route isn't asked again on every return to Home) or a load is running.
     */
    fun loadIfStale(now: Instant = clock()): Job? {
        val last = askedAt
        if (last != null && Duration.between(last, now).toMillis() < HomeOfferRules.RELOAD_AFTER_MS) return null
        loadJob?.takeIf { it.isActive }?.let { return it }
        return load()
    }

    /** Asks the server now. */
    fun load(): Job {
        loadJob?.cancel()
        generation += 1
        val started = generation
        val job = scope.launch {
            try {
                val response = api.get<HomeAnnouncementResponse>(HomeOfferRules.PATH)
                if (started != generation) return@launch
                askedAt = clock()
                show(response.offer())
            } catch (e: CancellationException) {
                // A load cut short (Home went away, or a newer load) keeps what's showing.
                throw e
            } catch (e: Exception) {
                if (started != generation) return@launch
                askedAt = clock()
                show(null)
            }
        }
        loadJob = job
        return job
    }

    private fun show(next: HomeAnnouncement?) {
        expiry?.cancel()
        expiry = null
        val ends = next?.endsAtInstant
        if (next == null || ends == null) {
            announcement = next
            return
        }
        val millis = Duration.between(clock(), ends).toMillis()
        if (millis <= 0) {
            announcement = null
            return
        }
        announcement = next
        // Wake at the end (at most a day at a time, then look again).
        expiry = scope.launch {
            delay(minOf(millis, DAY_MS))
            show(announcement)
        }
    }

    private companion object {
        const val DAY_MS: Long = 86_400_000
    }
}
