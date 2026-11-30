package space.yardstore.app.features.bag

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.Charges
import space.yardstore.app.core.models.ChargesConfig
import space.yardstore.app.core.models.YardJson

/**
 * Where Yard delivers (DeliveryArea.kt), mirroring the website's src/lib/delivery-area.test.ts:
 * the words, the server's list, the bag's line and the checkout's country.
 */
class DeliveryAreaTest {
    @Test fun wordsForOneCountry() {
        assertEquals("Yard delivers within Nigeria only for now.", DeliveryArea.reason(listOf("NG")))
        assertEquals("Delivers within Nigeria only for now", DeliveryArea.line(listOf("NG")))
        assertEquals("Nigeria", DeliveryArea.names(listOf("NG")))
        assertEquals("Yard delivers within the United Kingdom only for now.", DeliveryArea.reason(listOf("GB")))
    }

    @Test fun wordsForSeveralCountries() {
        assertEquals("Yard delivers to Nigeria and Ghana only for now.", DeliveryArea.reason(listOf("NG", "GH")))
        assertEquals("Yard delivers to Nigeria, Ghana and Kenya only for now.", DeliveryArea.reason(listOf("NG", "GH", "KE")))
        assertEquals("Delivers to Nigeria and Ghana only for now", DeliveryArea.line(listOf("NG", "GH")))
        assertEquals("Nigeria or Ghana", DeliveryArea.names(listOf("NG", "GH")))
    }

    @Test fun listFromTheServer() {
        assertEquals(listOf("NG"), DeliveryArea.countries(null))
        assertEquals(listOf("NG"), DeliveryArea.countries(emptyList()))
        assertEquals(listOf("NG", "GH"), DeliveryArea.countries(listOf("ng", "GH", "NG", "XX")))
        assertEquals(listOf("NG"), DeliveryArea.countries(listOf("XX")))
    }

    @Test fun optionsDecodeDeliveryCountriesWithAFallback() {
        val old = YardJson.decodeFromString(BagCheckoutOptions.serializer(), """{"mode":"live","provider":"paystack","currencies":["NGN"]}""")
        assertEquals(listOf("NG"), old.area)
        val new = YardJson.decodeFromString(BagCheckoutOptions.serializer(), """{"mode":"live","currencies":["NGN"],"deliveryCountries":["NG","GH"]}""")
        assertEquals(listOf("NG", "GH"), new.area)
    }

    @Test fun outsideLineOnlyOutsideTheArea() {
        assertEquals("Delivers within Nigeria only for now", DeliveryArea.outsideLine("US", listOf("NG")))
        assertNull(DeliveryArea.outsideLine("NG", listOf("NG")))
        assertNull(DeliveryArea.outsideLine("GH", listOf("NG", "GH")))
    }

    @Test fun checkoutCountryField() {
        assertEquals("NG", DeliveryArea.checkoutCountry("US", listOf("NG")))
        assertEquals("GH", DeliveryArea.checkoutCountry("GH", listOf("NG", "GH")))
        assertEquals(DeliveryArea.CountryField(listOf("NG"), "NG", "Yard delivers within Nigeria only for now."), DeliveryArea.countryField(listOf("NG")))
        val two = DeliveryArea.countryField(listOf("NG", "GH"))
        assertNull(two.fixed)
        assertEquals(listOf("NG", "GH"), two.options)
    }

    @Test fun brandGapInsideTheAreaKeepsDoesntShip() {
        assertEquals("Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue.", DeliveryArea.brandGapMessage("Lagos Uniform", "Nigeria", listOf("NG")))
        assertEquals("Lagos Uniform doesn't ship to Nigeria. Remove its pieces or change the delivery country.", DeliveryArea.brandGapMessage("Lagos Uniform", "Nigeria", listOf("NG", "GH")))
    }

    @Test fun bagFootnoteOutsideTheArea() {
        val b = Charges.compute(10_000, 0, "USD", "US", ChargesConfig.DEFAULTS)
        val note = bagFootnote(b, ChargesConfig.DEFAULTS, "US", atCheckout = true, outsideArea = listOf("NG"))
        assertTrue(note.contains("Shipping is priced at checkout, for a delivery address in Nigeria."))
    }

    @Test fun locationAbroadSaysWhereYardDelivers() {
        val fix = GeoFix(40.7, -74.0, GeoAddress("1 Main St", "New York", "NY", "10001", "US"))
        assertEquals(
            LocateFill.Refused("Your location is in United States, not Nigeria. Yard delivers within Nigeria only for now. Type the delivery address in Nigeria instead."),
            AddressLocate.fillCheckout(fix, BagMarkets.country("NG"), "", "", "", "", area = listOf("NG")),
        )
    }
}
