package space.yardstore.app.features.bag

import space.yardstore.app.core.activity.FunnelCodes
import space.yardstore.app.core.activity.FunnelError
import space.yardstore.app.core.activity.FunnelFlow
import space.yardstore.app.core.activity.FunnelReporter
import space.yardstore.app.core.activity.FunnelStep
import space.yardstore.app.core.networking.APIError

/**
 * What the checkout tells `POST /api/funnel`: how far down the page someone is, and that something
 * failed. The checkout is one page here, so a step counts once everything above it is filled in.
 * Codes only: what someone types never leaves through here.
 */
object CheckoutFunnel {
    /** `detail` of place_order_failed when the payment itself didn't go through. */
    const val PAYMENT_FAILED = "payment_failed"
    const val PAYMENT_EXPIRED = "payment_expired"
    const val NO_PAYMENT_PAGE = "no_payment_page"

    /**
     * The steps reached so far, in order. [missing]: the fields the local rules still miss
     * ([CheckoutModel.localErrors]); [deliveryPriced]: every brand's delivery has a price;
     * [canPay]: the pay slider is unlocked.
     */
    fun reached(missing: Set<String>, deliveryPriced: Boolean, canPay: Boolean): List<FunnelStep> = buildList {
        add(FunnelStep.Contact)
        if ("name" in missing || "phone" in missing) return@buildList
        add(FunnelStep.Address)
        if (missing.isNotEmpty()) return@buildList
        add(FunnelStep.Shipping)
        if (!deliveryPriced) return@buildList
        add(FunnelStep.Payment)
        if (canPay) add(FunnelStep.Review)
    }

    /** A delivery price that took [ms], with its [error] if it failed. */
    fun quoted(funnel: FunnelReporter?, ms: Long, error: APIError?) {
        if (funnel == null || error?.isCancelled == true) return
        FunnelCodes.slowQuote(ms)?.let { funnel.error(FunnelError.ShippingQuoteSlow, it) }
        if (error != null) funnel.error(FunnelError.ShippingQuoteFailed, FunnelCodes.of(error))
    }

    fun orderFailed(funnel: FunnelReporter?, detail: String) {
        funnel?.error(FunnelError.PlaceOrderFailed, detail)
    }

    /** The order is placed: whatever comes next is another run. */
    fun placed(funnel: FunnelReporter?) {
        funnel?.startOver(FunnelFlow.Checkout)
    }
}
