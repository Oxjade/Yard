package space.yardstore.app.features.sell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.activity.FunnelEvent
import space.yardstore.app.core.activity.FunnelReporter
import space.yardstore.app.core.activity.FunnelStep
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.features.studio.StudioPrefs
import space.yardstore.app.features.studio.StudioStore
import java.util.concurrent.CopyOnWriteArrayList

/** "Sell on Yard" and the seller_setup steps. */
@OptIn(ExperimentalCoroutinesApi::class)
class SellApplicationFunnelTest {
    private var waiting = "null"
    private var apply: () -> okhttp3.mockwebserver.MockResponse? = { FakeApi.ok("""{"application":{"id":"onb_1","status":"submitted","brand":{"name":"Kachi"}}}""", 201) }
    private val server = FakeApi { r ->
        when {
            r.path == "/api/studio/apply" && r.method == "GET" -> FakeApi.ok("""{"application":$waiting}""")
            r.path == "/api/studio/apply" -> apply()
            else -> null
        }
    }
    private val sent = CopyOnWriteArrayList<FunnelEvent>()
    private val funnel = FunnelReporter(CoroutineScope(Dispatchers.Unconfined)) { sent += it }

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() {
        server.shutdown()
        Dispatchers.resetMain()
    }

    private fun model() = SellApplicationModel(StudioStore(server.api, SessionStore(server.api), StudioPrefs { null }), initialCountry = "NG", funnel = funnel).also { it.load() }

    private fun waitFor(what: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!what()) {
            if (System.currentTimeMillis() > end) fail("timed out")
            Thread.sleep(5)
        }
    }

    @Test fun everyQuestionHasItsStep() {
        assertEquals(
            listOf("brand", "brand", "brand", "business", "publish"),
            SellStep.entries.map { SellRules.funnelStep(it).wire },
        )
    }

    @Test fun stepsCountOnceItIsKnownThatNoneIsWaiting() {
        val m = SellApplicationModel(null, previewCategories = emptyList())
        assertNull(m.funnelStep)
        val fresh = model()
        waitFor { fresh.hasChecked }
        assertEquals(FunnelStep.SellerBrand, fresh.funnelStep)
    }

    @Test fun anApplicationAlreadyWaitingIsNoStep() {
        waiting = """{"id":"onb_0","status":"submitted","brand":{"name":"Kachi"}}"""
        val m = model()
        waitFor { m.hasChecked }
        assertNull(m.funnelStep)
    }

    @Test fun sentOrRefused() = runTest {
        val m = model()
        waitFor { m.hasChecked }
        m.brandName = "Kachi Studio"
        m.instagram = "kachi.studio"
        m.toggle("tops")
        m.city = "Lagos"
        apply = { FakeApi.failure(422, "Kachi Studio is taken.") }
        assertFalse(m.submit())
        assertEquals(FunnelEvent("seller_setup", "error", "submit_failed", "http_422", "/studio/onboarding"), sent.single())
        apply = { FakeApi.ok("""{"application":{"id":"onb_1","status":"submitted","brand":{"name":"Kachi"}}}""", 201) }
        assertTrue(m.submit())
        assertEquals(FunnelStep.SellerSubmitted, m.funnelStep)
        assertEquals(1, sent.size)
    }

    @Test fun openingItAgainIsAnotherRun() {
        funnel.step(FunnelStep.SellerBrand)
        funnel.step(FunnelStep.SellerBrand)
        assertEquals(1, sent.size)
        model()
        funnel.step(FunnelStep.SellerBrand)
        assertEquals(2, sent.size)
    }
}
