package space.yardstore.app.core.quality

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What goes to the server, field by field. */
class QualityReportsTest {
    private fun list(body: String, name: String) = Json.parseToJsonElement(body).jsonObject.getValue(name).jsonArray

    @Test fun theBodyIsTheContracts() {
        val bodies = QualityBatches.bodies(
            "1.4.0 (12)",
            listOf(
                QualityVisit("/products/boxy-tee", 1_830, 24, listOf(QualityKind.Failed)),
                QualityProblem(QualityKind.Failed, "/products/boxy-tee", "http_500", "GET /api/cart"),
                QualityVisit("/", null, 3),
            ),
        )
        assertEquals(
            listOf(
                """{"app":"1.4.0 (12)","visits":[{"path":"/products/boxy-tee","ms":1830,"seconds":24,"bad":["failed"]},{"path":"/","ms":null,"seconds":3,"bad":[]}],""" +
                    """"problems":[{"kind":"failed","path":"/products/boxy-tee","code":"http_500","api":"GET /api/cart","message":null,"where":null,"killed":false}]}""",
            ),
            bodies,
        )
    }

    @Test fun atMostTwentyOfEachAndEightKilobytes() {
        val visits = List(45) { QualityVisit("/products/$it", 1, 1) }
        assertEquals(listOf(20, 20, 5), QualityBatches.bodies("1 (1)", visits).map { list(it, "visits").size })

        val long = List(30) { QualityProblem(QualityKind.Crash, "/drops/$it", "x".repeat(40), message = "…".repeat(200), where = "w".repeat(200)) }
        val bodies = QualityBatches.bodies("1 (1)", long)
        assertTrue(bodies.all { it.toByteArray().size <= 8 * 1024 })
        assertEquals(long.map { it.path }, bodies.flatMap { list(it, "problems") }.map { it.jsonObject.getValue("path").jsonPrimitive.content })
        assertTrue(QualityBatches.bodies("1 (1)", emptyList()).isEmpty())
    }
}
