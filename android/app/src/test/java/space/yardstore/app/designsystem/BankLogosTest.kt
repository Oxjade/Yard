package space.yardstore.app.designsystem

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.designsystem.components.BankLogos

class BankLogosTest {
    private fun slug(code: String?, name: String?) = BankLogos.match(code, name)?.slug

    @Test fun codeWinsOverName() {
        assertEquals("guaranty-trust-bank", slug("058", "GTBank"))
        assertEquals("zenith-bank", slug("057", "Something else entirely"))
        assertEquals("paycom", slug("999992", "OPay"))
        assertEquals("kuda-bank", slug(" 50211 ", null))
    }

    @Test fun sharedCodePrefersTheNamedBank() {
        // 100025 is both Kolomoni and KongaPay; 50572 is "BANKIT MFB" and "BANKIT MICROFINANCE BANK LTD".
        assertEquals("kongapay-kongapay-technologies-limited-formerly-zinternet", slug("100025", "KongaPay (Kongapay Technologies Limited)(formerly Zinternet)"))
        assertEquals("kolomoni-microfinance-bank", slug("100025", "Kolomoni MFB"))
        assertEquals("kolomoni-microfinance-bank", slug("100025", null))
        assertEquals("bankit-microfinance-bank-ltd", slug("50572", "BANKIT MICROFINANCE BANK LTD"))
        for (group in BankLogos.entries.groupBy { it.code }.values.filter { it.size > 1 }) {
            for (e in group) assertEquals(e.slug, slug(e.code, e.name))
        }
    }

    @Test fun unknownCodeFallsBackToTheName() {
        assertEquals("access-bank", slug("000014", "Access Bank Plc"))
        assertEquals("first-bank-of-nigeria", slug("", "First Bank"))
        assertEquals("first-bank-of-nigeria", slug(null, "FirstBank Nigeria Limited"))
        assertEquals("ecobank-nigeria", slug(null, "Ecobank"))
        assertEquals("moniepoint-mfb-ng", slug(null, "Moniepoint Microfinance Bank"))
        assertEquals("united-bank-for-africa", slug(null, "United Bank for Africa Plc."))
    }

    @Test fun everydayShortNames() {
        assertEquals("guaranty-trust-bank", slug(null, "GTBank"))
        assertEquals("guaranty-trust-bank", slug(null, "GTCO"))
        assertEquals("guaranty-trust-bank", slug(null, "Guaranty Trust Bank PLC"))
        assertEquals("united-bank-for-africa", slug(null, "UBA"))
        assertEquals("first-city-monument-bank", slug(null, "FCMB"))
        assertEquals("fcmb-mfb", slug(null, "FCMB MFB"))
        assertEquals("paycom", slug(null, "OPay"))
        assertEquals("stanbic-ibtc-bank", slug(null, "Stanbic"))
    }

    @Test fun noMatchMeansTheGenericTile() {
        assertNull(slug(null, null))
        assertNull(slug("", "   "))
        assertNull(slug("not-a-code", "Bank of Nowhere"))
        assertNull(slug(null, "Bank"))
        assertNull(slug(null, "Limited"))
    }

    @Test fun normalize() {
        assertEquals("guarantytrust", BankLogos.normalize("Guaranty Trust Bank Plc"))
        assertEquals("gt", BankLogos.normalize("GTBank"))
        assertEquals("first", BankLogos.normalize("First Bank of Nigeria"))
        assertEquals("eco", BankLogos.normalize("Ecobank Nigeria"))
        assertEquals("kolomoni", BankLogos.normalize("Kolomoni Microfinance Bank Ltd."))
        assertEquals("", BankLogos.normalize("Bank PLC"))
    }

    @Test fun everyEntryHasItsAssetAndMatchesItself() {
        val dir = listOf(File("src/main/assets/banks"), File("app/src/main/assets/banks")).first { it.isDirectory }
        assertTrue(BankLogos.entries.size > 250)
        for (e in BankLogos.entries) {
            assertTrue("missing ${e.slug}.png", File(dir, "${e.slug}.png").isFile)
            val hit = BankLogos.match(null, e.name)
            assertTrue("${e.name} → ${hit?.slug}", hit != null && BankLogos.normalize(hit.name) == BankLogos.normalize(e.name))
        }
    }
}
