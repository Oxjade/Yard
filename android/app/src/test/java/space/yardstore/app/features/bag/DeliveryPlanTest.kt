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
import space.yardstore.app.features.bag.DeliveryPlan.Selection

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

    // region Order-level choice

    @Test fun standardIsEachBrandsCheapestNeverPickup() {
        assertEquals(mapOf("b1" to "standard", "b2" to "standard", "b3" to "standard"), DeliveryPlan.choices(Preference.Cheapest, brands()))
        assertEquals("Standard", Preference.Cheapest.title)
        assertEquals("Express", Preference.Fastest.title)
    }

    @Test fun expressIsEachBrandsFastest() {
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

    @Test fun orderTotalsAndArrival() {
        val standard = DeliveryPlan.quote(Preference.Cheapest, brands())
        assertEquals(450_000 + 320_000 + 280_000, standard.totalMinor)
        assertEquals("Everything arrives by Fri 18 Dec", standard.arrival)
        val express = DeliveryPlan.quote(Preference.Fastest, brands())
        assertEquals(900_000 + 550_000 + 280_000, express.totalMinor)
        assertEquals("Everything arrives by Fri 18 Dec", express.arrival)
        val twoFast = DeliveryPlan.quote(Preference.Fastest, brands().take(2))
        assertEquals("Everything arrives by Fri 11 Dec", twoFast.arrival)
        assertNull("a brand not priced yet: no total", DeliveryPlan.quote(Preference.Cheapest, brands(c = null).map { if (it.brandId == "b3") it.copy(options = emptyList()) else it }).totalMinor)
        assertEquals(DeliveryPlan.Quote(450_000 + 550_000 + 280_000, "Everything arrives by Fri 18 Dec"), DeliveryPlan.current(brands(b = bExp)))
        assertEquals("pickup is left out of the arrival", "Everything arrives by Fri 18 Dec", DeliveryPlan.current(brands(a = aPick)).arrival)
        assertNull(DeliveryPlan.current(brands(a = null, b = null, c = null)).arrival)
    }

    @Test fun expressOnlyWhenItDiffersWithAStandardOnlyNote() {
        assertTrue(DeliveryPlan.offersExpress(brands()))
        assertEquals("Kente House ships Standard only", DeliveryPlan.standardOnlyNote(brands()))
        val twoSlow = brands() + Brand("b4", "Ember Goods", listOf(cStd.copy()), cStd)
        assertEquals("2 brands ship Standard only", DeliveryPlan.standardOnlyNote(twoSlow))
        val allFaster = brands().take(2)
        assertNull(DeliveryPlan.standardOnlyNote(allFaster))
        val onlyStandard = listOf(Brand("b1", "A", listOf(aStd, aPick), aStd), Brand("b3", "K", listOf(cStd), cStd))
        assertFalse(DeliveryPlan.offersExpress(onlyStandard))
        assertNull(DeliveryPlan.standardOnlyNote(onlyStandard))
    }

    @Test fun expressSubtitleSaysWhatItSpeedsUp() {
        assertEquals("Kente House bounds both: say what Express speeds up", "2 parcels arrive sooner, by Fri 11 Dec", DeliveryPlan.expressDetail(brands()))
        assertEquals("Express brings the whole order forward", "Everything arrives by Fri 11 Dec", DeliveryPlan.expressDetail(brands().take(2)))
        val oneFaster = listOf(brands()[0], brands()[2])
        assertEquals("1 parcel arrives sooner, by Thu 10 Dec", DeliveryPlan.expressDetail(oneFaster))
        val undated = brands().map { b -> b.copy(options = b.options.map { it.copy(estimate = null) }) }
        assertEquals("no estimates: nothing to say", null, DeliveryPlan.expressDetail(undated))
    }

    @Test fun selectionIsStandardExpressOrCustom() {
        assertEquals(Selection.Standard, DeliveryPlan.selection(brands()))
        assertEquals(Selection.Express, DeliveryPlan.selection(brands(a = aExp, b = bExp)))
        assertEquals(Selection.Custom, DeliveryPlan.selection(brands(a = aExp)))
        assertEquals("pickup chosen for a brand: custom", Selection.Custom, DeliveryPlan.selection(brands(a = aPick)))
        val unpriced = brands(a = null, b = null, c = null).map { it.copy(options = emptyList()) }
        assertEquals("nothing to pick yet: Standard", Selection.Standard, DeliveryPlan.selection(unpriced))
    }

    @Test fun pickupOffered() {
        assertTrue(DeliveryPlan.offersPickup(brands()))
        assertFalse(DeliveryPlan.offersPickup(brands().drop(1).map { it.copy(options = it.options.filter { o -> o.service != "pickup" }) }))
    }

    // endregion

    // region Your parcels

    @Test fun parcelsInArrivalOrderWithFirstAndLast() {
        val rows = DeliveryPlan.parcels(brands())
        assertEquals(listOf("b1", "b2", "b3"), rows.map { it.brandId })
        assertEquals(listOf("10–12 Dec", "11–14 Dec", "15–18 Dec"), rows.map { it.words })
        assertEquals(listOf(Mark.First, null, Mark.Last), rows.map { it.mark })
        assertEquals(listOf("from Lagos", "from Abuja", null), rows.map { it.from })
        assertEquals(listOf(450_000, 320_000, 280_000), rows.map { it.option?.priceMinor })
        assertEquals("arrives first", Mark.First.text)
        assertEquals("arrives last", Mark.Last.text)
    }

    @Test fun parcelsFollowTheChoices() {
        assertEquals(listOf("b2", "b1", "b3"), DeliveryPlan.parcels(brands(b = bExp)).map { it.brandId })
    }

    @Test fun pickupIsReadyForPickupAfterTheDatedOnes() {
        val rows = DeliveryPlan.parcels(brands(a = aPick))
        assertEquals(listOf("b2", "b3", "b1"), rows.map { it.brandId })
        assertEquals("ready for pickup", rows.last().words)
        assertNull(rows.last().mark)
    }

    @Test fun notPricedYet() {
        val rows = DeliveryPlan.parcels(brands(b = null, c = opt("standard", 280_000, null, null)))
        assertEquals(listOf("10–12 Dec", "arrival shown once priced", "arrival shown once priced"), rows.map { it.words })
        assertTrue(rows[1].isPending)
        assertNull(rows[1].option)
        assertEquals("one dated parcel: nothing to mark", listOf<Mark?>(null, null, null), rows.map { it.mark })
    }

    @Test fun equalArrivalsAreNotMarked() {
        assertEquals(listOf<Mark?>(null, null, null), DeliveryPlan.parcels(brands(a = aStd, b = aStd.copy(), c = null)).map { it.mark })
    }

    @Test fun arrivesBy() {
        assertEquals("Everything arrives by Sat 2 Jan", DeliveryPlan.arrivesBy("2027-01-02"))
        assertNull(DeliveryPlan.arrivesBy("soon"))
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

    @Test fun modelDefaultsToStandardExpressThenPerBrandIsCustom() {
        val model = checkoutThreeBrandsPreviewModel()
        assertEquals(Preference.Cheapest, model.orderDelivery)
        assertTrue(model.choices.isEmpty())
        assertEquals(Selection.Standard, DeliveryPlan.selection(model.deliveryBrands))
        assertEquals(listOf("standard", "c:gig:standard", "standard"), model.deliveryBrands.map { it.chosen?.optionKey })
        val standardShipping = model.shippingMinor!!
        assertEquals(1_050_000, standardShipping)
        assertFalse(model.perBrandOpen)

        model.chooseOrderDelivery(Preference.Fastest)
        assertEquals(Selection.Express, DeliveryPlan.selection(model.deliveryBrands))
        assertEquals("express", model.option("b1")?.optionKey)
        assertEquals("c:kwik:express", model.choiceKey("b2"))
        assertEquals(standardShipping + 680_000, model.shippingMinor)

        model.choose("b2", "c:gig:standard")
        assertEquals(Selection.Custom, DeliveryPlan.selection(model.deliveryBrands))
        assertEquals("c:gig:standard", model.option("b2")?.optionKey)
        assertEquals(standardShipping + 450_000, model.shippingMinor)

        model.chooseOrderDelivery(Preference.Cheapest)
        assertTrue("per-brand picks let go", model.choices.isEmpty())
        assertEquals(standardShipping, model.shippingMinor)
        assertEquals(listOf("from Lagos", "from Abuja", null), DeliveryPlan.parcels(model.deliveryBrands).map { it.from })
        assertFalse(model.deliveryNeedsAttention("b1"))
    }

    // endregion
}
