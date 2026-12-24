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
    private fun open(path: String, layer: QualityLayer = QualityLayer.Shopper, key: String = path) =
        tracker.show(layer, QualityPlace(key, path), now, now)
    /** A placeholder on [path]'s screen, for [ms] if it goes again. */
    private fun waits(path: String, ms: Long? = null) {
        tracker.placeholderShown(QualityPlace(path, path), now)
        if (ms == null) return
        pass(ms)
        loaded(path)
    }
    private fun loaded(path: String) {
        if (tracker.placeholderGone(QualityPlace(path, path))) tracker.look(now)
    }
    private fun get(path: String) = tracker.requestStarted("GET", path, now)
    private fun QualityTracker.Request.end(how: RequestEnd = RequestEnd.Answered(200), online: Boolean = true) = tracker.requestEnded(this, how, online, now)
    private fun start(path: String = "/") {
        tracker.appShown(now)
        open(path)
    }

    // region Visits

    @Test fun aVisitIsToldWhenItEnds() {
        start("/")
        waits("/", 1_830)
        pass(21_900)
        assertTrue(reports.isEmpty())
        open("/bag")
        assertEquals(listOf(QualityVisit("/", ms = 1_830, seconds = 24)), reports)
        assertEquals(listOf("/", "/bag"), screens)
    }

    @Test fun leavingTheAppEndsTheVisitAndComingBackIsANewOne() {
        start("/")
        waits("/", 700)
        pass(4_300)
        tracker.appCovered(now)
        pass(200)
        tracker.appLeft(now)
        assertEquals(listOf(QualityVisit("/", 700, 5)), reports)
        // An hour away counts for nothing, and the content was still there: nothing was opened.
        pass(3_600_000)
        tracker.appShown(now)
        pass(9_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", null, 9), visits.last())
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
        waits("/products/boxy-tee", 1_000)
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
        assertEquals(listOf(QualityVisit("/sign-in", null, 1), QualityVisit("/bag", null, 2)), reports.drop(2))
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

    @Test fun studioTakesTheScreensPlaceAndWhatCoversOneDoesNot() {
        start("/you")
        pass(2_000)
        open("/studio/products", QualityLayer.Studio)
        waits("/studio/products", 5_000)
        // Quick add, and the Control Center over that: each a visit of its own, and Products waits.
        open("/studio/products/quick", QualityLayer.StudioFlow)
        pass(30_000)
        open("/admin", QualityLayer.Admin)
        pass(4_000)
        tracker.hide(QualityLayer.Admin, now)
        pass(30_000)
        tracker.hide(QualityLayer.StudioFlow, now)
        pass(2_000)
        tracker.hide(QualityLayer.Studio, now)
        pass(6_000)
        tracker.appLeft(now)
        assertEquals(
            listOf(
                QualityVisit("/you", 0, 2), QualityVisit("/admin", 0, 4), QualityVisit("/studio/products/quick", 0, 60),
                QualityVisit("/studio/products", 5_000, 7, listOf(QualityKind.Slow)), QualityVisit("/you", null, 6),
            ),
            visits,
        )
    }

    @Test fun theQuestionAndTheApplicationOnlyCoverHome() {
        start("/")
        pass(1_000)
        open("/welcome", QualityLayer.Role)
        pass(10_000)
        // One takes the other's place: Home isn't seen in between.
        open("/studio/onboarding", QualityLayer.Application)
        tracker.hide(QualityLayer.Role, now)
        pass(60_000)
        tracker.hide(QualityLayer.Application, now)
        pass(3_000)
        tracker.appLeft(now)
        assertEquals(listOf("/welcome" to 10, "/studio/onboarding" to 60, "/" to 4), visits.map { it.path to it.seconds })
    }

    @Test fun whatWasClosedIsOpenedAnew() {
        start("/")
        repeat(2) {
            pass(1_000)
            open("/studio/products/quick", QualityLayer.StudioFlow)
            pass(1_000)
            tracker.hide(QualityLayer.StudioFlow, now)
        }
        assertEquals(listOf(0, 0), visits.map { it.ms })
    }

    @Test fun leavingStudioWithSomethingOpenOverItCountsNothingTwice() {
        start("/")
        pass(1_000)
        open("/studio/settings", QualityLayer.Studio)
        pass(1_000)
        open("/studio/payouts", QualityLayer.StudioFlow)
        pass(1_000)
        tracker.hide(QualityLayer.Studio, now)
        tracker.hide(QualityLayer.StudioFlow, now)
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(listOf("/", "/studio/settings", "/studio/payouts", "/"), visits.map { it.path })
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

    @Test fun secondsAreRounded() {
        for (ms in listOf(5_400L, 5_500L, 5_900L)) {
            start("/")
            pass(ms)
            tracker.appLeft(now)
        }
        assertEquals(listOf(5, 6, 6), visits.map { it.seconds })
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
        waits("/")
        pass(4 * 3_600_000L)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 120_000, 3_600, listOf(QualityKind.Slow)), visits.single())
    }

    // endregion

    // region Is the content there?

    @Test fun theContentIsThereWhenNothingStandsInForItAnyMore() {
        start("/")
        waits("/")
        waits("/")
        pass(800)
        loaded("/")
        pass(200)
        loaded("/")
        // One part often starts to load after another: still the same wait.
        pass(300)
        waits("/", 700)
        pass(1_000)
        // Later: another choice of clothes, not what they waited for at first.
        waits("/", 9_000)
        open("/bag")
        assertEquals(listOf(QualityVisit("/", 2_000, 12)), reports)
    }

    @Test fun requestsWithoutAPlaceholderKeepNobodyWaiting() {
        start("/you")
        // The badges of the You tab, and a delivery estimate far down the page.
        val badge = get("/api/orders")
        pass(4_800)
        badge.end()
        get("/api/shipping/estimate").also { pass(100) }.end(RequestEnd.Answered(503))
        tracker.appLeft(now)
        assertEquals(QualityVisit("/you", 0, 5, listOf(QualityKind.Failed)), visits.single())
    }

    @Test fun aScreenIsBuiltBeforeItIsKnownToBeInFront() {
        start("/")
        pass(5_000)
        val built = now
        val product = get("/api/catalog/products/a")
        waits("/products/a")
        pass(30)
        tracker.show(QualityLayer.Shopper, QualityPlace("/products/a", "/products/a"), built, now)
        pass(970)
        product.end(RequestEnd.Answered(500))
        // The error stands where the content would: they no longer wait.
        loaded("/products/a")
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 0, 5), visits[0])
        assertEquals(QualityVisit("/products/a", 1_000, 2, listOf(QualityKind.Failed)), visits[1])
    }

    @Test fun aSlowScreenIsToldOnceWhenItIsThere() {
        start("/")
        waits("/", 4_001)
        pass(499)
        tracker.look(now)
        assertTrue(reports.isEmpty())
        pass(1)
        tracker.look(now)
        assertEquals(listOf(QualityProblem(QualityKind.Slow, "/", "screen")), reports)
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 4_001, 6, listOf(QualityKind.Slow)), visits.single())
        assertEquals(1, problems.size)
    }

    @Test fun whoeverLeavesAfterALongWaitTellsHowLong() {
        start("/")
        waits("/")
        pass(6_200)
        // The placeholder goes with the screen: that isn't the content coming.
        tracker.placeholderGone(QualityPlace("/", "/"))
        open("/bag")
        assertEquals(listOf(QualityProblem(QualityKind.Slow, "/", "screen"), QualityVisit("/", 6_200, 6, listOf(QualityKind.Slow))), reports)
    }

    @Test fun whoeverLeavesBeforeItIsThereTellsNoTime() {
        start("/")
        waits("/")
        pass(3_000)
        open("/bag")
        assertEquals(listOf(QualityVisit("/", null, 3)), reports)
        // Back while it still loads: that is what the second visit waits for.
        pass(1_000)
        open("/")
        pass(500)
        loaded("/")
        pass(700)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/", 500, 1), visits.last())
    }

    @Test fun comingBackIsNoOpeningUnlessItLoadsAgain() {
        start("/")
        waits("/", 6_000)
        pass(1_000)
        repeat(3) {
            open("/bag")
            pass(2_000)
            open("/")
            pass(2_000)
        }
        // Android threw it away meanwhile: they wait for it like the first time.
        open("/bag")
        pass(2_000)
        open("/")
        waits("/", 900)
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(listOf(6_000, null, null, null, 900), visits.filter { it.path == "/" }.map { it.ms })
    }

    @Test fun aSheetOverAScreenThatLoadsStopsItsWait() {
        start("/bag")
        waits("/bag")
        pass(1_000)
        open("/sign-in", QualityLayer.Sheet)
        pass(20_000)
        loaded("/bag")
        pass(1_000)
        tracker.hide(QualityLayer.Sheet, now)
        pass(3_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/bag", 1_000, 4), visits.last())
        assertTrue(problems.isEmpty())
    }

    @Test fun aScreenOnlyPassedHasNotBeenOpened() {
        start("/")
        pass(1_000)
        open("/you")
        pass(100)
        open("/bag")
        pass(1_000)
        open("/you")
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(QualityVisit("/you", 0, 1), visits.last())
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

    @Test fun aRequestStillOnItsWayWhenTheyComeBackIsTheNewVisits() {
        start("/orders")
        val orders = get("/api/orders")
        pass(1_000)
        open("/bag")
        pass(1_000)
        open("/orders")
        orders.end(RequestEnd.Answered(500))
        pass(1_000)
        tracker.appLeft(now)
        assertEquals(listOf(emptyList(), emptyList(), listOf(QualityKind.Failed)), visits.map { it.bad })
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
