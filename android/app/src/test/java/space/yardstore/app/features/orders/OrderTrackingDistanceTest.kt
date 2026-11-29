package space.yardstore.app.features.orders

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.YardJson

/** DeliveryDto.tracking, the "how far away is your order" notice (docs/APP.md). Mirrors iOS OrderTrackingDistanceTests. */
class OrderTrackingDistanceTest {
    private fun order(merchant: String, fulfilment: String = "unfulfilled", delivery: String): OrderDetail =
        YardJson.decodeFromString(
            OrderDetailResponse.serializer(),
            """{ "order": { "id": "o1", "reference": "YD-1", "currency": "NGN", "totalMinor": 100,
                 "states": { "merchant": "$merchant", "payment": "paid", "fulfilment": "$fulfilment" },
                 "lines": [], "timeline": [], "delivery": $delivery } }""",
        ).order

    private val pickupTracking = """
        { "service": "standard", "events": [], "tracking": { "stage": "preparing", "distanceKm": 12, "distanceFrom": "pickup",
          "approximate": true, "sameCity": false, "parcelLocation": null, "message": "Your order is about 12 km away, at Lagos Static's pickup point" } }
    """.trimIndent()

    @Test fun decodesTheTrackingDistance() {
        val o = order("paid", delivery = pickupTracking)
        val t = o.delivery?.tracking!!
        assertEquals("preparing", t.stage)
        assertEquals(12.0, t.distanceKm!!, 0.0)
        assertEquals("pickup", t.distanceFrom)
        assertTrue(t.approximate)
        assertFalse(t.sameCity)
        assertNull(t.parcelLocation)
        assertEquals("Your order is about 12 km away, at Lagos Static's pickup point", o.distanceNotice?.message)
        assertEquals("As the crow flies from the pickup point, by city. Updates when the courier reports where it is.", t.note)
    }

    @Test fun notes() {
        assertEquals(
            "As the crow flies from the pickup point. Updates when the courier reports where it is.",
            OrderTrackingDistance(stage = "preparing", distanceKm = 4.3, distanceFrom = "pickup", message = "m").note,
        )
        assertEquals(
            "As the crow flies, from the courier's last update.",
            OrderTrackingDistance(stage = "on_the_way", distanceKm = 80.0, distanceFrom = "parcel", parcelLocation = "Ibadan hub", message = "m").note,
        )
        assertEquals(
            "As the crow flies, from the courier's last update (by city).",
            OrderTrackingDistance(stage = "on_the_way", distanceKm = 80.0, distanceFrom = "parcel", approximate = true, message = "m").note,
        )
        assertNull(OrderTrackingDistance(stage = "out_for_delivery", message = "Out for delivery — on its way to you").note)
    }

    @Test fun parcelTrackingKeepsTheCourierLocation() {
        val o = order(
            "shipped", "shipped",
            """{ "events": [], "tracking": { "stage": "on_the_way", "distanceKm": 118, "distanceFrom": "parcel", "approximate": false, "sameCity": false,
                 "parcelLocation": "Ibadan hub", "message": "Your order is about 118 km away (last reported in Ibadan hub)" } }""",
        )
        assertEquals("Ibadan hub", o.distanceNotice?.parcelLocation)
        assertEquals("Your order is about 118 km away (last reported in Ibadan hub)", o.distanceNotice?.message)
    }

    @Test fun nullMissingOrMalformedShowsNothing() {
        assertNull(order("paid", delivery = """{ "events": [], "tracking": null }""").distanceNotice)
        assertNull("older servers", order("paid", delivery = """{ "events": [] }""").distanceNotice)
        assertNull(order("paid", delivery = """{ "events": [], "tracking": "x" }""").distanceNotice)
        assertNull(order("paid", delivery = """{ "events": [], "tracking": { "stage": "preparing", "message": " " } }""").distanceNotice)
        assertNull(order("paid", delivery = "null").distanceNotice)
    }

    @Test fun hiddenOnceDeliveredOrCancelled() {
        assertNotNull(order("processing", delivery = pickupTracking).distanceNotice)
        assertNull(order("delivered", "delivered", pickupTracking).distanceNotice)
        assertNull(order("cancelled", delivery = pickupTracking).distanceNotice)
        assertNull(order("refunded", delivery = pickupTracking).distanceNotice)
        assertNull(order("shipped", "delivered", pickupTracking).distanceNotice)
    }
}
