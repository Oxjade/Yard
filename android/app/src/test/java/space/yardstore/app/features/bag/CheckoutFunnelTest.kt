package space.yardstore.app.features.bag

import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.FakeApi
import space.yardstore.app.core.activity.FunnelEvent
import space.yardstore.app.core.activity.FunnelReporter
import space.yardstore.app.core.activity.FunnelStep
import java.util.concurrent.CopyOnWriteArrayList

/** What the checkout page tells the funnel: how far down it someone is, and what failed. */
@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutFunnelTest {
    private var cart: () -> okhttp3.mockwebserver.MockResponse? = { FakeApi.ok(BagFixtures.CART_OK) }
    private var start: () -> okhttp3.mockwebserver.MockResponse? = { FakeApi.ok(BagFixtures.checkout("paid", null), 201) }
    private val server = FakeApi { r ->
        when (r.path) {
            "/api/checkout/options" -> FakeApi.ok("""{"mode":"live","provider":"paystack","currencies":["NGN"]}""")
            "/api/cart" -> cart()
            "/api/checkout" -> start()
            else -> null
        }
    }
    private val sent = CopyOnWriteArrayList<FunnelEvent>()
    private val funnel = FunnelReporter(kotlinx.coroutines.CoroutineScope(Dispatchers.Unconfined)) { sent += it }
    private var clock = 0L
    private var quoteTakes = 0L
    private val model by lazy {
        CheckoutModel(BagQuoteLoader(server.api), server.api, funnel, clock = { clock.also { clock += quoteTakes } }).also {
            it.changeCountry("NG")
            it.displayCurrency = "NGN"
        }
    }

    @Before fun setUp() {
        BagCheckoutOptions.cached = null
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After fun tearDown() {
        BagCheckoutOptions.cached = null
        model.cancelPolling()
        // A refused order loads the delivery prices again: that may not outlive the main dispatcher.
        runBlocking { model.viewModelScope.coroutineContext.job.cancelAndJoin() }
        server.shutdown()
        Dispatchers.resetMain()
    }

    private fun waitFor(what: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!what()) {
            if (System.currentTimeMillis() > end) fail("timed out: $sent")
            Thread.sleep(5)
        }
    }

    private fun fill() {
        model.name = "Ada Obi"
        model.phone = "0803 123 4567"
        model.line1 = "12 Allen Avenue"
        model.city = "Ikeja"
        model.region = "Lagos"
    }

    private fun errors() = sent.filter { it.kind == "error" }.map { it.name to it.detail }

    @Test fun aStepCountsOnceEverythingAboveItIsFilledIn() {
        val all = setOf("name", "phone", "line1", "city")
        assertEquals(listOf(FunnelStep.Contact), CheckoutFunnel.reached(all, deliveryPriced = true, canPay = false))
        assertEquals(FunnelStep.Contact, CheckoutFunnel.reached(setOf("phone"), deliveryPriced = true, canPay = false).last())
        assertEquals(FunnelStep.Address, CheckoutFunnel.reached(setOf("city"), deliveryPriced = true, canPay = false).last())
        assertEquals(FunnelStep.Shipping, CheckoutFunnel.reached(emptySet(), deliveryPriced = false, canPay = false).last())
        assertEquals(FunnelStep.Payment, CheckoutFunnel.reached(emptySet(), deliveryPriced = true, canPay = false).last())
        assertEquals(
            listOf("contact", "address", "shipping", "payment", "review"),
            CheckoutFunnel.reached(emptySet(), deliveryPriced = true, canPay = true).map { it.wire },
        )
    }

    @Test fun thePageKnowsHowFarItIs() = runTest {
        model.loadQuotes()
        model.name = ""
        model.phone = ""
        assertEquals(listOf(FunnelStep.Contact), model.stepsReached)
        fill()
        assertEquals(FunnelStep.Payment, model.stepsReached.last())
        model.loadOptions()
        assertEquals(FunnelStep.Review, model.stepsReached.last())
        assertTrue(errors().isEmpty())
    }

    @Test fun aDeliveryPriceThatFailsOrIsSlow() = runTest {
        cart = { FakeApi.failure(503, "Not now.") }
        model.loadQuotes()
        model.loadQuotes()
        assertEquals(listOf("shipping_quote_failed" to "http_503"), errors())
        cart = { FakeApi.ok(BagFixtures.CART_OK) }
        quoteTakes = 6_000
        model.loadQuotes()
        quoteTakes = 11_000
        model.loadQuotes()
        assertEquals(listOf("shipping_quote_slow" to "over_5s", "shipping_quote_slow" to "over_10s"), errors().drop(1))
    }

    @Test fun anOrderThatIsRefused() = runTest {
        model.loadOptions()
        model.loadQuotes()
        fill()
        start = { FakeApi.failure(409, "Only 1 left.") }
        model.pay()
        waitFor { errors().isNotEmpty() }
        assertEquals(listOf("place_order_failed" to "http_409"), errors())
        // Never the words, nor anything typed.
        assertFalse(sent.any { "Only" in it.toString() || "Ada" in it.toString() })
    }

    @Test fun somethingStillMissingIsNotAnError() = runTest {
        model.loadOptions()
        model.loadQuotes()
        model.name = ""
        model.pay()
        assertTrue(errors().isEmpty())
        assertTrue(server.to("/api/checkout").isEmpty())
    }

    @Test fun aPlacedOrderEndsTheRun() = runTest {
        model.loadOptions()
        model.loadQuotes()
        fill()
        funnel.step(FunnelStep.Bag)
        model.pay()
        waitFor { model.completedCheckoutId != null }
        funnel.step(FunnelStep.Bag)
        assertEquals(listOf("bag", "bag"), sent.filter { it.kind == "step" }.map { it.name })
        assertTrue(errors().isEmpty())
    }
}
