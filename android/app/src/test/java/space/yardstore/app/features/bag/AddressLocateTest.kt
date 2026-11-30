package space.yardstore.app.features.bag

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Use my current location": geocoder result → form fields, fill-empty, coordinate dropping. */
class AddressLocateTest {
    private val ng = BagMarkets.country("NG")
    private val gb = BagMarkets.country("GB")

    @Test fun placemarkToAddressLikeTheServer() {
        assertEquals(
            GeoAddress("12 Bode Thomas Street, Surulere", "Lagos", "Lagos", "101283", "NG", approximate = false),
            AddressLocate.fromPlacemark(GeoPlacemark("12", "Bode Thomas Street", "Surulere", "Lagos", "Surulere", "Lagos State", "101283", "ng")),
        )
        // Abuja: the state is checkout's "Federal Capital Territory".
        assertEquals(
            GeoAddress("Aminu Kano Crescent, Wuse II", "Abuja", "Federal Capital Territory", "904101", "NG", approximate = false),
            AddressLocate.fromPlacemark(GeoPlacemark(null, "Aminu Kano Crescent", "Wuse II", "Abuja", null, "Federal Capital Territory", "904101", "NG")),
        )
        // No town (Lagos is often mapped by LGA): the LGA is the area and the state's city is the city.
        assertEquals(
            GeoAddress("Admiralty Way, Eti-Osa", "Lagos", "Lagos", null, "NG", approximate = false),
            AddressLocate.fromPlacemark(GeoPlacemark(null, "Admiralty Way", null, null, "Eti-Osa", "Lagos", null, "NG")),
        )
        // No road: the area alone, approximate; FCT alias.
        assertEquals(
            GeoAddress("Garki", "Abuja", "Federal Capital Territory", null, "NG", approximate = true),
            AddressLocate.fromPlacemark(GeoPlacemark(subLocality = "Garki", locality = "Abuja", adminArea = "FCT", countryCode = "NG")),
        )
        // An area equal to the city isn't repeated; a number already in the street isn't doubled.
        assertEquals(GeoAddress(null, "Ibadan", "Oyo", null, "NG", approximate = true), AddressLocate.fromPlacemark(GeoPlacemark(subLocality = "Ibadan", locality = "Ibadan", adminArea = "Oyo State", countryCode = "NG")))
        assertEquals("12 Allen Avenue", AddressLocate.fromPlacemark(GeoPlacemark("12", "12 Allen Avenue", locality = "Ikeja", countryCode = "NG"))?.line1)
        assertNull(AddressLocate.fromPlacemark(GeoPlacemark()))
        assertNull(AddressLocate.fromPlacemark(GeoPlacemark(countryCode = "NGA"))) // not alpha-2 → nothing at all
    }

    @Test fun regionNames() {
        assertEquals("Lagos", AddressLocate.normaliseRegion("Lagos State", "NG"))
        assertEquals("Federal Capital Territory", AddressLocate.normaliseRegion("FCT", "NG"))
        assertEquals("Federal Capital Territory", AddressLocate.normaliseRegion("Federal Capital Territory", "NG"))
        assertEquals("Akwa Ibom", AddressLocate.normaliseRegion("Akwa Ibom State", "NG"))
        assertEquals("Greater Accra", AddressLocate.normaliseRegion("Greater Accra Region", "GH"))
        assertEquals("Western Cape", AddressLocate.normaliseRegion("Western Cape", "ZA"))
        assertNull(AddressLocate.normaliseRegion(null, "NG"))
    }

    @Test fun fillsOnlyEmptyFields() {
        val (values, message) = AddressLocate.fillEmpty(
            listOf(
                "line1" to AddressLocate.Field("Street address", "", "12 Bode Thomas Street"),
                "city" to AddressLocate.Field("City", "Ikeja", "Lagos"),
                "region" to AddressLocate.Field("State", "lagos", "Lagos"),
            ),
            approximate = false,
        )
        assertEquals(mapOf("line1" to "12 Bode Thomas Street"), values)
        assertEquals("Filled from your location — check it. Kept the city you typed.", message)
        assertEquals(
            "Filled from your location — add your street and number, and check it.",
            AddressLocate.fillEmpty(listOf("city" to AddressLocate.Field("City", "", "Lagos")), approximate = true).second,
        )
        assertEquals(
            "Your address fields are already filled, so nothing was changed.",
            AddressLocate.fillEmpty(listOf("city" to AddressLocate.Field("City", "Lagos", "Lagos")), approximate = false).second,
        )
    }

    @Test fun checkoutFillMapsToTheFormsLists() {
        val fix = GeoFix(9.07, 7.49, GeoAddress("Aminu Kano Crescent, Wuse II", "Abuja", "Federal Capital Territory", "9041", "NG"))
        val r = AddressLocate.fillCheckout(fix, ng, line1 = "", city = "", region = "", postcode = "") as LocateFill.Filled
        // The state is the form's list name; a postcode the form wouldn't accept is left out.
        assertEquals(mapOf("line1" to "Aminu Kano Crescent, Wuse II", "city" to "Abuja", "region" to "Federal Capital Territory"), r.values)
        assertTrue(r.keepsCoords)
        assertEquals("Abuja", r.geoCity)
        // A region the list doesn't have isn't filled.
        val odd = AddressLocate.fillCheckout(fix.copy(address = fix.address.copy(region = "Somewhere")), ng, "", "", "", "") as LocateFill.Filled
        assertFalse("region" in odd.values)
    }

    @Test fun anotherCityTypedKeepsTheFieldAndDropsTheCoordinates() {
        val fix = GeoFix(6.4969, 3.3537, GeoAddress("12 Bode Thomas Street, Surulere", "Lagos", "Lagos", null, "NG"))
        val r = AddressLocate.fillCheckout(fix, ng, line1 = "", city = "Ibadan", region = "", postcode = "") as LocateFill.Filled
        assertFalse(r.keepsCoords)
        assertEquals(
            "Filled from your location — check it. Kept the city you typed. Your location is in another city, so it isn't sent with this address.",
            r.message,
        )
    }

    @Test fun countryMismatchFillsNothing() {
        val fix = GeoFix(6.5, 3.35, GeoAddress("12 Bode Thomas Street", "Lagos", "Lagos", null, "NG"))
        assertEquals(
            LocateFill.Refused("Your location is in Nigeria, not United Kingdom. Change the country above if you're sending it there, or type your address."),
            AddressLocate.fillCheckout(fix, gb, "", "", "", ""),
        )
        assertEquals(
            LocateFill.Refused("Your location is outside United Kingdom. Change the country above if you're sending it there, or type your address."),
            AddressLocate.fillCheckout(fix.copy(address = fix.address.copy(country = "BR")), gb, "", "", "", ""),
        )
    }

    @Test fun coordinatesStayOnlyWithTheirPlace() {
        assertTrue(AddressLocate.keepsCoords("Lagos", "Lagos", "14 Bode Thomas St"))
        assertTrue(AddressLocate.keepsCoords("Lagos", "lagos ", "12 Bode Thomas St"))
        assertFalse(AddressLocate.keepsCoords("Lagos", "Ibadan", "12 Bode Thomas St"))
        assertFalse(AddressLocate.keepsCoords("Lagos", "Lagos", "  "))
        assertFalse(AddressLocate.keepsCoords(null, "Lagos", "12 Bode Thomas St"))
    }
}
