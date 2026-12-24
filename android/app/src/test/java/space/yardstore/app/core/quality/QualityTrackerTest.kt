package space.yardstore.app.core.quality

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.networking.RequestEnd

/** What counts as a visit, when its content was there, and what is a problem. */
class QualityTrackerTest {
    private var now = 1_000_000L
    private val reports = mutableListOf<QualityReport>()
    private var sent = false
    private val screens = mutableListOf<String>()
    private val tracker = QualityTracker(object : QualityTracker.Out {
        override fun add(report: QualityReport) { reports += report }
        override fun takeBack(report: QualityReport) = !sent && reports.removeAll { it === report }
        override fun onScreen(path: String) { screens += path }
    })
    private val visits get() = reports.filterIsInstance<QualityVisit>()
    private val problems get() = reports.filterIsInstance<QualityProblem>()

    private fun pass(ms: Long) { now += ms }
    private fun open(path: String, layer: QualityLayer = QualityLayer.Shopper, key: String = path, timed: Boolean = true) =
        tracker.show(layer, QualityPlace(key, path, timed), now, now)
    private fun get(path: String) = tracker.requestStarted("GET", path, now)
    private fun QualityTracker.Request.end(how: RequestEnd = RequestEnd.Answered(200), online: Boolean = true) = tracker.requestEnded(this, how, online, now)
    private fun start(path: String = "/") {
        tracker.appShown(now)
        open(path)
    }

    // region Visits

    @Test fun aVisitIsToldWhenItEnds() {
        start("/")
        val feed = get("/api/catalog/products")
        pass(1_830)
        feed.end()
        pass(22_900)
        assertTrue(reports.isEmpty())
        open("/bag")
        assertEquals(listOf(QualityVisit("/", ms = 1_830, seconds = 24)), reports)
        assertEquals(listOf("/", "/bag"), screens)
    }

    @Test fun leavingTheAppEndsTheVisitAndComingBackIsANewOne() {
        start("/")
        get("/api/catalog/products").also { pass(700) }.end()
        pass(4_300)
        tracker.appCovered(now)
        pass(200)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/", 700, 5)), reports)
        // An hour away counts for nothing, and the content was still there, though it loads again.
        pass(3_600_000)
        tracker.appShown(now)
        get("/api/catalog/products")
        pass(9_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 0, 9), visits.last())
        assertEquals(2, visits.size)
        assertTrue(problems.isEmpty())
    }

    @Test fun somethingInFrontOfTheAppOnlyStopsTheClock() {
        start("/around")
        pass(3_000)
        // Android asks for permission; then the app starts again in place with other colours.
        tracker.appCovered(now)
        pass(60_000)
        tracker.hide(QualityLayer.Shopper, now)
        open("/around")
        tracker.appShown(now)
        pass(2_000)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/around", 0, 5)), reports)
    }

    @Test fun aSheetPausesTheScreenUnderIt() {
        start("/products/boxy-tee")
        get("/api/catalog/products/boxy-tee").also { pass(1_000) }.end()
        pass(9_000)
        open("/sign-in", QualityLayer.Sheet)
        pass(30_000)
        tracker.hide(QualityLayer.Sheet, now)
        assertEquals(listOf(QualityVisit("/sign-in", 0, 30)), reports)
        pass(5_000)
        open("/bag")
        assertEquals(QualityVisit("/products/boxy-tee", 1_000, 15), visits.last())
    }

    @Test fun leavingTheAppFromASheetEndsBoth() {
        start("/bag")
        pass(4_000)
        open("/sign-in", QualityLayer.Sheet)
        pass(2_000)
        tracker.appLeft(now)
        assertEquals(setOf(QualityVisit("/bag", 0, 4), QualityVisit("/sign-in", 0, 2)), reports.toSet())
        // Back, and the sheet closes: the bag is a new visit from then on.
        tracker.appShown(now)
        pass(1_000)
        tracker.hide(QualityLayer.Sheet, now)
        pass(2_000)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/sign-in", 0, 1), QualityVisit("/bag", 0, 2)), reports.drop(2))
    }

    @Test fun aScreenThatChangesUnderASheetEnds() {
        start("/bag")
        pass(4_000)
        open("/sign-in", QualityLayer.Sheet)
        pass(1_000)
        open("/you")
        assertEquals(listOf(QualityVisit("/bag", 0, 4)), reports)
        pass(1_000)
        tracker.hide(QualityLayer.Sheet, now)
        pass(3_000)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/sign-in", 0, 2), QualityVisit("/you", 0, 3)), reports.drop(1))
    }

    @Test fun studioAndTheControlCenterTakeTheirScreensPlace() {
        start("/you")
        pass(2_000)
        open("/studio", QualityLayer.Studio)
        pass(3_000)
        open("/admin", QualityLayer.Admin)
        pass(4_000)
        tracker.hide(QualityLayer.Admin, now)
        pass(5_000)
        tracker.hide(QualityLayer.Studio, now)
        pass(6_000)
        tracker.appLeft(now)
        assertEquals(
            listOf("/you" to 2, "/studio" to 3, "/admin" to 4, "/studio" to 5, "/you" to 6),
            visits.map { it.path to it.seconds },
        )
    }

    @Test fun fastSwitchingLosesNothingAndCountsNothingTwice() {
        start("/")
        pass(10_000)
        repeat(5) {
            open("/bag")
            pass(40)
            open("/you")
            pass(40)
            open("/")
            pass(1_000)
        }
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/", 0, 15)), reports)
    }

    @Test fun aVisitThatHasBeenSentIsNotContinued() {
        start("/")
        pass(10_000)
        open("/bag")
        sent = true
        pass(100)
        open("/")
        pass(2_000)
        tracker.appLeft(now)
        assertEquals(listOf(10, 2), visits.map { it.seconds })
    }

    @Test fun twoScreensOfTheSameKindAreTwoVisits() {
        start("/")
        pass(1_000)
        open("/products/a", key = "1")
        pass(1_000)
        open("/products/a", key = "2")
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(listOf("/", "/products/a", "/products/a"), visits.map { it.path })
    }

    @Test fun nothingIsLongerThanTheLimits() {
        start("/")
        get("/api/catalog/products")
        pass(4 * 3_600_000L)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 120_000, 3_600, listOf(QualityKind.Slow)), visits.single())
    }

    // endregion

    // region Is the content there?

    @Test fun theContentIsThereWhenEverythingAskedForAtFirstHasCome() {
        start("/")
        val a = get("/api/catalog/products")
        pass(300)
        val b = get("/api/drops")
        pass(200)
        a.end()
        pass(500)
        b.end()
        // Later: the next page, not what the screen waited for.
        val more = get("/api/catalog/products")
        pass(3_000)
        more.end()
        open("/bag")
        assertEquals(1_000, visits.single().ms)
    }

    @Test fun aScreenAsksWhileItIsBeingBuilt() {
        start("/")
        get("/api/catalog/products").also { pass(100) }.end()
        pass(5_000)
        val built = now
        val product = get("/api/catalog/products/a")
        pass(12)
        tracker.show(QualityLayer.Shopper, QualityPlace("a", "/products/a"), built, now)
        pass(988)
        product.end(RequestEnd.Answered(500))
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 100, 5), visits[0])
        assertEquals(QualityVisit("/products/a", null, 2, listOf(QualityKind.Failed)), visits[1])
    }

    @Test fun aSlowScreenIsToldOnceWhenItIsThere() {
        start("/")
        val feed = get("/api/catalog/products")
        pass(4_001)
        assertTrue(reports.isEmpty())
        feed.end()
        assertEquals(listOf(QualityProblem(QualityKind.Slow, "/", "screen")), reports)
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 4_001, 5, listOf(QualityKind.Slow)), visits.single())
        assertEquals(1, problems.size)
    }

    @Test fun whoeverLeavesAfterALongWaitTellsHowLong() {
        start("/")
        get("/api/catalog/products")
        pass(6_200)
        open("/bag")
        assertEquals(listOf(QualityProblem(QualityKind.Slow, "/", "screen"), QualityVisit("/", 6_200, 6, listOf(QualityKind.Slow))), reports)
    }

    @Test fun whoeverLeavesBeforeItIsThereTellsNoTime() {
        start("/")
        val feed = get("/api/catalog/products")
        pass(3_000)
        open("/bag")
        assertEquals(listOf(QualityVisit("/", null, 3)), reports)
        // Back while it is still on its way: that is what the second visit waits for.
        pass(1_000)
        open("/")
        pass(500)
        feed.end()
        pass(500)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 500, 1), visits.last())
    }

    @Test fun contentThatFailedIsNotThere() {
        start("/")
        get("/api/catalog/products").also { pass(200) }.end(RequestEnd.NoAnswer, online = false)
        pass(2_000)
        open("/bag")
        pass(1_000)
        open("/")
        pass(1_000)
        // Offline is nobody's fault, but nothing was shown either.
        assertEquals(QualityVisit("/", null, 2), visits[0])
        val again = get("/api/catalog/products")
        pass(500)
        again.end()
        open("/bag")
        assertNull(visits.last().ms)
        pass(1_000)
        // It came in the end.
        open("/")
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(0, visits.last().ms)
    }

    @Test fun atTheStartAScreenMayWaitForTheSession() {
        start("/following")
        val session = get("/api/session")
        pass(1_500)
        session.end()
        pass(50)
        val follows = get("/api/follows")
        pass(450)
        follows.end()
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/following", 2_000, 3), visits.single())
    }

    @Test fun whatTheAppKeepsForEveryScreenIsNotTheScreensContent() {
        start("/")
        val feed = get("/api/catalog/products")
        val bag = get("/api/cart")
        val unread = get("/api/inbox/unread")
        pass(400)
        feed.end()
        pass(2_000)
        bag.end()
        unread.end()
        open("/bag")
        assertEquals(400, visits.single().ms)
        val own = get("/api/cart")
        pass(900)
        own.end()
        tracker.appLeft(now)
        assertEquals(900, visits.last().ms)
    }

    @Test fun aRequestStartedAnewCountsInsteadOfTheCancelledOne() {
        start("/")
        val first = get("/api/catalog/products")
        pass(700)
        first.end(RequestEnd.Cancelled)
        val second = get("/api/catalog/products")
        pass(700)
        second.end()
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/", 1_400, 1)), reports)
    }

    @Test fun nothingIsSaidAboutAPageOfTheWebsite() {
        tracker.appShown(now)
        open("/legal/terms", timed = false)
        pass(3_000)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/legal/terms", null, 3)), reports)
    }

    // endregion

    // region Problems

    private fun codesOf(vararg ends: Pair<RequestEnd, Boolean>): List<String?> {
        start("/")
        for ((end, online) in ends) tracker.requestStarted("POST", "/api/cart/lines", now).end(end, online)
        return problems.map { it.code }
    }

    @Test fun whatIsAFailedRequest() {
        val codes = codesOf(
            RequestEnd.Answered(500) to true, RequestEnd.Answered(503) to true, RequestEnd.Answered(408) to true, RequestEnd.Answered(429) to true,
            RequestEnd.TimedOut to true, RequestEnd.NoAnswer to true,
        )
        assertEquals(listOf("http_500", "http_503", "http_408", "http_429", "timeout", "network"), codes)
        assertEquals(QualityProblem(QualityKind.Failed, "/", "http_500", "POST /api/cart/lines"), problems[0])
    }

    @Test fun whatIsNot() {
        val normal = listOf(200, 204, 304, 400, 401, 403, 404, 409, 422).map { RequestEnd.Answered(it) to true }
        val codes = codesOf(*normal.toTypedArray(), RequestEnd.Cancelled to true, RequestEnd.NoAnswer to false, RequestEnd.TimedOut to false)
        assertTrue(codes.isEmpty())
    }

    @Test fun aRequestTheAppWasPutAwayDuringIsNobodysProblem() {
        start("/")
        val lost = get("/api/orders")
        val late = get("/api/drops")
        val broken = get("/api/charts")
        pass(1_000)
        tracker.appLeft(now)
        pass(600_000)
        tracker.appShown(now)
        lost.end(RequestEnd.NoAnswer)
        late.end()
        assertTrue(problems.isEmpty())
        // The server's own fault is one whoever looks.
        broken.end(RequestEnd.Answered(502))
        assertEquals("http_502", problems.single().code)
    }

    @Test fun aRequestOverEightSecondsIsSlow() {
        start("/")
        pass(1_000)
        val fine = tracker.requestStarted("POST", "/api/checkout", now)
        pass(8_000)
        fine.end()
        assertTrue(problems.isEmpty())
        val slow = tracker.requestStarted("POST", "/api/checkout", now)
        pass(8_001)
        slow.end()
        assertEquals(listOf(QualityProblem(QualityKind.Slow, "/", "request", "POST /api/checkout")), problems)
        val failed = tracker.requestStarted("POST", "/api/checkout", now)
        pass(60_000)
        failed.end(RequestEnd.TimedOut)
        assertEquals("timeout", problems.last().code)
        assertEquals(2, problems.size)
    }

    @Test fun theSameProblemOnceAVisit() {
        start("/")
        repeat(3) { get("/api/cart").end(RequestEnd.Answered(500)) }
        repeat(3) { tracker.problem(QualityKind.Photo, now) }
        assertEquals(listOf(QualityKind.Failed, QualityKind.Photo), problems.map { it.kind })
        // Two orders are the same place in the server.
        for (id in listOf("ord_1", "ord_2")) get("/api/orders/$id").end(RequestEnd.Answered(500))
        assertEquals("GET /api/orders/[id]", problems.last().api)
        assertEquals(3, problems.size)
        pass(1_000)
        open("/bag")
        assertEquals(listOf(QualityKind.Failed, QualityKind.Photo), visits.single().bad)
        // The next visit tells it again.
        pass(1_000)
        open("/")
        get("/api/cart").end(RequestEnd.Answered(500))
        assertEquals(4, problems.size)
    }

    @Test fun atMostTenAVisitAndFiftyAnHour() {
        tracker.appShown(now)
        for (screen in 1..7) {
            open("/drops/$screen")
            for (part in 'a'..'l') get("/api/drops/$part").end(RequestEnd.Answered(500))
            pass(1_000)
        }
        assertEquals(50, problems.size)
        assertEquals(10, problems.count { it.path == "/drops/1" })
        open("/")
        // Still known for the visit itself.
        assertEquals(listOf(QualityKind.Failed), visits.last().bad)
        pass(3_600_000)
        get("/api/cart").end(RequestEnd.Answered(500))
        assertEquals(51, problems.size)
    }

    @Test fun aProblemBelongsToTheScreenThatAsked() {
        start("/products/a")
        val add = tracker.requestStarted("POST", "/api/cart/lines", now)
        pass(1_000)
        open("/bag")
        pass(1_000)
        add.end(RequestEnd.Answered(500))
        assertEquals("/products/a", problems.single().path)
        tracker.appLeft(now)
        assertTrue(visits.last().bad.isEmpty())
    }

    @Test fun nothingInTheBackgroundIsAProblem() {
        get("/api/devices").end(RequestEnd.Answered(500))
        tracker.problem(QualityKind.Photo, now)
        start("/")
        pass(1_000)
        tracker.appLeft(now)
        get("/api/orders/1").end(RequestEnd.Answered(500))
        tracker.problem(QualityKind.Stuck, now)
        assertTrue(problems.isEmpty())
    }

    // endregion
}
