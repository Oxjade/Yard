package space.yardstore.app.features.shop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from the website's `src/server/catalog/price-filter.test.ts` (lib/price-filter.ts). */
class PriceFilterTest {
    private fun r(min: Double? = null, max: Double? = null) = PriceFilterRange(min, max)

    @Test fun presetsPerCurrency() {
        assertEquals(listOf(r(max = 10_000.0), r(10_000.0, 25_000.0), r(25_000.0, 50_000.0), r(min = 50_000.0)), PriceFilter.presets("NGN"))
        assertEquals(listOf(r(max = 6.0), r(6.0, 15.0), r(15.0, 30.0), r(min = 30.0)), PriceFilter.presets("USD"))
        assertEquals(listOf(r(max = 1000.0), r(1000.0, 2500.0), r(2500.0, 5000.0), r(min = 5000.0)), PriceFilter.presets("JPY"))
        for (c in listOf("GBP", "EUR", "GHS", "KES", "ZAR", "KRW", "MXN")) {
            val p = PriceFilter.presets(c)
            assertEquals(c, 4, p.size)
            val edges = p.flatMap { listOfNotNull(it.min, it.max) }
            for (i in 1 until edges.size) assertTrue("$c edges ascend", edges[i] >= edges[i - 1])
        }
        assertEquals(6.0, PriceFilter.niceRound(6.58), 0.0)
        assertEquals(1000.0, PriceFilter.niceRound(993.0), 0.0)
        assertEquals(15.0, PriceFilter.niceRound(16.4), 0.0)
    }

    @Test fun convertsRangesOutwards() {
        assertEquals(r(6.0, 17.0), PriceFilter.convertRange(r(10_000.0, 25_000.0), "NGN", "USD"))
        assertEquals(r(min = 10.0), PriceFilter.convertRange(r(min = 10.0), "USD", "USD"))
    }

    @Test fun labelsPresetsAndTypedRanges() {
        assertEquals("Under ₦10K", PriceFilter.rangeLabel(r(max = 10_000.0), "NGN"))
        assertEquals("₦10K–₦25K", PriceFilter.rangeLabel(r(10_000.0, 25_000.0), "NGN"))
        assertEquals("₦25K–₦50K", PriceFilter.rangeLabel(r(25_000.0, 50_000.0), "NGN"))
        assertEquals("₦50K+", PriceFilter.rangeLabel(r(min = 50_000.0), "NGN"))
        assertEquals("From ₦12K", PriceFilter.rangeLabel(r(min = 12_000.0), "NGN"))
        assertEquals("Up to ₦8K", PriceFilter.rangeLabel(r(max = 8_000.0), "NGN"))
        assertEquals("$6–$15", PriceFilter.rangeLabel(r(6.0, 15.0), "USD"))
        assertEquals("Under $6", PriceFilter.rangeLabel(r(max = 6.0), "USD"))
        assertEquals("$30+", PriceFilter.rangeLabel(r(min = 30.0), "USD"))
        assertEquals("£2.50–£8", PriceFilter.rangeLabel(r(2.5, 8.0), "GBP"))
        assertEquals("", PriceFilter.rangeLabel(r(), "NGN"))
    }

    @Test fun chipLabelInTheShopperCurrency() {
        assertEquals("Price", PriceFilter.chipLabel(null, "NGN"))
        assertEquals("₦25K–₦50K", PriceFilter.chipLabel(PriceFilterValue(r(25_000.0, 50_000.0), "NGN"), "NGN"))
        // A range set in naira, shown after the shopper switched to dollars.
        assertEquals("$6–$17", PriceFilter.chipLabel(PriceFilterValue(r(10_000.0, 25_000.0), "NGN"), "USD"))
    }

    @Test fun parsesATypedBound() {
        assertEquals(PriceFilter.Bound.Value(10_000.0), PriceFilter.parseBound("10,000", "NGN"))
        assertEquals(PriceFilter.Bound.Value(49.99), PriceFilter.parseBound(" 49.99 ", "USD"))
        assertEquals(PriceFilter.Bound.Empty, PriceFilter.parseBound("", "NGN"))
        assertEquals(PriceFilter.Bound.Empty, PriceFilter.parseBound(null, "NGN"))
        for (bad in listOf("-5", "1e5", "abc", "1.234", "99999999999")) assertEquals(bad, PriceFilter.Bound.Invalid, PriceFilter.parseBound(bad, "USD"))
        assertEquals(PriceFilter.Bound.Invalid, PriceFilter.parseBound("1.5", "JPY"))
    }

    @Test fun checksTheFieldsLikeTheWebsite() {
        assertEquals(PriceFilter.FieldCheck(range = r(10_000.0, 25_000.0)), PriceFilter.check("10,000", "25,000", "NGN"))
        // A zero minimum is no minimum.
        assertEquals(r(max = 5_000.0), PriceFilter.check("0", "5000", "NGN").range)
        assertEquals("Max must be higher than min.", PriceFilter.check("50000", "100", "NGN").maxError)
        assertEquals("Enter an amount of zero or more.", PriceFilter.check("-1", "", "NGN").minError)
        assertEquals("Enter an amount above zero.", PriceFilter.check("", "0", "NGN").maxError)
        assertEquals("Enter a smaller amount.", PriceFilter.check("", "2000000000", "NGN").maxError)
        assertFalse(PriceFilter.check("abc", "", "NGN").isValid)
        assertEquals(r(), PriceFilter.check("", "", "NGN").range)
    }

    @Test fun groupsForTheFields() {
        assertEquals("10,000", PriceFilter.grouped(10_000.0, "NGN"))
        assertEquals("49.99", PriceFilter.grouped(49.99, "USD"))
        assertEquals("1,500", PriceFilter.grouped(1500.0, "JPY"))
    }

    @Test fun buildsTheRequests() {
        assertEquals(emptyList<Pair<String, String?>>(), PriceFilter.catalogQuery(null))
        assertEquals(
            listOf("minPrice" to "10000", "maxPrice" to "25000", "cur" to "NGN"),
            PriceFilter.catalogQuery(PriceFilterValue(r(10_000.0, 25_000.0), "NGN")),
        )
        assertEquals(listOf("maxPrice" to "49.99", "cur" to "USD"), PriceFilter.catalogQuery(PriceFilterValue(r(max = 49.99), "USD")))
        // Search: minor units of the search currency.
        assertEquals(listOf("min" to "1000000", "max" to "2500000"), PriceFilter.searchQuery(PriceFilterValue(r(10_000.0, 25_000.0), "NGN"), "NGN"))
        assertEquals(listOf("min" to "600"), PriceFilter.searchQuery(PriceFilterValue(r(min = 6.0), "USD"), "USD"))
        assertEquals(listOf("max" to "658"), PriceFilter.searchQuery(PriceFilterValue(r(max = 10_000.0), "NGN"), "USD"))
        assertNull(PriceFilter.catalogQuery(PriceFilterValue(r(), "NGN")).firstOrNull())
        assertEquals("NGN", PriceFilter.filterCurrency("xyz"))
        assertEquals("USD", PriceFilter.filterCurrency("usd"))
    }
}
