package space.yardstore.app.features.home

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import space.yardstore.app.core.Config
import space.yardstore.app.features.auth.AuthOnboarding

// For you, made yours: what the shopper picked in Welcome or You › Settings › Your interests
// (category slugs and looks, kept on this device under the `AuthOnboarding` keys) goes with every
// For you request, and a "Make For You yours" card at the top of For you asks for picks while there
// are none. Pure rules here; HomeFeedModel and HomeView wire them. Mirrors `HomeInterests.swift`,
// same rules and numbers.

/**
 * The picks saved on this device: category slugs (`yard.interests`) and looks (`yard.aesthetics`).
 * Blank and repeated values are dropped; the first occurrence keeps its place. iOS `HomePicks`.
 */
class HomePicks(interests: List<String>, looks: List<String>) {
    val interests: List<String> = cleaned(interests)
    val looks: List<String> = cleaned(looks)

    val isEmpty: Boolean get() = interests.isEmpty() && looks.isEmpty()

    override fun equals(other: Any?): Boolean =
        other is HomePicks && other.interests == interests && other.looks == looks

    override fun hashCode(): Int = 31 * interests.hashCode() + looks.hashCode()

    override fun toString(): String = "HomePicks(interests=$interests, looks=$looks)"

    companion object {
        val Empty: HomePicks = HomePicks(emptyList(), emptyList())

        /** From the stored comma-separated strings (`AuthOnboarding.INTERESTS_KEY` / `AESTHETICS_KEY`). */
        fun fromStored(interests: String, looks: String): HomePicks =
            HomePicks(AuthOnboarding.split(interests), AuthOnboarding.split(looks))

        /** The picks saved on this device right now (empty without preferences: unit tests). */
        fun stored(): HomePicks = fromStored(AuthOnboarding.interests, AuthOnboarding.aesthetics)

        private fun cleaned(values: List<String>): List<String> {
            val seen = HashSet<String>()
            return values.map { it.trim() }.filter { it.isNotEmpty() && seen.add(it) }
        }
    }
}

/** One try at a For you page: `sort=fresh` (with the picks, when there are any) or `sort=new`. */
data class HomeForYouRequest(val fresh: Boolean, val picks: HomePicks)

/**
 * What to send after the server answered 400 to [request]: first the same `sort=fresh` page
 * without `interests`/`looks` (a server that refuses them), then `sort=new` (an older server without
 * `sort=fresh`). Null when there is nothing left to try: the error stands. iOS
 * `HomeFeedOrder.retryAfterBadRequest`.
 */
fun HomeFeedOrder.retryAfterBadRequest(request: HomeForYouRequest): HomeForYouRequest? = when {
    request.fresh && !request.picks.isEmpty -> HomeForYouRequest(fresh = true, picks = HomePicks.Empty)
    request.fresh -> HomeForYouRequest(fresh = false, picks = HomePicks.Empty)
    else -> null
}

/**
 * Whether For you should start over: it was asked for with other picks than the ones saved now
 * (Your interests saved, Welcome finished). Never for a feed that hasn't been asked for.
 */
fun HomeFeedOrder.picksChanged(loadedWith: HomePicks?, now: HomePicks): Boolean =
    loadedWith != null && loadedWith != now

/**
 * The "Make For You yours" card at the top of For you: shown while this device has no picks and the
 * card wasn't put off with "Not now" in the last 14 days. Signed in or out. iOS `HomeInterestsPrompt`.
 */
object HomeInterestsPrompt {
    /** Preferences key: when "Not now" was tapped (seconds since 1970; 0 = never). */
    const val DISMISSED_AT_KEY = "yard.home.interestsCardDismissedAt"
    /** How long "Not now" keeps the card away (14 days). */
    const val SNOOZE_SECONDS: Long = 14 * 86_400

    const val TITLE = "Make For You yours"
    const val MESSAGE = "Pick what you're into and we'll show more of it."
    const val PICK = "Pick"
    const val NOT_NOW = "Not now"

    /** [dismissedAtSeconds] is 0 when never dismissed. */
    fun shouldShow(picks: HomePicks, dismissedAtSeconds: Long, nowSeconds: Long): Boolean {
        if (!picks.isEmpty) return false
        if (dismissedAtSeconds > 0 && nowSeconds - dismissedAtSeconds < SNOOZE_SECONDS) return false
        return true
    }

    private val prefs: SharedPreferences? get() = Config.preferences

    /** Bumped by every "Not now" (snapshot state: reading it in Compose follows [dismissedAtSeconds]). */
    var dismissals: Int by mutableIntStateOf(0)
        private set

    /** When "Not now" was last tapped on this device (seconds since 1970; 0 = never). */
    var dismissedAtSeconds: Long
        get() = prefs?.getLong(DISMISSED_AT_KEY, 0L) ?: 0L
        set(value) {
            prefs?.edit()?.putLong(DISMISSED_AT_KEY, value)?.apply()
            dismissals++
        }

    /** "Not now": the card stays away for 14 days from [nowSeconds]. */
    fun notNow(nowSeconds: Long = nowSeconds()) {
        dismissedAtSeconds = nowSeconds
    }

    /** Whether the card shows on this device now (its picks, its last "Not now"). */
    fun showsNow(nowSeconds: Long = nowSeconds()): Boolean =
        shouldShow(HomePicks.stored(), dismissedAtSeconds, nowSeconds)

    fun nowSeconds(): Long = System.currentTimeMillis() / 1000
}
