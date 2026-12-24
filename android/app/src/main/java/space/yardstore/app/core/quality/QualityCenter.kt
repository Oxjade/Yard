package space.yardstore.app.core.quality

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import coil3.EventListener
import coil3.request.ErrorResult
import coil3.request.ImageRequest
import coil3.request.NullRequestDataException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import space.yardstore.app.BuildConfig
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.BatchSender
import space.yardstore.app.core.networking.HTTPMethod
import space.yardstore.app.core.networking.RequestEnd
import space.yardstore.app.core.networking.RequestWatcher

/**
 * Where Yard works well in this app and where people run into trouble, noticed by itself
 * (Docs/quality.md): how long each screen took and how long it was in front, requests that failed or
 * took too long, photos that didn't come, taps that did nothing, crashes and freezes. One for the
 * app, in `AppContainer`. It is told things from any thread, keeps them in memory, and sends them to
 * `POST /api/quality` in batches on [scope]; nobody ever waits for it, and what fails is dropped.
 */
class QualityCenter internal constructor(
    private val scope: CoroutineScope,
    private val app: String = QualityWords.app(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
    private val crashes: QualityCrashes? = null,
    private val isOnline: () -> Boolean = { true },
    /** A clock that never jumps: the one touches are timed with. */
    internal val now: () -> Long = SystemClock::uptimeMillis,
    private val later: (Long, () -> Unit) -> Unit = { ms, then -> Handler(Looper.getMainLooper()).postDelayed(then, ms) },
    private val send: suspend (String) -> Unit,
) : RequestWatcher {
    private val batches = BatchSender<QualityReport>(scope, bodies = { QualityBatches.bodies(app, it) }, send = ::post)

    private val lock = Any()
    private val tracker = QualityTracker(object : QualityTracker.Out {
        override fun add(report: QualityReport) = batches.change { if (it.size < MAX_WAITING) it += report }

        override fun takeBack(report: QualityReport): Boolean {
            var found = false
            batches.change { waiting -> found = waiting.removeAll { it === report } }
            return found
        }

        override fun onScreen(path: String) = keep(path)
    })

    internal val taps = TapWatcher(later) { synchronized(lock) { tracker.problem(QualityKind.Stuck, now()) } }

    private suspend fun post(body: String) {
        try {
            send(body)
        } catch (e: APIError) {
            if (e.isNotFound) batches.stop()
            throw e
        }
    }

    // region The app

    /** Tells how earlier runs ended, if they ended badly. Once, when the app starts. */
    fun start() {
        val crashes = crashes ?: return
        scope.launch {
            val endings = runCatching { crashes.endings() }.getOrDefault(emptyList())
            if (endings.isEmpty()) return@launch
            // Tried once now; what doesn't arrive waits on disk for the next start.
            runCatching {
                endings.groupBy({ it.app }, { it.problem }).forEach { (version, problems) ->
                    QualityBatches.bodies(version, problems).forEach { post(it) }
                }
                crashes.forgetEndings()
            }
        }
    }

    /** The app comes on screen: from here on an end is one the person sees. */
    fun appOpening() {
        crashes?.isInFront = true
        if (crashes != null && crashes.screen == null) keep("/")
    }

    fun appShown() = synchronized(lock) { tracker.appShown(now()) }

    /** Something is in front of the app, or it is about to be left. */
    fun appCovered() = happens { tracker.appCovered(it) }

    /** The app was left: its visits end and go at once. */
    fun appLeft() {
        synchronized(lock) { tracker.appLeft(now()) }
        crashes?.isInFront = false
        batches.flush()
    }

    /** Sends what is waiting now. Returns at once. */
    fun flush() = batches.flush()

    private fun keep(path: String) {
        val crashes = crashes ?: return
        if (crashes.screen == path) return
        crashes.screen = path
        scope.launch { runCatching { crashes.keepScreen(path) } }
    }

    // endregion

    // region Screens (QualityScreens.kt)

    internal fun show(layer: QualityLayer, screen: QualityScreen) = happens { tracker.show(layer, screen.place, screen.openedAt, it) }

    internal fun hide(layer: QualityLayer) = happens { tracker.hide(layer, it) }

    /** A placeholder shows on [place]: its content isn't there yet. */
    internal fun placeholderShown(place: QualityPlace) = synchronized(lock) { tracker.placeholderShown(place, now()) }

    internal fun placeholderGone(place: QualityPlace) {
        val at = now()
        if (!synchronized(lock) { tracker.placeholderGone(place) }) return
        // A moment later it is known whether the content came or the whole screen went.
        later(A_MOMENT_MS) { synchronized(lock) { tracker.look(at) } }
        later(QualityTracker.SETTLE_MS) { synchronized(lock) { tracker.look(now()) } }
    }

    private inline fun happens(what: (Long) -> Unit) {
        val at = now()
        taps.happened(at)
        synchronized(lock) { what(at) }
    }

    // endregion

    // region What goes wrong

    /** A frame was drawn. */
    fun somethingDrawn() = taps.happened(now())

    override fun started(method: String, path: String): ((RequestEnd) -> Unit)? {
        if (!path.startsWith("/api/") || UNWATCHED.any { path == it || path.startsWith("$it/") }) return null
        val at = now()
        taps.happened(at)
        val request = synchronized(lock) { tracker.requestStarted(method, path, at) }
        return { end ->
            val online = end is RequestEnd.Answered || end == RequestEnd.Cancelled || isOnline()
            synchronized(lock) { tracker.requestEnded(request, end, online, now()) }
        }
    }

    /** For the app's one image loader. */
    internal val photos = EventListener.Factory { Photo() }

    /** One photo on its way. */
    private inner class Photo : EventListener() {
        private var startedAfter = 0

        override fun onStart(request: ImageRequest) {
            startedAfter = photoStarted()
        }

        override fun onError(request: ImageRequest, result: ErrorResult) {
            if (result.throwable is NullRequestDataException || !request.data.toString().startsWith("http")) return
            scope.launch { photoFailed(startedAfter) }
        }
    }

    /** How often the app had been covered by then. */
    internal fun photoStarted(): Int = synchronized(lock) { tracker.timesCovered }

    /** Not one that was cut off because the app was put away meanwhile. */
    internal fun photoFailed(startedAfter: Int) {
        if (isOnline()) synchronized(lock) { if (tracker.timesCovered == startedAfter) tracker.problem(QualityKind.Photo, now()) }
    }

    // endregion

    companion object {
        const val PATH = "/api/quality"
        /** Offline for long: what comes after this many isn't kept. */
        private const val MAX_WAITING = 200
        /** Longer than a screen needs to go, a few frames. */
        private const val A_MOMENT_MS = 100L

        /** What the app sends by itself in the background, and photos (they have their own listener). */
        private val UNWATCHED = listOf(PATH, "/api/activity", "/api/funnel", "/api/signals", "/api/app/attest", "/api/media")

        fun create(context: Context, api: APIClient, scope: CoroutineScope, crashes: QualityCrashes?) = QualityCenter(
            scope = scope,
            crashes = crashes,
            isOnline = { isOnline(context) },
        ) { api.send(HTTPMethod.POST, PATH, it) }

        /** The device says it has the internet. When it can't tell, it is taken as offline: nothing is reported. */
        private fun isOnline(context: Context): Boolean = runCatching {
            val manager = context.getSystemService(ConnectivityManager::class.java)
            val network = manager.getNetworkCapabilities(manager.activeNetwork)
            network != null && network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                network.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        }.getOrDefault(false)
    }
}
