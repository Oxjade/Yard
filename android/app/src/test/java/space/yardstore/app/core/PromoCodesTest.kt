package space.yardstore.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.Charges
import space.yardstore.app.core.models.ChargesConfig
import space.yardstore.app.core.models.PromoCodes
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.bag.BagCheckout
import space.yardstore.app.features.bag.BagPromoCheck
import space.yardstore.app.features.bag.BagStartCheckoutBody
import space.yardstore.app.features.orders.OrderCheckout
import space.yardstore.app.features.orders.OrderSummary
import space.yardstore.app.features.studio.StudioOrderDetail

/** Promo codes outside the checkout screen: how a code is written, the rows, and what the server sends. */
class PromoCodesTest {
    @Test fun cleansACodeAsItIsTyped() {
        assertEquals("WELCOME10", PromoCodes.clean(" welcome 10 "))
        assertEquals("SAVE20", PromoCodes.clean("save-20"))
        assertEquals("", PromoCodes.clean("  \n"))
        assertEquals("", PromoCodes.clean("é₦"))
        assertEquals(20, PromoCodes.clean("A".repeat(30)).length)
    }

    @Test fun writesTheRow() {
        assertEquals("Promo WELCOME10", PromoCodes.label("WELCOME10"))
        assertEquals("Promo WELCOME10, SAVE20", PromoCodes.label(listOf("WELCOME10", "SAVE20")))
        assertEquals("Promo", PromoCodes.label(null))
        assertEquals("Promo", PromoCodes.label(listOf("")))
        assertEquals("−₦2,500", PromoCodes.amount(250_000, "NGN"))
        assertEquals(2_500_000, PromoCodes.beforeDiscount(2_250_000, 250_000))
        assertEquals(2_500_000, PromoCodes.beforeDiscount(2_500_000, 0))
    }

    /** The server's worked rule: fee on the pieces after the discount, delivery untouched. */
    @Test fun theFeeIsOnThePiecesAfterTheDiscount() {
        // ₦25,000 of pieces, 10% off, ₦3,000 delivery: 2% of ₦22,500 is ₦450.
        val c = Charges.compute(2_500_000 - 250_000L, 300_000, "NGN", "NG", ChargesConfig.DEFAULTS)
        assertEquals(45_000L, c.serviceFeeMinor)
        assertEquals(2_250_000L + 300_000 + 45_000, c.totalMinor)
        // The fee's lowest amount still holds on what is left (₦100).
        assertEquals(10_000L, Charges.compute(100_000, 0, "NGN", "NG", ChargesConfig.DEFAULTS).serviceFeeMinor)
    }

    @Test fun readsTheAnswerLeniently() {
        val full = YardJson.decodeFromString(
            BagPromoCheck.serializer(),
            """{"applied":[{"brandId":"brd_a","brandName":"Acme","code":"WELCOME10","label":"10% off","discountMinor":228000,"lines":[{"variantId":"v","discountMinor":228000}]}],"refused":[{"code":"OLD","message":"This code has ended."}],"discountMinor":228000}""",
        )
        assertEquals("WELCOME10", full.applied.single().code)
        assertEquals("10% off", full.applied.single().label)
        assertEquals("This code has ended.", full.refused.single().message)
        assertEquals(BagPromoCheck(), YardJson.decodeFromString(BagPromoCheck.serializer(), "{}"))
    }

    @Test fun knowsAServerWithPromoCodes() {
        assertEquals(true, BagPromoCheck.isThere(405)) // only POST there
        assertEquals(false, BagPromoCheck.isThere(404)) // an older server: no checkout called "promo"
        for (unclear in listOf(0, 401, 429, 500, 503)) assertNull(BagPromoCheck.isThere(unclear))
        assertTrue(BagPromoCheck.isMissing(405))
        assertTrue(BagPromoCheck.isMissing(404))
        assertFalse(BagPromoCheck.isMissing(429))
    }

    @Test fun checkoutBodyLeavesTheFieldOutWithoutCodes() {
        val ship = """{"idempotencyKey":"k","currency":"NGN","shipTo":{"name":"A","line1":"B","city":"C","country":"NG"},"shipping":[]"""
        val without = YardJson.decodeFromString(BagStartCheckoutBody.serializer(), "$ship}")
        assertFalse(YardJson.encodeToString(BagStartCheckoutBody.serializer(), without).contains("promoCodes"))
        val with = without.copy(promoCodes = listOf("WELCOME10"))
        assertTrue(YardJson.encodeToString(BagStartCheckoutBody.serializer(), with).contains("\"promoCodes\":[\"WELCOME10\"]"))
    }

    @Test fun readsDiscountsOnCheckoutsAndOrders() {
        val started = YardJson.decodeFromString(BagCheckout.serializer(), """{"id":"co_1","status":"paid","currency":"NGN","subtotalMinor":2052000,"discountMinor":228000,"promoCodes":["WELCOME10"],"totalMinor":2543040}""")
        assertEquals(228_000, started.discountMinor)
        assertEquals(listOf("WELCOME10"), started.promoCodes)
        val older = YardJson.decodeFromString(BagCheckout.serializer(), """{"id":"co_2","status":"paid","currency":"NGN","subtotalMinor":2280000}""")
        assertEquals(0, older.discountMinor)
        assertTrue(older.promoCodes.isEmpty())

        val confirmed = YardJson.decodeFromString(OrderCheckout.serializer(), """{"id":"co_1","status":"paid","currency":"NGN","subtotalMinor":2052000,"discountMinor":228000,"promoCodes":["WELCOME10"]}""")
        assertEquals("Promo WELCOME10", PromoCodes.label(confirmed.promoCodes))
        assertEquals(0, YardJson.decodeFromString(OrderCheckout.serializer(), """{"id":"co_1","status":"paid","currency":"NGN","discountMinor":null}""").discountMinor)

        val summary = YardJson.decodeFromString(OrderSummary.serializer(), """{"id":"or_1","currency":"NGN","subtotalMinor":2052000,"discountMinor":228000,"promoCode":"WELCOME10"}""")
        assertEquals(2_280_000, PromoCodes.beforeDiscount(summary.subtotalMinor, summary.discountMinor))
        assertEquals("Promo WELCOME10", PromoCodes.label(summary.promoCode))
        assertEquals(0, YardJson.decodeFromString(OrderSummary.serializer(), """{"id":"or_1","currency":"NGN","subtotalMinor":2280000,"promoCode":null}""").discountMinor)

        val studio = YardJson.decodeFromString(StudioOrderDetail.serializer(), """{"id":"mo_1","currency":"NGN","subtotalMinor":2052000,"discountMinor":228000,"promoCode":"WELCOME10"}""")
        assertEquals(228_000L, studio.discountMinor)
        assertEquals("WELCOME10", studio.promoCode)
        assertEquals(0L, YardJson.decodeFromString(StudioOrderDetail.serializer(), """{"id":"mo_1"}""").discountMinor)
    }
}
