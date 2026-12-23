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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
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
 * only: Studio and Admin have no [ActivityPlaceHost], and previews no center at all. Main thread only,
 * apart from the recorder's own work.
 */
@Stable
class ActivityCenter(
    private val api: APIClient,
    /** A background scope that lives as long as the app: encoding and sending happen there. */
    background: CoroutineScope,
    /**
     * On the main thread and as long as the app: for an opinion, a switch or an answer that must
     * finish, and say how it went, after its screen has gone.
     */
    val saveScope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    /** A clock that never jumps, for how long something was in front. */
    internal val elapsed: () -> Long = SystemClock::elapsedRealtime,
    /** Clear my activity also empties the app's own list of pieces already shown in Home. */
    private val onCleared: () -> Unit = {},
    /** Hears what [picks] becomes: Home keeps no such list while it is off. */
    private val onPicks: (Boolean?) -> Unit = {},
) {
    private val main = saveScope.coroutineContext.minusKey(Job)

    val recorder = ActivityRecorder(background, now) { body ->
        if (!withContext(main) { mayCollect() }) return@ActivityRecorder
        try {
            api.send(HTTPMethod.POST, PATH, body)
        } catch (e: APIError) {
            if (e.isNotFound) withContext(main) { olderServer() }
            throw e
        }
    }
    val funnel = FunnelReporter(background, now) { api.send(HTTPMethod.POST, "/api/funnel", it) }
    val trail = ActivityTrail()
    private val searches = SearchReports(now, recorder::record)

    /** False once the server answered that it has no `/api/activity` (an older one): what needs it stays away for the rest of this run. */
    var isSupported: Boolean by mutableStateOf(true)
        private set

    /**
     * Personal picks, as far as this app knows: null until the server has said. Until then what
     * happens waits in memory; while it is false nothing is collected. Signed out there is no switch: true.
     */
    var picks: Boolean? by mutableStateOf(null)
        private set

    /** Bumped when For You must start over with a new seed (Personal picks switched, activity cleared). */
    var feedVersion: Int by mutableIntStateOf(0)
        private set

    /** Goes up each time everything collected so far is forgotten; what was counted before then is never sent. */
    internal var forgotten = 0
        private set

    /** Pieces marked "Not for me" in this run of the app, each with its place in the order they were marked. */
    private var notForMe: Map<String, Int> by mutableStateOf(emptyMap())
    /** The same as the server has it: what a piece goes back to when an opinion isn't saved. */
    private val saved = HashMap<String, Int?>()
    /** How many pieces have been marked so far. */
    internal var marks = 0
        private set

    private var shopperId: String? = null
    /** Goes up when the switch is tapped or the account changes: an older answer about it no longer counts. */
    private var changes = 0
    /** One call about the switch at a time, so none reads it while it is being saved. */
    private val switch = Mutex()
    /** Opinions reach the server in the order they were given. */
    private val inOrder = Mutex()

    fun record(event: ActivityEvent) = recorder.record(event)

    /** A search was made, or a result of it opened. */
    fun searched(query: String, results: Int? = null, categorySlug: String? = null) = searches.search(query, results, categorySlug)

    /** The app is leaving the screen. */
    fun flush() = recorder.flush()

    // region Opinions

    /**
     * "More like this", "Not for me" or its Undo, sent at once; the piece leaves the open lists (or
     * comes back) with the tap. False: Personal picks is off, and nothing was sent. [asksSetting]:
     * read the switch first (signed in). Throws [APIError]; then everything is as it was before the tap.
     */
    suspend fun say(kind: ActivityKind, productId: String, asksSetting: Boolean = false): Boolean {
        val event = ActivityEvent.opinion(kind, productId).copy(at = Instant.ofEpochMilli(now()).toString())
        val mark = if (kind == ActivityKind.NotForMe) marks++ else null
        val before = forgotten
        var sent = false
        hide(productId, mark)
        try {
            inOrder.withLock {
                if (asksSetting && !personalPicks()) return false
                // Signed out or cleared while it waited: it must not be sent for whoever comes next.
                if (forgotten != before) throw CancellationException("Forgotten")
                orOlderServer { api.send(HTTPMethod.POST, PATH, ActivityBody(listOf(event))) }
                sent = true
            }
        } finally {
            if (forgotten == before) {
                if (sent) saved[productId] = mark else if (notForMe[productId] == mark) hide(productId, saved[productId])
            }
        }
        return true
    }

    private fun hide(productId: String, mark: Int?) {
        notForMe = if (mark == null) notForMe - productId else notForMe + (productId to mark)
    }

    /** The pieces marked "Not for me" since [mark] (what [marks] was when a list was opened). */
    internal fun notForMeSince(mark: Int): Set<String> = notForMe.filterValues { it >= mark }.keys

    // endregion

    // region Personal picks

    /** Reads the switch (signed in). Throws [APIError]. */
    suspend fun personalPicks(): Boolean = switch.withLock { readPicks() }

    private suspend fun readPicks(): Boolean {
        val change = changes
        val on = orOlderServer { api.get<ActivitySettings>("$PATH/settings") }.personalPicks
        // Switched, or somebody else, since it was asked: that counts, not this answer.
        if (change != changes) return picks ?: on
        know(on)
        return on
    }

    /** Before a batch goes. A switch nobody has read yet is read first; when it can't be, the batch is dropped. */
    private suspend fun mayCollect(): Boolean = picks ?: switch.withLock { picks ?: readPicks() }

    /** Signed in: reads the switch in the background, once. When that fails, the next batch asks. */
    fun askPicks() {
        saveScope.launch {
            try {
                mayCollect()
            } catch (_: APIError) {
            }
        }
    }

    /**
     * Saves the switch. Off counts from the tap: what is waiting is dropped before anything else.
     * For You starts over either way. Throws [APIError] when it isn't saved.
     */
    suspend fun setPersonalPicks(on: Boolean): Boolean {
        val before = picks
        val change = ++changes
        if (!on) know(false)
        return switch.withLock {
            val kept = try {
                orOlderServer { api.patch<ActivitySettings>("$PATH/settings", mapOf("personalPicks" to on)) }.personalPicks
            } catch (e: APIError) {
                // Refused: as it was. No answer: it may have been saved, so it is read again before anything is sent.
                if (!on && change == changes) know(before.takeIf { e.status > 0 })
                throw e
            }
            if (change == changes) know(kept)
            feedVersion += 1
            kept
        }
    }

    /** What [picks] is from now on. */
    internal fun know(on: Boolean?) {
        // Nothing from before or during the time it was off is kept or counted.
        if (on == false || picks == false) forgetActivity()
        picks = on
        recorder.collects = on != false
        onPicks(on)
    }

    /** Clear my activity: what is waiting here, what the server kept, and what Home remembers having shown. */
    suspend fun clear() {
        recorder.drop()
        orOlderServer { api.send(HTTPMethod.DELETE, PATH) }
        forgetActivity()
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
        // The first answer after launch counts too: signed out there is no switch to wait for.
        if (before == shopperId && (shopperId != null || picks != null)) return
        changes += 1
        if (before != null && before != shopperId) {
            forget()
            feedVersion += 1
        }
        know(if (shopperId == null) true else null)
    }

    /** Signing out: nothing of this person stays in memory. */
    fun forget() {
        forgetActivity()
        FunnelFlow.entries.forEach(funnel::startOver)
    }

    private fun forgetActivity() {
        forgotten += 1
        recorder.drop()
        searches.forget()
        notForMe = emptyMap()
        saved.clear()
    }

    private inline fun <T> orOlderServer(call: () -> T): T = try {
        call()
    } catch (e: APIError) {
        if (e.isNotFound) olderServer()
        throw e
    }

    private fun olderServer() {
        recorder.stop()
        isSupported = false
        // It has no switch to wait for either.
        onPicks(picks != false)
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
