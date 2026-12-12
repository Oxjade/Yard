package space.yardstore.app.features.bag

import space.yardstore.app.core.Formatters

/**
 * What checkout's pay bar shows (pure, unit-tested in `PayBarStateTest`). Mirrors `PayBarState.swift`.
 *
 * - [Ready]: the total is known. "Slide to pay · ₦18,500"; sliding runs Pay, whose checks still
 *   show any field error (and the knob springs back).
 * - [Locked]: no total yet, a shipping block, options still loading, or payments paused. The
 *   slider is dimmed, can't be dragged and says what is missing; [canReveal] → a tap shows the
 *   problems ([CheckoutModel.revealPayProblems]).
 * - [Working]: starting, on the provider's page or confirming: the knob waits with a spinner.
 * - [Done]: paid; the screen moves on to the confirmation.
 */
sealed interface PayBarState {
    data class Ready(val amount: String) : PayBarState
    data class Locked(val message: String, override val canReveal: Boolean) : PayBarState
    data class Working(val amount: String?) : PayBarState
    data object Done : PayBarState

    /** The slider's label: the amount while it can pay, else what is missing. */
    val title: String
        get() = when (this) {
            is Ready -> "Slide to pay · $amount"
            is Working -> amount?.let { "Slide to pay · $it" } ?: "Slide to pay"
            is Locked -> message
            Done -> "Paid"
        }

    /** What TalkBack reads: "Pay ₦18,500" (never "Slide to…"), or the lock message. */
    val accessibilityLabel: String
        get() = when (this) {
            is Ready -> "Pay $amount"
            is Working -> amount?.let { "Pay $it" } ?: "Pay"
            is Locked -> message
            Done -> "Paid"
        }

    /** The slider can be slid (or double-tapped) to pay. */
    val isReady: Boolean get() = this is Ready

    /** The knob waits at the end with a spinner (and stays there once paid, until the screen moves on). */
    val isWorking: Boolean get() = this is Working || this == Done

    val isLocked: Boolean get() = this is Locked

    /** Locked, and a tap shows what is missing ([Locked] says; false otherwise). */
    val canReveal: Boolean get() = false

    companion object {
        const val PAUSED_MESSAGE = "Payments are paused right now"
        const val OPTIONS_LOADING_MESSAGE = "Getting delivery prices…"
        const val TOTAL_MISSING_MESSAGE = "Delivery isn't priced yet"

        fun make(
            phase: CheckoutModel.Phase,
            paymentsClosed: Boolean,
            optionsReady: Boolean,
            shippingBlock: CheckoutShippingBlock?,
            totalMinor: Int?,
            currency: String,
        ): PayBarState {
            val amount = totalMinor?.let { Formatters.price(it, currency) }
            when (phase) {
                CheckoutModel.Phase.Done -> return Done
                CheckoutModel.Phase.Starting, CheckoutModel.Phase.Paying, CheckoutModel.Phase.Confirming -> return Working(amount)
                CheckoutModel.Phase.Idle -> Unit
            }
            if (paymentsClosed) return Locked(PAUSED_MESSAGE, canReveal = false)
            if (!optionsReady) return Locked(OPTIONS_LOADING_MESSAGE, canReveal = true)
            if (shippingBlock != null) return Locked(shippingBlock.lockLabel, canReveal = true)
            if (amount == null) return Locked(TOTAL_MISSING_MESSAGE, canReveal = true)
            return Ready(amount)
        }
    }
}
