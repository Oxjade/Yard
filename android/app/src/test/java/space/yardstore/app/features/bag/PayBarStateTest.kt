package space.yardstore.app.features.bag

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.Formatters

// Checkout's pay bar (features/bag/PayBarState.kt): "Slide to pay · total" once the total is known,
// locked with what's missing before that. Mirrors ios/YardTests/PayBarStateTests.swift. The model's
// side (revealPayProblems, the courier lock) is in CheckoutModelTest.
class PayBarStateTest {
    private fun state(
        phase: CheckoutModel.Phase = CheckoutModel.Phase.Idle,
        closed: Boolean = false,
        optionsReady: Boolean = true,
        block: CheckoutShippingBlock? = null,
        total: Int? = 3_041_250,
        missing: Set<String> = emptySet(),
    ): PayBarState = PayBarState.make(phase, closed, optionsReady, block, total, "NGN", missing)

    private val amount = Formatters.price(3_041_250, "NGN")

    @Test fun readyCarriesTheTotal() {
        val s = state()
        assertEquals(PayBarState.Ready(amount), s)
        assertEquals("Slide to pay · $amount", s.title)
        assertEquals("TalkBack hears Pay and the amount, not \"Slide to\"", "Pay $amount", s.accessibilityLabel)
        assertTrue(s.isReady)
        assertFalse(s.isLocked)
        assertFalse(s.isWorking)
        assertFalse(s.canReveal)
    }

    @Test fun noTotalYetIsLocked() {
        val s = state(total = null)
        assertEquals(PayBarState.Locked(PayBarState.TOTAL_MISSING_MESSAGE, canReveal = true), s)
        assertFalse(s.isReady)
        assertTrue(s.isLocked)
        assertTrue(s.canReveal)
        assertEquals("locked: TalkBack reads the lock message", s.title, s.accessibilityLabel)
    }

    @Test fun aShippingBlockSaysWhatIsMissing() {
        assertEquals(
            PayBarState.Locked("Add your delivery address to see the total", canReveal = true),
            state(block = CheckoutShippingBlock.CourierNeedsAddress("Acme Studio"), total = null, missing = setOf("line1", "city")),
        )
        assertEquals(
            PayBarState.Locked("Getting delivery prices…", canReveal = true),
            state(block = CheckoutShippingBlock.CourierLoading("Acme Studio"), total = null),
        )
        // A block wins over a total (a piece went unavailable after pricing).
        assertEquals(PayBarState.Locked("Remove unavailable pieces to pay", canReveal = true), state(block = CheckoutShippingBlock.UnavailablePieces))
    }

    @Test fun theCourierLabelNamesWhatIsMissing() {
        val courier = CheckoutShippingBlock.CourierNeedsAddress("Acme Studio")
        val address = "Add your delivery address to see the total"
        assertEquals(address, state(block = courier, total = null, missing = setOf("line1", "city", "phone")).title)
        assertEquals(address, state(block = courier, total = null, missing = setOf("region")).title)
        // The address is complete: the courier still waits for contact, so don't point at the address.
        assertEquals(
            PayBarState.Locked(PayBarState.CONTACT_MISSING_MESSAGE, canReveal = true),
            state(block = courier, total = null, missing = setOf("phone")),
        )
        assertEquals(PayBarState.CONTACT_MISSING_MESSAGE, state(block = courier, total = null, missing = setOf("name")).title)
        assertEquals("nothing missing locally: not an address problem", PayBarState.TOTAL_MISSING_MESSAGE, state(block = courier, total = null).title)
        // Other blocks keep their own label whatever is missing.
        assertEquals("Getting delivery prices…", state(block = CheckoutShippingBlock.CourierLoading("Acme Studio"), total = null, missing = setOf("phone")).title)
        assertTrue(PayBarState.CONTACT_MISSING_MESSAGE.length <= 44)
    }

    @Test fun deliveryNotPricedYetNamesAnIncompleteAddress() {
        // A new shopper, nothing filled in yet: prices wait for the address, so say so.
        assertEquals(
            PayBarState.Locked(PayBarState.ADDRESS_MISSING_MESSAGE, canReveal = true),
            state(block = CheckoutShippingBlock.NotReady, total = null, missing = setOf("line1", "city", "phone")),
        )
        assertEquals(CheckoutShippingBlock.CourierNeedsAddress("Acme Studio").lockLabel, PayBarState.ADDRESS_MISSING_MESSAGE)
        // The address is complete (only contact missing): contact doesn't price delivery.
        assertEquals("Delivery isn't priced yet", state(block = CheckoutShippingBlock.NotReady, total = null, missing = setOf("phone")).title)
        assertEquals("Delivery isn't priced yet", state(block = CheckoutShippingBlock.NotReady, total = null).title)
    }

    @Test fun optionsStillLoading() {
        assertEquals(PayBarState.Locked("Getting delivery prices…", canReveal = true), state(optionsReady = false))
    }

    @Test fun paymentsPausedHasNoAction() {
        val s = state(closed = true, block = CheckoutShippingBlock.CourierNeedsAddress("Acme Studio"), total = null)
        assertEquals(PayBarState.Locked("Payments are paused right now", canReveal = false), s)
        assertFalse(s.canReveal)
    }

    @Test fun workingAndDone() {
        for (phase in listOf(CheckoutModel.Phase.Starting, CheckoutModel.Phase.Paying, CheckoutModel.Phase.Confirming)) {
            val s = state(phase = phase, closed = true, optionsReady = false)
            assertEquals("$phase: the payment's own state wins", PayBarState.Working(amount), s)
            assertTrue(s.isWorking)
            assertFalse(s.isLocked)
            assertEquals("Pay $amount", s.accessibilityLabel)
        }
        assertEquals("Slide to pay", state(phase = CheckoutModel.Phase.Starting, total = null).title)
        val done = state(phase = CheckoutModel.Phase.Done)
        assertEquals(PayBarState.Done, done)
        assertTrue("the knob stays at the end until the screen moves on", done.isWorking)
        assertFalse(done.isReady)
    }

    @Test fun lockLabelsAreShortAndMessagesUnchanged() {
        val blocks = listOf(
            CheckoutShippingBlock.Calculating, CheckoutShippingBlock.QuoteFailed, CheckoutShippingBlock.UnavailablePieces,
            CheckoutShippingBlock.CourierNeedsAddress("Acme Studio"), CheckoutShippingBlock.CourierLoading("Acme Studio"),
            CheckoutShippingBlock.CourierFailed("Acme Studio"), CheckoutShippingBlock.NotReady,
            CheckoutShippingBlock.CourierNotPriced("Acme Studio", null),
            CheckoutShippingBlock.BrandGap("Acme Studio", "Acme Studio doesn't ship to Ghana. Remove its pieces to continue."),
        )
        for (block in blocks) assertTrue(block.lockLabel, block.lockLabel.length <= 44)
        assertEquals("Shipping is still being calculated.", CheckoutShippingBlock.Calculating.message)
        assertEquals("Couldn't calculate shipping. Retry to continue.", CheckoutShippingBlock.QuoteFailed.message)
        assertEquals("Acme Studio ships by courier, priced once your address is in.", CheckoutShippingBlock.CourierNeedsAddress("Acme Studio").message)
        assertEquals("Getting courier prices for Acme Studio…", CheckoutShippingBlock.CourierLoading("Acme Studio").message)
        assertEquals("Couldn't get courier prices for Acme Studio. Retry to continue.", CheckoutShippingBlock.CourierFailed("Acme Studio").message)
        assertEquals("Acme Studio ships by courier. Its courier price isn't ready yet.", CheckoutShippingBlock.CourierNotPriced("Acme Studio", null).message)
        assertEquals("Acme Studio ships by courier. No rate.", CheckoutShippingBlock.CourierNotPriced("Acme Studio", "No rate.").message)
        assertEquals("Acme Studio doesn't ship to Ghana.", CheckoutShippingBlock.BrandGap("Acme Studio", "Acme Studio doesn't ship to Ghana.").message)
    }
}
