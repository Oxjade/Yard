package space.yardstore.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.Charges
import space.yardstore.app.core.models.ChargesConfig
import space.yardstore.app.core.models.StaticFX
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.bag.BagCheckout
import space.yardstore.app.features.bag.BagCheckoutOptions
import space.yardstore.app.features.orders.OrderCheckout
import kotlin.math.abs

/** The port of src/lib/charges.ts (core/models/Charges.kt), mirroring src/lib/charges.test.ts. */
class ChargesTest {
    /** A server that charges VAT: the code stays able to, though Yard has no rate now. */
    private val cfg = ChargesConfig.DEFAULTS.copy(vatRateBps = 750)

    @Test fun withoutTheServersRateThereIsNoVat() {
        assertEquals(0, ChargesConfig.DEFAULTS.vatRateBps)
        assertFalse(Charges.vatApplies("NG", "NGN", ChargesConfig.DEFAULTS))
        val c = Charges.compute(2_500_000, 300_000, "NGN", "NG", ChargesConfig.DEFAULTS)
        assertEquals(0L, c.vatMinor)
        assertEquals(0, c.vatRateBps)
        assertEquals(50_000L, c.serviceFeeMinor)
        assertEquals(2_500_000L + 300_000 + 50_000, c.totalMinor)
        // An answer that names the fee but no VAT rate has none either.
        val opts = YardJson.decodeFromString(BagCheckoutOptions.serializer(), """{"mode":"live","charges":{"buyerFeeBps":200,"buyerFeeMinMinor":10000,"buyerFeeMaxMinor":250000}}""")
        assertEquals(0, opts.charges.vatRateBps)
    }

    @Test fun pricesTheWorkedExample() {
        // ₦25,000 item + ₦3,000 delivery to Lagos
        val c = Charges.compute(2_500_000, 300_000, "NGN", "NG", cfg)
        assertEquals(50_000L, c.serviceFeeMinor) // 2% = ₦500
        assertEquals(750, c.vatRateBps)
        assertEquals(191_250L, c.vatMinor) // 7.5% of (₦25,000 + ₦500); delivery not in the base
        assertEquals(2_500_000L + 300_000 + 50_000 + 191_250, c.totalMinor)
    }

    @Test fun roundsHalfUpOncePerLine() {
        assertEquals(1L, Charges.bpsHalfUp(1, 5000))
        assertEquals(2L, Charges.bpsHalfUp(3, 5000))
        assertEquals(0L, Charges.bpsHalfUp(1, 4999))
        assertEquals(75_000L, Charges.bpsHalfUp(1_000_001, 750))
        assertEquals(75_001L, Charges.bpsHalfUp(1_000_007, 750))
        val c = Charges.compute(1_234_567, 0, "NGN", "NG", cfg)
        assertEquals(24_691L, c.serviceFeeMinor)
        assertEquals(Charges.bpsHalfUp(1_234_567L + 24_691, 750), c.vatMinor)
        assertEquals(94_444L, c.vatMinor)
    }

    @Test fun staysExactForVeryLargeAmounts() {
        assertEquals(675_000_000_000_000L, Charges.bpsHalfUp(9_000_000_000_000_000, 750))
        assertEquals(9_000_000_000_000_000L, Charges.bpsHalfUp(9_000_000_000_000_000, 10_000))
    }

    @Test fun clampsTheFee() {
        assertEquals(10_000L, Charges.serviceFee(100_000, "NGN", cfg))
        assertEquals(10_000L, Charges.serviceFee(500_000, "NGN", cfg))
        assertEquals(250_000L, Charges.serviceFee(12_500_000, "NGN", cfg))
        assertEquals(250_000L, Charges.serviceFee(50_000_000, "NGN", cfg))
        assertEquals(0L, Charges.serviceFee(0, "NGN", cfg))
    }

    @Test fun convertsTheNgnBoundsIntoTheCheckoutCurrency() {
        val minUsd = StaticFX.convert(10_000, "NGN", "USD")
        val maxUsd = StaticFX.convert(250_000, "NGN", "USD")
        assertEquals(7L, minUsd)
        assertEquals(164L, maxUsd)
        assertEquals(minUsd, Charges.serviceFee(100, "USD", cfg))
        assertEquals(maxUsd, Charges.serviceFee(10_000_000, "USD", cfg))
        assertEquals(minOf(maxUsd, maxOf(minUsd, 100L)), Charges.serviceFee(5_000, "USD", cfg))
    }

    @Test fun chargesVatOnlyForNigeriaInNaira() {
        assertTrue(Charges.vatApplies("NG", "NGN", cfg))
        assertFalse(Charges.vatApplies("GH", "NGN", cfg))
        assertFalse(Charges.vatApplies("NG", "USD", cfg))
        assertFalse(Charges.vatApplies(null, "NGN", cfg))
        val gh = Charges.compute(10_000, 2_000, "GHS", "GH", cfg)
        assertEquals(0L, gh.vatMinor)
        assertEquals(0, gh.vatRateBps)
        assertEquals(10_000L + 2_000 + gh.serviceFeeMinor, gh.totalMinor)
    }

    @Test fun storePickupSameVatRule() {
        val c = Charges.compute(2_500_000, 0, "NGN", "NG", cfg)
        assertEquals(191_250L, c.vatMinor)
        assertEquals(2_741_250L, c.totalMinor)
    }

    @Test fun turnsEachChargeOffAtZero() {
        val noVat = Charges.compute(2_500_000, 300_000, "NGN", "NG", cfg.copy(vatRateBps = 0))
        assertEquals(0L, noVat.vatMinor)
        assertEquals(0, noVat.vatRateBps)
        assertEquals(50_000L, noVat.serviceFeeMinor)
        val noFee = Charges.compute(2_500_000, 300_000, "NGN", "NG", cfg.copy(buyerFeeBps = 0))
        assertEquals(0L, noFee.serviceFeeMinor)
        assertEquals(187_500L, noFee.vatMinor)
        val neither = Charges.compute(2_500_000, 300_000, "NGN", "NG", cfg.copy(buyerFeeBps = 0, vatRateBps = 0))
        assertEquals(2_800_000L, neither.totalMinor)
    }

    @Test fun splitsAcrossBrandOrdersWithPartsThatSumExactly() {
        assertEquals(listOf(34L, 33L, 33L), Charges.splitProRata(100, listOf(1, 1, 1)))
        assertEquals(listOf(3L, 3L, 4L), Charges.splitProRata(10, listOf(3, 3, 4)))
        assertEquals(listOf(40_000L, 10_000L), Charges.splitProRata(50_000, listOf(2_000_000, 500_000)))
        assertEquals(listOf(7L, 0L), Charges.splitProRata(7, listOf(0, 0)))
        assertEquals(listOf(0L, 0L), Charges.splitProRata(0, listOf(5, 6)))
        assertEquals(listOf(0L, 1L), Charges.splitProRata(1, listOf(1, 3)))
        for (seed in 1 until 200) {
            val weights = (0 until (seed % 5) + 1).map { i -> ((seed.toLong() * 7919 + i * 104_729L) % 9_999_991) + 1 }
            val total = (seed.toLong() * 15_485_863) % 1_000_003
            val parts = Charges.splitProRata(total, weights)
            assertEquals(total, parts.sum())
            val sum = weights.sum().toDouble()
            parts.forEachIndexed { i, p -> assertTrue(abs(p - total * weights[i] / sum) < 1) }
        }
    }

    @Test fun refundsVatProRataOnAPartialRefund() {
        assertEquals(75_000L, Charges.vatForPartialRefund(2_500_000, 50_000, 191_250, 1_000_000))
        assertEquals(187_500L, Charges.vatForPartialRefund(2_500_000, 50_000, 191_250, 2_500_000))
        assertEquals(41_250L, Charges.vatForPartialRefund(2_500_000, 50_000, 191_250, 2_500_000, 150_000))
        assertEquals(0L, Charges.vatForPartialRefund(2_500_000, 50_000, 0, 1_000_000))
    }

    @Test fun labelsTheVatLine() {
        assertEquals("VAT (7.5%)", Charges.vatLabel(750))
        assertEquals("VAT (10%)", Charges.vatLabel(1000))
        assertEquals("VAT (12.34%)", Charges.vatLabel(1234))
    }

    @Test fun vatNote() {
        assertEquals("VAT is charged on the pieces and the service fee, not on delivery.", Charges.vatNote(true, 750))
        assertEquals("VAT applies only to orders delivered in Nigeria.", Charges.vatNote(false, 750))
        assertNull(Charges.vatNote(false, 0))
    }

    @Test fun decodesServerConfigAndDtos() {
        val opts = YardJson.decodeFromString(BagCheckoutOptions.serializer(), """{"mode":"live","provider":"bachs","currencies":["NGN"],"charges":{"vatRateBps":0,"buyerFeeBps":150,"buyerFeeMinMinor":5000,"buyerFeeMaxMinor":250000}}""")
        assertEquals(ChargesConfig(vatRateBps = 0, buyerFeeBps = 150, buyerFeeMinMinor = 5000, buyerFeeMaxMinor = 250_000), opts.charges)
        assertEquals(ChargesConfig.DEFAULTS, YardJson.decodeFromString(BagCheckoutOptions.serializer(), """{"mode":"live"}""").charges)
        val checkout = YardJson.decodeFromString(OrderCheckout.serializer(), """{"id":"co_1","status":"paid","currency":"NGN","subtotalMinor":2500000,"shippingMinor":300000,"vatMinor":191250,"vatRateBps":750,"serviceFeeMinor":50000,"totalMinor":3041250}""")
        assertEquals(191_250, checkout.vatMinor)
        assertEquals(750, checkout.vatRateBps)
        assertEquals(50_000, checkout.serviceFeeMinor)
        val started = YardJson.decodeFromString(BagCheckout.serializer(), """{"id":"co_3","status":"pending_payment","currency":"NGN","serviceFeeMinor":50000,"vatMinor":191250,"vatRateBps":750}""")
        assertEquals(50_000, started.serviceFeeMinor)
        assertEquals(191_250, started.vatMinor)
    }
}
