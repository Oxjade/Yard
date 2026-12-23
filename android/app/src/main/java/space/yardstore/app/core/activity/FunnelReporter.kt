package space.yardstore.app.core.activity

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import space.yardstore.app.core.networking.APIError

/** One body of `POST /api/funnel`. */
@Serializable
data class FunnelEvent(val flow: String, val kind: String, val name: String, val detail: String? = null, val path: String? = null)

/** The two flows Yard counts steps of. [path] is the page a step is written as. */
enum class FunnelFlow(val wire: String, val path: String) {
    Checkout("checkout", "/checkout"),
    SellerSetup("seller_setup", "/studio/onboarding"),
}

/** The steps the server knows; an unknown name is refused. */
enum class FunnelStep(val flow: FunnelFlow, val wire: String, val path: String = flow.path) {
    Bag(FunnelFlow.Checkout, "bag", "/bag"),
    SignIn(FunnelFlow.Checkout, "sign_in"),
    Contact(FunnelFlow.Checkout, "contact"),
    Address(FunnelFlow.Checkout, "address"),
    Shipping(FunnelFlow.Checkout, "shipping"),
    Payment(FunnelFlow.Checkout, "payment"),
    Review(FunnelFlow.Checkout, "review"),
    SellerBrand(FunnelFlow.SellerSetup, "brand"),
    SellerBusiness(FunnelFlow.SellerSetup, "business"),
    SellerPublish(FunnelFlow.SellerSetup, "publish"),
    SellerSubmitted(FunnelFlow.SellerSetup, "submitted"),
}

enum class FunnelError(val flow: FunnelFlow, val wire: String) {
    PlaceOrderFailed(FunnelFlow.Checkout, "place_order_failed"),
    ShippingQuoteFailed(FunnelFlow.Checkout, "shipping_quote_failed"),
    ShippingQuoteSlow(FunnelFlow.Checkout, "shipping_quote_slow"),
    SubmitFailed(FunnelFlow.SellerSetup, "submit_failed"),
}

/** Codes only: never a message, never anything typed. */
object FunnelCodes {
    const val OFFLINE = "offline"
    const val OTHER = "other"

    fun of(error: Throwable): String = when {
        error !is APIError -> OTHER
        error.status > 0 -> "http_${error.status}"
        error.code == "network" -> OFFLINE
        else -> OTHER
    }

    /** How long a delivery price took, when that was too long. */
    fun slowQuote(ms: Long): String? = when {
        ms >= 10_000 -> "over_10s"
        ms >= 5_000 -> "over_5s"
        else -> null
    }
}

/**
 * The steps and errors of the checkout and the seller application (`POST /api/funnel`), each once in
 * a run through the flow. A run ends when the order is placed or the application is sent or opened
 * again ([startOver]), or after half an hour without anything. Sent in the background, once: what
 * fails is dropped, and an older server without the address turns it off for the rest of the run.
 */
class FunnelReporter(
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    private val send: suspend (FunnelEvent) -> Unit,
) {
    private class Run {
        val sent = HashSet<String>()
        var last = 0L
    }

    private val lock = Any()
    private val inOrder = Mutex()
    private val runs = HashMap<FunnelFlow, Run>()
    @Volatile private var stopped = false

    fun step(step: FunnelStep) = report(step.flow, FunnelEvent(step.flow.wire, "step", step.wire, path = step.path))

    fun error(error: FunnelError, detail: String? = null) =
        report(error.flow, FunnelEvent(error.flow.wire, "error", error.wire, detail = detail, path = error.flow.path))

    /** The next step belongs to a new run. */
    fun startOver(flow: FunnelFlow) {
        synchronized(lock) { runs.remove(flow) }
    }

    private fun report(flow: FunnelFlow, event: FunnelEvent) {
        if (stopped) return
        synchronized(lock) {
            val at = now()
            val run = runs[flow]?.takeIf { at - it.last <= RUN_MS } ?: Run().also { runs[flow] = it }
            run.last = at
            if (!run.sent.add("${event.kind}:${event.name}:${event.detail.orEmpty()}")) return
        }
        scope.launch {
            inOrder.withLock {
                if (stopped) return@withLock
                try {
                    send(event)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if ((e as? APIError)?.isNotFound == true) stopped = true
                }
            }
        }
    }

    companion object {
        const val RUN_MS = 30 * 60_000L
    }
}
