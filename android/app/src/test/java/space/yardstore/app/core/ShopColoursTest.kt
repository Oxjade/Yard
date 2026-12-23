package space.yardstore.app.core

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.ShopColours
import space.yardstore.app.core.models.ShopHex
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.core.models.StorefrontConfig
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.designsystem.YardColors
import space.yardstore.app.designsystem.shopColor
import space.yardstore.app.designsystem.yardColors

/** A shop's own colours: reading them (never failing the shop around them) and drawing in them. */
class ShopColoursTest {
    private fun config(extra: String) = YardJson.decodeFromString(StorefrontConfig.serializer(), """{"template": "street", "accent": "acid", "intro": "Hi"$extra}""")

    // region Decoding

    @Test fun readsTheShopsColoursAndPalette() {
        val c = config(", " + ShopColoursFixtures.configJson("loud"))
        assertEquals(ShopColours("#f5ff00", "#6d19d9"), c.colours)
        val p = c.palette!!
        assertTrue(p.isLight)
        assertEquals("#f5ff00", p.page)
        assertEquals("#6d19d9", p.main)
        assertEquals("#ffffff", p.onMain)
        assertNull(p.mainEdge)
    }

    @Test fun aShopWithoutColoursHasNone() {
        for (extra in listOf("", """, "colours": null""", """, "colours": null, "palette": null""")) {
            val c = config(extra)
            assertNull(extra, c.colours)
            assertNull(extra, c.palette)
            assertEquals("acid", c.accent)
        }
    }

    @Test fun brokenColoursAreNoColoursAndNeverFailTheShop() {
        val good = """{"tone":"light","page":"#ffffff","ink":"#080808","ink2":"#5a5a5a","surface":"#fafafa","card":"#f5f5f5","elevated":"#eeeeee","line":"#dddddd","lineSoft":"#eeeeee","main":"#9452ff","onMain":"#080808","mainText":"#7a3ae0","mainEdge":null,"danger":"#b0203c"}"""
        assertNotNull(config(""", "palette": $good""").palette)
        val palettes = listOf(
            "\"violet\"", "12", "[]", "{}",
            good.replace("\"ink\":\"#080808\",", ""),
            good.replace("\"tone\":\"light\"", "\"tone\":\"medium\""),
            good.replace("\"main\":\"#9452ff\"", "\"main\":\"purple\""),
            good.replace("\"main\":\"#9452ff\"", "\"main\":{\"hex\":\"#9452ff\"}"),
            good.replace("\"mainEdge\":null", "\"mainEdge\":\"thin\""),
        )
        for (p in palettes) {
            val c = config(""", "palette": $p""")
            assertNull(p, c.palette)
            assertEquals("street", c.template)
            assertEquals("Hi", c.intro)
        }
        for (pair in listOf("\"red\"", "[]", "{}", """{"page":"#fff","main":"#000000"}""", """{"page":"#ffffff"}""", """{"page":"#ffffff","main":7}""")) {
            assertNull(pair, config(""", "colours": $pair""").colours)
        }
    }

    @Test fun hexIsReadInAnyCaseWithOrWithoutTheHash() {
        assertEquals("#f5ff00", ShopHex.normalise("#F5FF00"))
        assertEquals("#f5ff00", ShopHex.normalise(" f5ff00 "))
        for (bad in listOf(null, "", "#fff", "#f5ff0", "#f5ff000", "yellow", "#f5ff0g", "##5ff00f")) assertNull(bad, ShopHex.normalise(bad))
        assertEquals("#00000a", ShopHex.of(10))
        assertEquals(ShopColours("#ffffff", "#080808"), ShopColours("FFFFFF", "#080808").normalised)
        assertEquals(21.0, ShopHex.contrast(0xFFFFFF, 0), 0.001)
    }

    // endregion

    // region Guess (before the server answers)

    private fun apart(a: String, b: String) = ShopHex.contrast(ShopHex.rgb(a)!!, ShopHex.rgb(b)!!)

    @Test fun theGuessReadsOnEveryPair() {
        val steps = listOf(0x00, 0x33, 0x66, 0x7a, 0x99, 0xCC, 0xFF)
        val shades = steps.flatMap { r -> steps.flatMap { g -> steps.map { b -> ShopHex.of(r shl 16 or (g shl 8) or b) } } }
        for (page in shades) for (main in listOf("#f5ff00", "#6d19d9", "#080808", "#ffffff", page)) {
            val p = ShopPalette.guess(ShopColours(page, main))!!
            assertTrue("$page/$main", p.isComplete)
            for (on in listOf(p.page, p.surface, p.card, p.elevated)) assertTrue("$page text on $on", apart(p.ink, on) >= 4.5)
            assertTrue("$main button", apart(p.onMain, p.main) >= 4.5)
            assertEquals("$page/$main outline", apart(main, page) < 1.6, p.mainEdge != null)
        }
        assertNull(ShopPalette.guess(ShopColours("nope", "#ffffff")))
    }

    @Test fun theGuessAgreesWithTheServerOnWhatMatters() {
        for (look in ShopColoursFixtures.data.looks) {
            val server = look.palette!!
            val guess = ShopPalette.guess(ShopColours(server.page, server.main))!!
            assertEquals(look.name, server.tone, guess.tone)
            assertEquals(look.name, server.page, guess.page)
            assertEquals(look.name, server.main, guess.main)
            assertEquals(look.name, server.mainEdge == null, guess.mainEdge == null)
        }
    }

    // endregion

    // region Drawing

    @Test fun thePaletteBecomesTheAppsColours() {
        val c = ShopColoursFixtures.palette("loud").yardColors()
        assertEquals(Color(0xFFF5FF00), c.bg)
        assertEquals(Color(0xFF6D19D9), c.acid)
        assertEquals(Color(0xFFFFFFFF), c.onAcid)
        assertEquals(c.acid, c.violetFill)
        assertEquals(c.ink2, c.ink3)
        assertEquals(false, c.isDark)
        // White text over photos and the dim behind sheets stay Yard's.
        assertEquals(YardColors.Light.onPhoto, c.onPhoto)
        assertEquals(YardColors.Light.scrim, c.scrim)
        assertEquals(true, ShopColoursFixtures.palette("forest").yardColors().isDark)
    }

    @Test fun textReadsInEveryLook() {
        fun apart(a: Color, b: Color): Double {
            fun rgb(c: Color) = ((c.red * 255).toInt() shl 16) or ((c.green * 255).toInt() shl 8) or (c.blue * 255).toInt()
            return ShopHex.contrast(rgb(a), rgb(b))
        }
        val palettes = ShopColoursFixtures.data.looks.map { it.name to it.palette!! } +
            listOf("own" to ShopColoursFixtures.preview(ShopColoursFixtures.own), "close" to ShopColoursFixtures.preview(ShopColoursFixtures.close))
        for ((name, palette) in palettes) {
            val c = palette.yardColors()
            for (on in listOf(c.bg, c.surface, c.surface2)) {
                for ((what, text) in listOf("ink" to c.ink, "ink2" to c.ink2, "ink3" to c.ink3, "danger" to c.danger)) assertTrue("$name $what", apart(text, on) >= 4.45)
            }
            for (on in listOf(c.bg, c.surface)) assertTrue("$name violet", apart(c.violet, on) >= 4.45)
            assertTrue("$name buttons", apart(c.onAcid, c.acid) >= 4.45)
        }
        assertEquals(Color.Transparent, shopColor("nope"))
    }

    // endregion
}
