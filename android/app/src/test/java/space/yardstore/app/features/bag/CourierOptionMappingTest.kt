package space.yardstore.app.features.bag

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import space.yardstore.app.core.models.YardJson

/** Yard's Standard / Express courier picks at checkout (docs/APP.md "Courier delivery"). Mirrors iOS CourierOptionMappingTests. */
class CourierOptionMappingTest {
    private val answer = """
        { "groups": [ { "brandId": "b1", "brand": { "id": "b1", "name": "Lagos Static" }, "unavailable": false, "courierAtCheckout": true,
            "options": [
              { "service": "standard", "label": "Standard", "available": true, "price": { "amount": 260000, "currency": "NGN" }, "free": false,
                "transit": [2, 4], "key": "c:gig:standard", "estimate": { "arrivalFrom": "2026-12-02", "arrivalTo": "2026-12-04" },
                "courier": { "name": "GIG Logistics", "image": "https://cdn.example.com/gig.png", "eta": "2-4 working days", "expiresAt": "2026-11-29T12:00:00.000Z" } },
              { "service": "express", "label": "Express", "available": true, "price": { "amount": 450000, "currency": "NGN" }, "free": false,
                "transit": [1, 1], "key": "c:kwik:same_day",
                "courier": { "name": "Kwik", "image": null, "eta": "  ", "expiresAt": "2026-11-29T12:00:00.000Z" } },
              { "service": "pickup", "label": "Lagos Static, Yaba", "available": true, "price": { "amount": 0, "currency": "NGN" }, "free": true, "transit": [0, 0], "key": "pickup" }
            ] } ] }
    """.trimIndent()

    private fun group() = YardJson.decodeFromString(BagShippingQuoteResponse.serializer(), answer).groups.single().normalized()

    @Test fun standardAndExpressAreTitledByYardWithTheCourierSecondary() {
        val (standard, express, pickup) = group().options
        assertEquals("Standard", standard.title)
        assertEquals("via GIG Logistics", standard.viaText)
        assertEquals("https://cdn.example.com/gig.png", standard.courier?.image)
        assertEquals("2-4 working days", standard.detailNote)
        assertEquals(260_000, standard.priceMinor)
        assertEquals("Express", express.title)
        assertEquals("via Kwik", express.viaText)
        assertNull(express.courier?.image)
        assertEquals("a blank courier ETA falls back to the transit days", "1 business day in transit", express.detailNote)
        assertEquals("Lagos Static, Yaba", pickup.title)
        assertNull(pickup.viaText)
        assertEquals("Collect from the brand's store", pickup.detailNote)
    }

    @Test fun placingSendsServiceAndKeyAndTheKeyDecides() {
        val q = group()
        assertEquals("c:gig:standard", q.option(null)?.optionKey)
        val choice = BagStartCheckoutBody.Choice.of("b1", q.option("c:kwik:same_day")!!)
        assertEquals(BagStartCheckoutBody.Choice("b1", "express", "c:kwik:same_day"), choice)
        assertEquals("""{"brandId":"b1","service":"express","option":"c:kwik:same_day"}""", YardJson.encodeToString(BagStartCheckoutBody.Choice.serializer(), choice))
    }

    @Test fun aKeyNoLongerOfferedFallsBack() {
        assertEquals("c:gig:standard", group().option("c:dhl:express")?.optionKey)
    }

    @Test fun brandOwnRatesHaveNoCourierLine() {
        val o = YardJson.decodeFromString(BagQuoteOption.serializer(), """{"service":"express","label":"Express","available":true,"priceMinor":1500,"currency":"GBP","free":false,"transit":[1,2]}""")
        assertEquals("Express", o.title)
        assertNull(o.viaText)
        assertNull(o.detailNote)
        assertEquals("express", o.optionKey)
    }
}
