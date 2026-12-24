package space.yardstore.app.core.quality

import java.util.EnumMap
import space.yardstore.app.core.networking.RequestEnd

/** One screen in one spot of the app: a stack can hold two products, and each is its own place. */
data class QualityPlace(val key: String, val path: String)

/**
 * The parts of the app, from back to front. The front one that shows a screen is what the person sees.
 * [covers]: it only lies over the part under it, whose visit goes on afterwards; the others take its place.
 */
enum class QualityLayer(val covers: Boolean = true) {
    Shopper(covers = false),
    Studio(covers = false),
    /** Quick add and the payout account, over Studio's tabs. */
    StudioFlow,
    Role,
    Application,
    Admin,
    Sheet,
}

/**
 * Turns what happens in the app into visits and problems. Knows nothing of Android: every call says
 * when it happened, on a clock that never jumps. One call at a time ([QualityCenter] sees to that).
 *
 * A visit begins when a screen comes to the front and ends when another takes its place or the app is
 * left. What only covers a screen ([QualityLayer.covers]) lets its visit wait, and go on afterwards.
 */
internal class QualityTracker(private val out: Out) {
    interface Out {
        fun add(report: QualityReport)
        /** Takes a report back that hasn't left yet; false: it has. */
        fun takeBack(report: QualityReport): Boolean
        /** The screen now in front. */
        fun onScreen(path: String)
    }

    /** What is known about a place's content, visited or not. */
    class Content {
        /** How many placeholders show there now (`Modifier.countsAsPlaceholder`). */
        var placeholders = 0
        var wasThere = false
    }

    class Visit(val place: QualityPlace, private val content: Content) {
        private var front = 0L
        private var since: Long? = null

        // When was the content there?
        private var isOpening = true
        private var hasWaited = false
        /** The time in front when the last placeholder went; null while one shows. */
        private var clearFrom: Long? = null
        private var ms: Long? = null

        val bad = LinkedHashSet<QualityKind>()
        val told = HashSet<QualityProblem>()
        val isSlow get() = (ms ?: 0) > SLOW_SCREEN_MS

        fun inFront(at: Long) = front + (since?.let { (at - it).coerceAtLeast(0) } ?: 0)
        fun uncover(at: Long) {
            if (since == null) since = at
        }
        fun cover(at: Long) {
            front = inFront(at)
            since = null
        }

        /** Whether the content is there by now. */
        fun look(at: Long) {
            if (!isOpening) return
            val time = inFront(at)
            val clear = clearFrom
            when {
                clear != null && time - clear >= SETTLE_MS -> contentCame(clear)
                content.placeholders > 0 -> {
                    hasWaited = true
                    clearFrom = null
                }
                clear == null -> clearFrom = time
            }
        }

        private fun contentCame(after: Long) {
            isOpening = false
            // Without a wait it needed nothing, or it was still there from the last time and nothing was opened.
            ms = if (hasWaited) after else if (content.wasThere) null else 0
            content.wasThere = true
        }

        /** They left: how long the content took, or how long they waited for it if that was long; null: not known. */
        fun finish(at: Long): Long? {
            val waited = inFront(at)
            if (isOpening) clearFrom?.let(::contentCame)
            if (isOpening && waited > SLOW_SCREEN_MS) ms = waited
            return ms
        }
    }

    /** A request on its way, and the visit it was made in. */
    class Request(val method: String, val path: String, val startedAt: Long) {
        var visit: Visit? = null
        /** The app wasn't in front all the while. */
        var wasHidden = false
    }

    private class Left(val visit: Visit, val report: QualityVisit, val at: Long)

    private val layers = EnumMap<QualityLayer, Pair<QualityPlace, Long>>(QualityLayer::class.java)
    private var lastChange = Long.MIN_VALUE
    private var appShown = false
    /** How often the app has been covered or left. */
    var timesCovered = 0
        private set
    /** The visits that aren't over: [front] and those it only covers. */
    private val open = mutableListOf<Visit>()
    private var front: Visit? = null
    private var left: Left? = null
    private val onTheirWay = LinkedHashSet<Request>()
    /** By place, those used last. */
    private val contents = object : LinkedHashMap<String, Content>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Content>?) = size > KNOWN_PLACES
    }
    private val lastHour = ArrayDeque<Long>()

    // region Screens

    /** [layer] shows [place], since [openedAt] (when it began to be built, which can be a moment ago). */
    fun show(layer: QualityLayer, place: QualityPlace, openedAt: Long, at: Long) {
        if (layers[layer]?.first == place) return
        layers[layer] = place to openedAt
        settle(at)
    }

    /** [layer] shows nothing any more. */
    fun hide(layer: QualityLayer, at: Long) {
        val (place) = layers.remove(layer) ?: return
        settle(at)
        // Closed: the next time it is opened anew. (While the app isn't shown it only starts again in place.)
        if (layer.covers && appShown) contents.remove(place.key)
    }

    fun appShown(at: Long) {
        appShown = true
        settle(at)
    }

    /** Something else is in front of the app, or it is about to be left: the clocks stop. */
    fun appCovered(at: Long) {
        appShown = false
        timesCovered += 1
        front?.cover(at)
        lastChange = at
        onTheirWay.forEach { it.wasHidden = true }
    }

    /** The app was left: the visits end. */
    fun appLeft(at: Long) {
        appCovered(at)
        open.forEach { end(it, at) }
        open.clear()
        front = null
        left = null
    }

    private fun settle(at: Long) {
        val since = lastChange
        lastChange = at
        if (!appShown) return
        val (place, builtAt) = layers.values.lastOrNull() ?: return
        val before = front
        val isSame = before?.place == place
        val openedAt = if (!isSame && builtAt > since) builtAt.coerceAtMost(at) else at

        // Asked for while the new screen was being built, a moment before this call, or the last time it was here.
        val itsOwn = if (isSame) emptyList() else onTheirWay.filter { it.visit?.place == place || (it.visit === before && it.startedAt >= openedAt) }

        val standing = standing()
        open.filter { it.place !in standing }.forEach { end(it, openedAt) }
        open.removeAll { it.place !in standing }
        if (!isSame) before?.cover(openedAt)
        val visit = open.find { it.place == place }
            ?: (backAgain(place, openedAt) ?: Visit(place, contents.getOrPut(place.key, ::Content))).also { open += it }
        front = visit
        visit.uncover(openedAt)
        look(visit, at)
        if (isSame) return
        itsOwn.forEach { it.visit = visit }
        out.onScreen(place.path)
    }

    /** The screen in front and those that only lie under it. */
    private fun standing(): List<QualityPlace> {
        val fromTheFront = layers.entries.reversed()
        val last = fromTheFront.indexOfFirst { !it.key.covers }
        return fromTheFront.subList(0, if (last < 0) fromTheFront.size else last + 1).map { it.value.first }
    }

    /** Only passed another screen (a fast switch and back): the visit goes on as if it hadn't. */
    private fun backAgain(place: QualityPlace, at: Long): Visit? {
        val before = left?.takeIf { it.visit.place == place && at - it.at < PASSING_MS } ?: return null
        left = null
        return before.visit.takeIf { out.takeBack(before.report) }
    }

    private fun end(visit: Visit, at: Long) {
        visit.cover(at)
        val shownFor = visit.inFront(at)
        // Nobody looks at a screen for so short a time: it was only passed.
        if (shownFor < PASSING_MS && visit.bad.isEmpty()) return
        val ms = visit.finish(at)
        tellIfSlow(visit, at)
        val report = QualityVisit(
            path = visit.place.path,
            ms = ms?.coerceAtMost(MAX_MS)?.toInt(),
            seconds = ((shownFor + 500) / 1000).coerceAtMost(MAX_SECONDS).toInt(),
            bad = visit.bad.toList(),
        )
        out.add(report)
        left = Left(visit, report, at)
    }

    // endregion

    // region Is the content there?

    /** A placeholder shows on [place], where its content isn't yet. */
    fun placeholderShown(place: QualityPlace, at: Long) {
        contents.getOrPut(place.key, ::Content).placeholders += 1
        look(at)
    }

    /** It is gone. True: it was the last one, and the content is there unless the whole screen went. */
    fun placeholderGone(place: QualityPlace): Boolean {
        val content = contents[place.key]?.takeIf { it.placeholders > 0 } ?: return false
        content.placeholders -= 1
        return content.placeholders == 0
    }

    fun look(at: Long) = open.forEach { look(it, at) }

    private fun look(visit: Visit, at: Long) {
        visit.look(at)
        tellIfSlow(visit, at)
    }

    private fun tellIfSlow(visit: Visit, at: Long) {
        if (visit.isSlow) problem(visit, QualityKind.Slow, "screen", null, at)
    }

    // endregion

    // region Requests

    fun requestStarted(method: String, path: String, at: Long): Request {
        val request = Request(method, path, at)
        onTheirWay += request
        request.wasHidden = !appShown
        request.visit = front
        return request
    }

    /** [online]: whether the device said it is, if nothing came back. */
    fun requestEnded(request: Request, end: RequestEnd, online: Boolean, at: Long) {
        if (!onTheirWay.remove(request)) return
        val visit = request.visit ?: return
        val status = (end as? RequestEnd.Answered)?.status
        val code = when (end) {
            is RequestEnd.Answered -> if (end.status in 500..599 || end.status == 408 || end.status == 429) "http_${end.status}" else null
            RequestEnd.TimedOut -> "timeout"
            RequestEnd.NoAnswer -> "network"
            RequestEnd.Cancelled -> null
        }
        val api = QualityWords.api(request.method, request.path)
        val unfelt = status == null && (request.wasHidden || !online)
        when {
            code != null && !unfelt -> problem(visit, QualityKind.Failed, code, api, at)
            status != null && !request.wasHidden && at - request.startedAt > SLOW_REQUEST_MS -> problem(visit, QualityKind.Slow, "request", api, at)
        }
    }

    // endregion

    /** Something else went wrong on the screen in front: a photo that didn't come, taps that did nothing. */
    fun problem(kind: QualityKind, at: Long) {
        if (appShown) front?.let { problem(it, kind, null, null, at) }
    }

    private fun problem(visit: Visit, kind: QualityKind, code: String?, api: String?, at: Long) {
        visit.bad += kind
        val problem = QualityProblem(kind, visit.place.path, code, api)
        if (problem in visit.told || visit.told.size >= MAX_A_VISIT) return
        visit.told += problem
        while (lastHour.isNotEmpty() && lastHour.first() <= at - HOUR_MS) lastHour.removeFirst()
        if (lastHour.size >= MAX_AN_HOUR) return
        lastHour.addLast(at)
        out.add(problem)
    }

    companion object {
        /** Content is there once no placeholder has shown for this long: one part often loads after another. */
        const val SETTLE_MS = 500L
        /** Shorter than this, a screen was only passed on the way to another. */
        const val PASSING_MS = 300L
        const val SLOW_SCREEN_MS = 4_000L
        const val SLOW_REQUEST_MS = 8_000L
        const val MAX_MS = 120_000L
        const val MAX_SECONDS = 3_600L
        const val MAX_A_VISIT = 10
        const val MAX_AN_HOUR = 50
        private const val HOUR_MS = 3_600_000L
        private const val KNOWN_PLACES = 50
    }
}
