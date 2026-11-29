package space.yardstore.app.features.inbox

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.BrandSummary
import space.yardstore.app.core.models.FollowedBrand
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.around.AroundBrand
import space.yardstore.app.features.charts.ChartBrand
import space.yardstore.app.features.orders.OrderBrandRef
import space.yardstore.app.features.search.SearchBrandHit

/** Brand refs carry `logoSrc` (/api/media/<id>, or null/absent for the initials) across the API. */
class BrandLogoDecodingTest {
    @Test fun inboxBrandWithLogo() {
        val c = YardJson.decodeFromString(
            InboxConversation.serializer(),
            """{"id":"cv_1","brand":{"id":"brd_1","handle":"ascension","name":"Ascension","mark":{"text":"AS","style":"condensed"},"logoSrc":"/api/media/med_42","verified":true}}""",
        )
        assertEquals("/api/media/med_42", c.brand.logoSrc)
        assertTrue(c.brand.logoUrl!!.endsWith("/api/media/med_42"))
        assertEquals("AS", c.brand.markText)
    }

    @Test fun inboxBrandWithoutLogoKeepsTheInitials() {
        val absent = YardJson.decodeFromString(InboxConversation.serializer(), """{"id":"cv_2","brand":{"id":"brd_2","name":"Acme","mark":{"text":"AC"}}}""")
        assertNull(absent.brand.logoSrc)
        assertNull(absent.brand.logoUrl)
        val nul = YardJson.decodeFromString(InboxConversation.serializer(), """{"id":"cv_3","brand":{"id":"brd_3","name":"Acme","logoSrc":null}}""")
        assertNull(nul.brand.logoUrl)
        val blank = YardJson.decodeFromString(InboxConversation.serializer(), """{"id":"cv_4","brand":{"id":"brd_4","name":"Acme","logoSrc":""}}""")
        assertNull(blank.brand.logoUrl)
    }

    @Test fun otherBrandRefsDecodeTheLogo() {
        fun ends(url: String?, path: String) = assertTrue("$url", url!!.endsWith(path))
        ends(YardJson.decodeFromString(OrderBrandRef.serializer(), """{"id":"b","name":"A","handle":"a","logoSrc":"/api/media/m1"}""").logoUrl, "/api/media/m1")
        assertNull(YardJson.decodeFromString(OrderBrandRef.serializer(), """{"id":"b","name":"A","handle":"a"}""").logoUrl)
        ends(YardJson.decodeFromString(SearchBrandHit.serializer(), """{"brandId":"b","handle":"a","name":"A","logoSrc":"/api/media/m2"}""").logoUrl, "/api/media/m2")
        assertNull(YardJson.decodeFromString(BrandSummary.serializer(), """{"id":"b","logoSrc":null}""").logoUrl)
        ends(YardJson.decodeFromString(ChartBrand.serializer(), """{"id":"b","logoSrc":"/api/media/m3"}""").logoUrl, "/api/media/m3")
        ends(YardJson.decodeFromString(AroundBrand.serializer(), """{"id":"b","logoSrc":"/api/media/m4"}""").logoUrl, "/api/media/m4")
        ends(YardJson.decodeFromString(FollowedBrand.serializer(), """{"brandId":"b","logoSrc":"/api/media/m5"}""").logoUrl, "/api/media/m5")
    }
}
