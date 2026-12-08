package space.yardstore.app.features.bag

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.bag.DeliveryPlan.Brand
import space.yardstore.app.features.bag.DeliveryPlan.Mark
import space.yardstore.app.features.bag.DeliveryPlan.Preference

/** Multi-brand delivery: "Set all" (Cheapest / Fastest) and "Your parcels". Mirrors iOS DeliveryPlanTests. */
@OptIn(ExperimentalCoroutinesApi::class)
class DeliveryPlanTest {
    @Before fun setUp() = Dispatchers.setMain(StandardTestDispatcher())
    @After fun tearDown() = Dispatchers.resetMain()

    private fun opt(service: String, minor: Int, from: String?, to: String?, key: String? = null, available: Boolean = true, free: Boolean = false) =
        BagQuoteOption(
            service = service, label = service.replaceFirstChar { it.uppercase() }, available = available, priceMinor = minor, currency = "NGN",
            free = free, estimate = if (from != null || to != null) BagEstimate(from, to) else null, key = key,
        )

    private val aStd = opt("standard", 450_000, "2026-12-10", "2026-12-12")
    private val aExp = opt("express", 900_000, "2026-12-09", "2026-12-10")
    private val aPick = opt("pickup", 0, "2026-12-09", "2026-12-09", free = true)
    private val bStd = opt("standard", 320_000, "2026-12-11", "2026-12-14")
    private val bExp = opt("express", 550_000, "2026-12-10", "2026-12-11")
    private val cStd = opt("standard", 280_000, "2026-12-15", "2026-12-18")

    private fun brands(a: BagQuoteOption? = aStd, b: BagQuoteOption? = bStd, c: BagQuoteOption? = cStd) = listOf(
        Brand("b1", "Acme Studio", listOf(aStd, aExp, aPick), a, "Lagos"),
        Brand("b2", "Lagos Static", listOf(bStd, bExp), b, "Abuja"),
        Brand("b3", "Kente House", listOf(cStd, aPick.copy(label = "Kente House, Ikeja")), c),
    )

    // region Set all

    @Test fun setAllShowsOnlyWhenTwoBrandsHaveTwoDeliveryOptions() {
        assertTrue(DeliveryPlan.showsSetAll(brands()))
        val oneChoice = listOf(brands()[0], brands()[2])
        assertFalse("pickup doesn't count as a delivery option", DeliveryPlan.showsSetAll(oneChoice))
        assertFalse(DeliveryPlan.showsSetAll(listOf(brands()[0])))
        val unavailable = listOf(brands()[0], Brand("b2", "Lagos Static", listOf(bStd, bExp.copy(available = false)), bStd))
        assertFalse("an unavailable option doesn't count", DeliveryPlan.showsSetAll(unavailable))
    }

    @Test fun cheapestTakesTheLowestPriceNeverPickup() {
        assertEquals(mapOf("b1" to "standard", "b2" to "standard", "b3" to "standard"), DeliveryPlan.choices(Preference.Cheapest, brands()))
    }

    @Test fun fastestTakesTheEarliestArrival() {
        assertEquals(mapOf("b1" to "express", "b2" to "express", "b3" to "standard"), DeliveryPlan.choices(Preference.Fastest, brands()))
    }

    @Test fun tiesGoToTheFasterOrTheCheaper() {
        val slowCheap = opt("standard", 300_000, "2026-12-12", "2026-12-14", key = "c:gig:standard")
        val fastCheap = opt("express", 300_000, "2026-12-10", "2026-12-11", key = "c:kwik:express")
        assertEquals("a price tie goes to the faster", "c:kwik:express", DeliveryPlan.pick(Preference.Cheapest, listOf(slowCheap, fastCheap))?.optionKey)
        val sameDayDear = opt("express", 700_000, "2026-12-10", "2026-12-11", key = "a")
        val sameDayCheap = opt("express", 500_000, "2026-12-10", "2026-12-11", key = "b")
        assertEquals("an arrival tie goes to the cheaper", "b", DeliveryPlan.pick(Preference.Fastest, listOf(sameDayDear, sameDayCheap))?.optionKey)
    }

    @Test fun neverPicksUnavailableOrPickupAndFreeCountsAsZero() {
        val dear = opt("standard", 500_000, "2026-12-12", "2026-12-14")
        val gone = opt("express", 100, "2026-12-09", "2026-12-09", available = false)
        val freeSlow = opt("economy", 900_000, "2026-12-20", "2026-12-24", free = true)
        assertEquals("economy", DeliveryPlan.pick(Preference.Cheapest, listOf(dear, gone, aPick, freeSlow))?.optionKey)
        assertEquals("standard", DeliveryPlan.pick(Preference.Fastest, listOf(dear, gone, aPick, freeSlow))?.optionKey)
        assertNull(DeliveryPlan.pick(Preference.Fastest, listOf(aPick, gone)))
    }

    @Test fun anOptionWithoutAnEstimateIsNeverTheFastest() {
        val unknown = opt("express", 100_000, null, null)
        assertEquals("standard", DeliveryPlan.pick(Preference.Fastest, listOf(unknown, aStd))?.optionKey)
    }

    @Test fun matchesAndDifference() {
        assertTrue(DeliveryPlan.matches(Preference.Cheapest, brands()))
        assertFalse(DeliveryPlan.matches(Preference.Fastest, brands()))
        assertTrue(DeliveryPlan.matches(Preference.Fastest, brands(a = aExp, b = bExp)))
        assertEquals("+₦4,500 + ₦2,300", 680_000, DeliveryPlan.difference(Preference.Fastest, brands()))
        assertEquals(0, DeliveryPlan.difference(Preference.Cheapest, brands()))
        assertEquals(-230_000, DeliveryPlan.difference(Preference.Cheapest, brands(a = aStd, b = bExp)))
        assertNull("not priced yet", DeliveryPlan.difference(Preference.Fastest, brands(c = null)))
    }

    // endregion

    // region Your parcels

    @Test fun summaryOrdersByArrivalAndMarksFirstAndLast() {
        val s = DeliveryPlan.summary(brands())!!
        assertEquals("Everything arrives between Thu 10 and Fri 18 Dec", s.rangeLine)
        assertEquals(listOf("b1", "b2", "b3"), s.rows.map { it.brandId })
        assertEquals(listOf("10–12 Dec", "11–14 Dec", "15–18 Dec"), s.rows.map { it.words })
        assertEquals(listOf(Mark.First, null, Mark.Last), s.rows.map { it.mark })
        assertEquals(listOf("from Lagos", "from Abuja", null), s.rows.map { it.from })
        assertEquals("arrives first", Mark.First.text)
        assertEquals("arrives last", Mark.Last.text)
    }

    @Test fun summaryFollowsTheChoices() {
        val s = DeliveryPlan.summary(brands(a = aStd, b = bExp))!!
        assertEquals(listOf("b2", "b1", "b3"), s.rows.map { it.brandId })
        assertEquals("Everything arrives between Thu 10 and Fri 18 Dec", s.rangeLine)
    }

    @Test fun pickupIsReadyForPickupAndLeftOutOfTheRange() {
        val s = DeliveryPlan.summary(brands(a = aPick))!!
        assertEquals("Everything arrives between Fri 11 and Fri 18 Dec", s.rangeLine)
        assertEquals(listOf("b2", "b3", "b1"), s.rows.map { it.brandId })
        assertEquals("ready for pickup", s.rows.last().words)
        assertNull(s.rows.last().mark)
    }

    @Test fun notPricedYetCoversOnlyTheKnownOnes() {
        val s = DeliveryPlan.summary(brands(b = null, c = opt("standard", 280_000, null, null)))!!
        assertEquals("Everything arrives between Thu 10 and Sat 12 Dec", s.rangeLine)
        assertEquals(listOf("10–12 Dec", "arrival shown once priced", "arrival shown once priced"), s.rows.map { it.words })
        assertTrue(s.rows[1].isPending)
        assertEquals("one dated parcel: nothing to mark", listOf<Mark?>(null, null, null), s.rows.map { it.mark })
    }

    @Test fun noneKnownOmitsTheLine() {
        val s = DeliveryPlan.summary(brands(a = null, b = null, c = null))!!
        assertNull(s.rangeLine)
        assertEquals(3, s.rows.count { it.isPending })
    }

    @Test fun equalArrivalsAreNotMarkedAndSingleBrandHasNoSummary() {
        val s = DeliveryPlan.summary(brands(a = aStd, b = aStd.copy(), c = null))!!
        assertEquals(listOf<Mark?>(null, null, null), s.rows.map { it.mark })
        assertNull(DeliveryPlan.summary(brands().take(1)))
    }

    @Test fun rangeLineAcrossMonthsAndOneDay() {
        assertEquals("Everything arrives between Wed 30 Dec and Sat 2 Jan", DeliveryPlan.rangeLine("2026-12-30", "2027-01-02"))
        assertEquals("Everything arrives on Fri 11 Dec", DeliveryPlan.rangeLine("2026-12-11", "2026-12-11"))
    }

    // endregion

    // region Ship-from (optional, additive) and the checkout model

    @Test fun originCityDecodesLenientlyFromTheQuoteBrand() {
        val groups = YardJson.decodeFromString(
            BagShippingQuoteResponse.serializer(),
            """{"groups":[{"brandId":"b1","brand":{"id":"b1","name":"Acme","originCity":"Lagos","originCountry":"NG"},"options":[]},""" +
                """{"brandId":"b2","options":[]},{"brandId":"b3","brand":{"name":"Kente","originCity":"  "},"options":[]},""" +
                """{"brandId":"b4","brand":{"name":"Odd","originCity":7},"options":[]},{"brandId":"b5","brand":"odd","options":[]}]}""",
        ).groups.map { it.normalized() }
        assertEquals(5, groups.size)
        assertEquals("Lagos", groups[0].originCity)
        assertEquals("Acme", groups[0].brandName)
        assertNull(groups[1].originCity)
        assertNull("empty → omitted", groups[2].originCity)
        assertNull("an odd value is ignored", groups[3].originCity)
        assertEquals("Odd", groups[3].brandName)
        assertNull(groups[4].originCity)
        // GET /api/cart: the brand group's quote carries it too.
        val envelope = YardJson.decodeFromString(
            BagQuoteEnvelope.serializer(),
            """{"groups":[{"brandId":"b1","shipping":{"brandId":"b1","brand":{"originCity":"Ibadan"},"options":[]}},{"brandId":"b2","shipping":{"brandId":"b2","brand":null,"options":[]}}]}""",
        )
        assertEquals("Ibadan", envelope.groups[0].shipping?.originCity)
        assertNull(envelope.groups[1].shipping?.originCity)
    }

    @Test fun modelSetAllThenAManualChangeClearsTheSegment() {
        val model = checkoutThreeBrandsPreviewModel()
        assertNull("today's default preselection: nothing set", model.deliverySetAll)
        assertEquals(listOf("standard", "standard", "standard"), model.deliveryBrands.map { it.chosen?.optionKey })
        val defaultShipping = model.shippingMinor

        model.setAllDelivery(Preference.Fastest)
        assertEquals(Preference.Fastest, model.deliverySetAll)
        assertEquals(mapOf("b1" to "express", "b2" to "express", "b3" to "standard"), model.choices)
        assertEquals(defaultShipping!! + 680_000, model.shippingMinor)
        assertEquals("express", model.option("b1")?.optionKey)

        model.choose("b2", "standard")
        assertNull(model.deliverySetAll)
        assertNull(model.deliveryPreference)

        model.setAllDelivery(Preference.Cheapest)
        assertEquals(Preference.Cheapest, model.deliverySetAll)
        assertEquals(defaultShipping, model.shippingMinor)
        val s = DeliveryPlan.summary(model.deliveryBrands)!!
        assertEquals(listOf("from Lagos", "from Abuja", null), s.rows.map { it.from })
    }

    // endregion
}
