package space.yardstore.app.core.activity

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.YardJson

/** The bodies of `POST /api/activity`: 50 events and 16 KB at most, and only the fields the server takes. */
class ActivityBatchesTest {
    private fun events(body: String) = YardJson.parseToJsonElement(body).jsonObject.getValue("events").jsonArray

    @Test fun nothingIsNoBody() = assertTrue(ActivityBatches.bodies(emptyList()).isEmpty())

    @Test fun atMostFiftyEventsInABody() {
        val bodies = ActivityBatches.bodies(List(120) { ActivityEvent.seen("p$it", ActivitySource.ForYou) })
        assertEquals(listOf(50, 50, 20), bodies.map { events(it).size })
        // In the order they happened.
        assertEquals(List(120) { "p$it" }, bodies.flatMap { b -> events(b).map { it.jsonObject.getValue("productId").jsonPrimitive.content } })
    }

    @Test fun atMostSixteenKilobytesInABody() {
        // 80 letters of 3 bytes each: about 330 bytes an event, so fewer than 50 fit.
        val bodies = ActivityBatches.bodies(List(100) { ActivityEvent.search("₦".repeat(80), 3, null).copy(brandId = "b".repeat(80), categorySlug = "c".repeat(60)) })
        assertTrue(bodies.size > 2)
        assertTrue(bodies.all { it.toByteArray().size <= ActivityBatches.MAX_BYTES })
        assertTrue(bodies.dropLast(1).all { events(it).size < 50 })
        assertEquals(100, bodies.sumOf { events(it).size })
    }

    @Test fun oneEventTooLargeIsLeftOut() {
        val bodies = ActivityBatches.bodies(listOf(ActivityEvent.seen("x".repeat(20_000), null), ActivityEvent.seen("p1", null)))
        assertEquals(1, bodies.size)
        assertEquals("p1", events(bodies.single()).single().jsonObject.getValue("productId").jsonPrimitive.content)
    }

    @Test fun onlyTheFieldsOfItsKind() {
        val body = ActivityBatches.bodies(
            listOf(
                ActivityEvent.productView("p1", 900, ActivitySource.ForYou),
                ActivityEvent.search("lace top", 0, null),
                ActivityEvent.shareBrand("b1", ActivitySource.Brand),
                ActivityEvent.opinion(ActivityKind.NotForMe, "p2"),
            ),
        ).single()
        assertEquals(
            """{"events":[{"kind":"product_view","productId":"p1","seconds":600,"source":"for_you"},""" +
                """{"kind":"search","query":"lace top","results":0,"source":"search"},""" +
                """{"kind":"share","brandId":"b1","source":"brand"},""" +
                """{"kind":"not_for_me","productId":"p2","source":"product"}]}""",
            body,
        )
    }

    @Test fun anEventNeverPrintsWhatWasLookedFor() {
        val printed = ActivityEvent.search("wedding dress", 4, "dresses").toString()
        assertFalse("wedding" in printed || "dresses" in printed)
    }
}
