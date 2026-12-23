package space.yardstore.app.core.activity

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.Serializable
import space.yardstore.app.core.models.Product
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod

/** GET and PATCH /api/activity/settings. */
@Serializable
data class ActivitySettings(val personalPicks: Boolean = true)

@Serializable
private data class ActivityBody(val events: List<ActivityEvent>)

/**
 * What Yard learns from this app about what the shopper likes, in one place (Docs/activity.md):
 * the [recorder] for views, pieces seen, searches and shares; the [funnel] steps; the three
 * opinions; the Personal picks switch and Clear my activity. One for the app, in `AppContainer`;
 * screens reach it through [LocalActivityCenter]. Views, shares and searches come from shopper screens
 * only: Studio and Admin have no [ActivityPlaceHost], and previews no center at all.
 */
@Stable
class ActivityCenter(
    private val api: APIClient,
    /** A background scope that lives as long as the app: encoding and sending happen there. */
    background: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    /** A clock that never jumps, for how long something was in front. */
    internal val elapsed: () -> Long = SystemClock::elapsedRealtime,
    /** Clear my activity also empties the app's own list of pieces already shown in Home. */
    private val onCleared: () -> Unit = {},
) {
    val recorder = ActivityRecorder(background, now) { body ->
        try {
            api.send(HTTPMethod.POST, PATH, body)
        } catch (e: APIError) {
            if (e.isNotFound) throw ActivityRecorder.Unsupported()
            throw e
        }
    }
    val funnel = FunnelReporter(background, now) { api.send(HTTPMethod.POST, "/api/funnel", it) }
    val trail = ActivityTrail()
    private val searches = SearchReports(now, recorder::record)

    /** Bumped when For You must start over with a new seed (Personal picks switched, activity cleared). */
    var feedVersion: Int by mutableIntStateOf(0)
        private set

    /** Pieces marked "Not for me" in this run of the app, each with its place in the order they were marked. */
    private var notForMe: Map<String, Int> by mutableStateOf(emptyMap())
    /** How many pieces have been marked so far. */
    internal var marks = 0
        private set

    private var shopperId: String? = null

    fun record(event: ActivityEvent) = recorder.record(event)

    /** A search was made, or a result of it opened. */
    fun searched(query: String, results: Int? = null, categorySlug: String? = null) = searches.search(query, results, categorySlug)

    /** The app is leaving the screen. */
    fun flush() = recorder.flush()

    // region Opinions

    /**
     * "More like this", "Not for me" or its Undo, sent at once. Throws [APIError]; a 404 means the
     * server is an older one.
     */
    suspend fun say(kind: ActivityKind, productId: String) {
        val event = ActivityEvent.opinion(kind, productId).copy(at = Instant.ofEpochMilli(now()).toString())
        api.send(HTTPMethod.POST, PATH, ActivityBody(listOf(event)))
        when (kind) {
            ActivityKind.NotForMe -> notForMe = notForMe + (productId to marks++)
            ActivityKind.UndoNotForMe -> notForMe = notForMe - productId
            else -> Unit
        }
    }

    /** The pieces marked "Not for me" since [mark] (what [marks] was when a list was opened). */
    internal fun notForMeSince(mark: Int): Set<String> = notForMe.filterValues { it >= mark }.keys

    // endregion

    // region Personal picks

    /** The switch in Settings (signed in). Throws [APIError]. */
    suspend fun personalPicks(): Boolean {
        val on = api.get<ActivitySettings>("$PATH/settings").personalPicks
        recorder.collects = on
        return on
    }

    /** Saves the switch. Off: what is waiting is dropped before anything else. For You starts over either way. */
    suspend fun setPersonalPicks(on: Boolean): Boolean {
        val before = recorder.collects
        if (!on) recorder.collects = false
        val saved = try {
            api.patch<ActivitySettings>("$PATH/settings", mapOf("personalPicks" to on)).personalPicks
        } catch (e: Throwable) {
            recorder.collects = before
            throw e
        }
        recorder.collects = saved
        feedVersion += 1
        return saved
    }

    /** Clear my activity: what is waiting here, what the server kept, and what Home remembers having shown. */
    suspend fun clear() {
        recorder.drop()
        api.send(HTTPMethod.DELETE, PATH)
        recorder.drop()
        searches.forget()
        notForMe = emptyMap()
        onCleared()
        feedVersion += 1
    }

    // endregion

    /**
     * Who is signed in changed. Signing in keeps what is waiting (it joins the account); signing out
     * or changing accounts forgets everything, and the last person's For You doesn't stay either.
     */
    fun accountChanged(shopperId: String?) {
        val before = this.shopperId
        this.shopperId = shopperId
        if (before == shopperId) return
        if (before != null) {
            forget()
            feedVersion += 1
        }
        recorder.collects = true
    }

    /** Signing out: nothing of this person stays in memory. */
    fun forget() {
        recorder.drop()
        searches.forget()
        notForMe = emptyMap()
        FunnelFlow.entries.forEach(funnel::startOver)
    }

    private companion object {
        const val PATH = "/api/activity"
    }
}

/** The app's [ActivityCenter]; null in previews and tests, where nothing is recorded. */
val LocalActivityCenter = staticCompositionLocalOf<ActivityCenter?> { null }

/** Remembers, for as long as a screen is on its back stack, how many pieces were marked before it was opened. */
private class ListOpened(val mark: Int) : ViewModel()

/**
 * [items] without the pieces marked "Not for me" since this list was opened: the tile goes at once
 * from every list that is already open, and comes back with Undo. A list opened later shows what
 * the server answers. Not for Saved, which is the shopper's own list.
 */
@Composable
fun <T> withoutNotForMe(items: List<T>, productId: (T) -> String?): List<T> {
    val activity = LocalActivityCenter.current ?: return items
    val opened = viewModel(key = "opened-list") { ListOpened(activity.marks) }
    val gone = activity.notForMeSince(opened.mark)
    return remember(items, gone) { if (gone.isEmpty()) items else items.filter { productId(it) !in gone } }
}

@Composable
fun withoutNotForMe(products: List<Product>): List<Product> = withoutNotForMe(products) { it.id }
