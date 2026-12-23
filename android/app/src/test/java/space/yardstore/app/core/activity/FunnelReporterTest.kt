package space.yardstore.app.core.activity

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIError

/** Checkout and seller setup: every step and error once in a run, in codes. */
@OptIn(ExperimentalCoroutinesApi::class)
class FunnelReporterTest {
    private val scope = TestScope()
    private val sent = mutableListOf<FunnelEvent>()
    private var now = 0L

    private fun reporter(send: suspend (FunnelEvent) -> Unit = { sent += it }) = FunnelReporter(scope.backgroundScope, { now }, send)

    @Test fun aStepOnceInARun() = scope.runTest {
        val f = reporter()
        f.step(FunnelStep.Bag)
        f.step(FunnelStep.Contact)
        f.step(FunnelStep.Bag)
        f.step(FunnelStep.Contact)
        runCurrent()
        assertEquals(listOf("bag", "contact"), sent.map { it.name })
        assertEquals(FunnelEvent("checkout", "step", "bag", path = "/bag"), sent[0])
        assertEquals("/checkout", sent[1].path)
        assertEquals("""{"flow":"checkout","kind":"step","name":"bag","path":"/bag"}""", YardJson.encodeToString(FunnelEvent.serializer(), sent[0]))

        // The order was placed: the next bag is another run. The seller setup isn't touched by it.
        f.step(FunnelStep.SellerBrand)
        f.startOver(FunnelFlow.Checkout)
        f.step(FunnelStep.Bag)
        f.step(FunnelStep.SellerBrand)
        runCurrent()
        assertEquals(listOf("bag", "contact", "brand", "bag"), sent.map { it.name })
        assertEquals("seller_setup", sent[2].flow)
    }

    @Test fun halfAnHourWithoutAnythingEndsARun() = scope.runTest {
        val f = reporter()
        f.step(FunnelStep.Bag)
        now += 20 * 60_000L
        f.step(FunnelStep.Contact)
        now += 20 * 60_000L
        f.step(FunnelStep.Bag)
        runCurrent()
        assertEquals(2, sent.size)
        now += 31 * 60_000L
        f.step(FunnelStep.Bag)
        runCurrent()
        assertEquals(3, sent.size)
    }

    @Test fun eachErrorOnceWithItsCode() = scope.runTest {
        val f = reporter()
        f.error(FunnelError.PlaceOrderFailed, "http_409")
        f.error(FunnelError.PlaceOrderFailed, "http_409")
        f.error(FunnelError.PlaceOrderFailed, "offline")
        runCurrent()
        assertEquals(listOf("http_409", "offline"), sent.map { it.detail })
        assertTrue(sent.all { it.kind == "error" && it.name == "place_order_failed" })
    }

    @Test fun aFailureIsLeftAndAnOlderServerEndsIt() = scope.runTest {
        var status = 500
        var tries = 0
        val f = reporter {
            tries += 1
            throw APIError(status, "x", "No.")
        }
        f.step(FunnelStep.Bag)
        runCurrent()
        f.step(FunnelStep.Contact)
        runCurrent()
        assertEquals(2, tries)
        status = 404
        f.step(FunnelStep.Address)
        runCurrent()
        f.step(FunnelStep.Shipping)
        runCurrent()
        assertEquals(3, tries)
    }

    @Test fun codesNeverWords() {
        assertEquals("http_422", FunnelCodes.of(APIError(422, "bad", "Your card was refused, Ada.")))
        assertEquals("offline", FunnelCodes.of(APIError.network(java.io.IOException("no route to 10.0.0.1"))))
        assertEquals("other", FunnelCodes.of(IllegalStateException("oops")))
        assertNull(FunnelCodes.slowQuote(4_999))
        assertEquals("over_5s", FunnelCodes.slowQuote(5_000))
        assertEquals("over_10s", FunnelCodes.slowQuote(12_000))
        // Everything a `detail` can be fits what the server takes.
        val code = Regex("[a-z0-9_]{1,40}")
        assertTrue(listOf("http_422", "offline", "other", "over_5s", "over_10s", "payment_failed", "payment_expired", "no_payment_page").all(code::matches))
    }
}
