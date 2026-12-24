package space.yardstore.app.core.quality

import java.util.EnumMap
import space.yardstore.app.core.networking.RequestEnd

/**
 * One screen in one spot of the app: a stack can hold two products, and each is its own place.
 * [timed]: how long its content takes can be told from its requests (not so for a page of the website).
 */
data class QualityPlace(val key: String, val path: String, val timed: Boolean = true)

/** The parts of the app, from back to front. The front one that shows a screen is what the person sees. */
enum class QualityLayer { Shopper, Studio, Role, Application, Admin, Sheet }

/**
 * Turns what happens in the app into visits and problems. Knows nothing of Android: every call says
 * when it happened, on a clock that never jumps. One call at a time ([QualityCenter] sees to that).
 *
 * A visit begins when a screen comes to the front and ends when another takes its place or the app is
 * left. A sheet only covers the screen under it: that visit waits, and goes on afterwards.
 */
internal class QualityTracker(private val out: Out) {
    interface Out {
        fun add(report: QualityReport)
        /** Takes a report back that hasn't left yet; false: it has. */
        fun takeBack(report: QualityReport): Boolean
        /** The screen now in front. */
        fun onScreen(path: String)
    }

    /** [wasReady]: the content was there already the last time; [wasBroken]: it hadn't come. */
    class Visit(val place: QualityPlace, var firstMomentEnds: Long, val wasReady: Boolean, val wasBroken: Boolean) {
        private var front = 0L
        private var since: Long? = null

        // What the screen asked for in its first moment, and how long the last answer took.
        val opening = mutableSetOf<Request>()
        var asked = false
        var answeredAfter: Long? = null
        var failed = false

        val bad = LinkedHashSet<QualityKind>()
        val told = HashSet<QualityProblem>()

        fun inFront(at: Long) = front + (since?.let { (at - it).coerceAtLeast(0) } ?: 0)
        fun uncover(at: Long) {
            if (since == null) since = at
        }
        fun cover(at: Long) {
            front = inFront(at)
            since = null
        }
    }

    /** A request on its way, and the visit it was made in. */
    class Request(val method: String, val path: String, val startedAt: Long) {
        var visit: Visit? = null
        var isContent = false
        /** The app wasn't in front all the while. */
        var wasHidden = false
    }

    private class Left(val visit: Visit, val report: QualityVisit, val at: Long)

    private val layers = EnumMap<QualityLayer, Pair<QualityPlace, Long>>(QualityLayer::class.java)
    private var lastChange = Long.MIN_VALUE
    private var appShown = false
    private var front: Visit? = null
    private var covered: Visit? = null
    private var left: Left? = null
    private val onTheirWay = LinkedHashSet<Request>()
    /** Places whose content has been there (true) or failed to come (false), the latest ones. */
    private val known = object : LinkedHashMap<String, Boolean>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Boolean>?) = size > KNOWN_PLACES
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
        if (layers.remove(layer) != null) settle(at)
    }

    fun appShown(at: Long) {
        appShown = true
        settle(at)
    }

    /** Something else is in front of the app, or it is about to be left: the clocks stop. */
    fun appCovered(at: Long) {
        appShown = false
        front?.cover(at)
        lastChange = at
        onTheirWay.forEach { it.wasHidden = true }
    }

    /** The app was left: the visits end. */
    fun appLeft(at: Long) {
        appCovered(at)
        listOfNotNull(front, covered).forEach { end(it, at) }
        front = null
        covered = null
        left = null
    }

    private fun settle(at: Long) {
        val since = lastChange
        lastChange = at
        if (!appShown) return
        val top = layers.entries.lastOrNull() ?: return
        val (place, builtAt) = top.value
        val beneath = if (top.key == QualityLayer.Sheet) layers.entries.toList().getOrNull(layers.size - 2)?.value?.first else null
        covered?.takeIf { it.place != beneath && it.place != place }?.let {
            end(it, at)
            covered = null
        }
        val before = front
        if (before?.place == place) return before.uncover(at)

        val openedAt = if (builtAt > since) builtAt.coerceAtMost(at) else at
        // Asked for while the new screen was being built, a moment before this call.
        val itsOwn = onTheirWay.filter { (it.visit === before && it.startedAt >= openedAt) || (it.isContent && it.visit?.place == place) }
        itsOwn.forEach { it.visit?.opening?.remove(it) }

        val open = listOfNotNull(before, covered)
        open.filter { it.place != place && it.place != beneath }.forEach { end(it, openedAt) }
        covered = open.find { it.place == beneath }?.also { it.cover(openedAt) }
        val visit = open.find { it.place == place } ?: backAgain(place, openedAt)
            ?: Visit(place, openedAt + FIRST_MOMENT_MS, wasReady = known[place.key] == true, wasBroken = known[place.key] == false)
        visit.uncover(openedAt)
        front = visit
        itsOwn.forEach { join(it, visit) }
        out.onScreen(place.path)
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
        val waits = isWaiting(visit) && shownFor > SLOW_SCREEN_MS
        if (waits) problem(visit, QualityKind.Slow, "screen", null, at)
        // Nobody looks at a screen for so short a time: it was only passed.
        if (shownFor < PASSING_MS && visit.bad.isEmpty()) return
        val ms = if (waits) shownFor else contentAfter(visit)
        val report = QualityVisit(
            path = visit.place.path,
            ms = ms?.coerceAtMost(MAX_MS)?.toInt(),
            seconds = (shownFor / 1000).coerceAtMost(MAX_SECONDS).toInt(),
            bad = visit.bad.toList(),
        )
        out.add(report)
        left = Left(visit, report, at)
    }

    // endregion

    // region Is the content there?

    private fun isWaiting(visit: Visit) = visit.place.timed && !visit.failed && visit.opening.isNotEmpty()

    /** How long the content took; null: not known, or it isn't there. */
    private fun contentAfter(visit: Visit): Long? = when {
        !visit.place.timed -> null
        visit.wasReady -> 0
        visit.failed || visit.opening.isNotEmpty() -> null
        visit.asked -> visit.answeredAfter
        visit.wasBroken || onTheirWay.any { it.path == SESSION } -> null
        // It needed nothing from the server.
        else -> 0
    }

    private fun join(request: Request, visit: Visit) {
        request.visit = visit
        request.isContent = !visit.wasReady &&
            (request.isContent || (request.startedAt <= visit.firstMomentEnds && isContent(request, visit.place.path)))
        if (!request.isContent) return
        visit.asked = true
        visit.opening += request
    }

    private fun isContent(request: Request, path: String): Boolean {
        if (request.method != "GET" || request.path in NEVER_CONTENT) return false
        // The app keeps these for every screen; they are content only where they are shown.
        val at = SHARED[request.path] ?: return true
        return path in at
    }

    // endregion

    // region Requests

    fun requestStarted(method: String, path: String, at: Long): Request {
        val request = Request(method, path, at)
        onTheirWay += request
        request.wasHidden = !appShown
        front?.let { join(request, it) }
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
        content(request, visit, end, failed = code != null, at)
    }

    private fun content(request: Request, visit: Visit, end: RequestEnd, failed: Boolean, at: Long) {
        // Who is signed in comes first at a start: a screen that waits for it has its first moment then.
        if (request.path == SESSION && !visit.asked && request.startedAt <= visit.firstMomentEnds) {
            if (failed) visit.failed = true
            return extend(visit, at)
        }
        if (!visit.opening.remove(request)) {
            // Tried again, and it came.
            if (!failed && end is RequestEnd.Answered && request.method == "GET" && known[visit.place.key] == false) known.remove(visit.place.key)
            return
        }
        when {
            // Asked for once more, in a moment.
            end == RequestEnd.Cancelled -> extend(visit, at)
            failed -> {
                visit.failed = true
                known[visit.place.key] = false
            }
            else -> {
                val after = visit.inFront(at)
                visit.answeredAfter = after
                if (visit.failed || visit.opening.isNotEmpty()) return
                if (visit.place.timed && after > SLOW_SCREEN_MS) problem(visit, QualityKind.Slow, "screen", null, at)
                known[visit.place.key] = true
            }
        }
    }

    private fun extend(visit: Visit, at: Long) {
        visit.firstMomentEnds = maxOf(visit.firstMomentEnds, at + FIRST_MOMENT_MS)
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
        /** What a screen asks for within this time of coming is what it needs to show itself. */
        const val FIRST_MOMENT_MS = 500L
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

        private const val SESSION = "/api/session"
        /** Small things around a screen (badges, the offer line, app checks) that it doesn't wait for. */
        private val NEVER_CONTENT = setOf(
            SESSION, "/api/inbox/unread", "/api/studio/inbox/unread", "/api/announcement", "/api/admin/queues/counts",
            "/api/activity/settings", "/api/app/attest/config", "/api/follows/counts",
        )
        private val SHARED = mapOf(
            "/api/cart" to setOf("/bag", "/checkout"),
            "/api/follows" to setOf("/following"),
            "/api/wishlist" to setOf("/wishlist"),
        )
    }
}
