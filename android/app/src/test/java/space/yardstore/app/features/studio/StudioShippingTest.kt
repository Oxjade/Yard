package space.yardstore.app.features.studio

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.bag.GeoAddress
import space.yardstore.app.features.bag.GeoFix
import space.yardstore.app.features.bag.LocateFill

/** Studio › Shipping: the pickup form's rules and the shipping profile's round trip (StudioShippingModels.kt). */
class StudioShippingTest {

    // region Courier pickup

    @Test fun contactNameIsOptionalFreeText() {
        // The server cleans the name for the courier and fills an empty one from the owner / brand.
        for (name in listOf("Ada Okafor", "Ada", "", "   ", "Kachi Studio 2", "Ada & Co", "Ada Okafor!", "'Ada", "李 小龙"))
            assertNull(name, CourierPickupRules.validate(good.copy(contactName = name))["contactName"])
    }

    @Test fun kgAndGrams() {
        assertEquals("0.5", CourierPickupRules.kgText(500))
        assertEquals("2", CourierPickupRules.kgText(2000))
        assertEquals("1.25", CourierPickupRules.kgText(1250))
        assertEquals("0.01", CourierPickupRules.kgText(10))
        assertEquals(500, CourierPickupRules.grams("0.5"))
        assertEquals(500, CourierPickupRules.grams("0,5"))
        assertEquals(1235, CourierPickupRules.grams("1.2345")) // Math.round(1.2345 * 1000), as the website
        assertEquals(70000, CourierPickupRules.grams("70"))
        assertNull(CourierPickupRules.grams("abc"))
        assertEquals("1.5", CourierPickupRules.weightInput("1.5kg!"))
        assertEquals("123", CourierPickupRules.dimInput("12a34"))
        for (g in listOf(10, 250, 500, 1999, 70000)) assertEquals(g, CourierPickupRules.grams(CourierPickupRules.kgText(g)))
    }

    private val good = CourierDraft(contactName = "Ada Okafor", phone = "0803 123 4567", address = "12 Bode Thomas Street", city = "Lagos", country = "NG")

    @Test fun validateMirrorsTheWebsite() {
        assertTrue(CourierPickupRules.validate(good).isEmpty())
        val e = CourierPickupRules.validate(CourierDraft(contactName = "Kachi", phone = "12", email = "nope", address = "12", city = " ", weight = "0", length = "0", width = "25", height = "301"))
        assertNull(e["contactName"])
        assertEquals("Enter a phone number the courier can call.", e["phone"])
        assertEquals("Enter an email address.", e["email"])
        assertEquals("Add the street address.", e["address"])
        assertEquals("Add the city.", e["city"])
        assertEquals("Use a weight from 0.01 to 70 kg.", e["parcelWeightGrams"])
        assertEquals("Use whole centimetres from 1 to 300.", e["dims"])
        assertEquals("Use a weight from 0.01 to 70 kg.", CourierPickupRules.validate(good.copy(weight = "70.5"))["parcelWeightGrams"])
    }

    @Test fun bodyIsStrictAndOptionalFieldsAreRight() {
        val b = CourierPickupRules.body(good.copy(contactName = " Ada Okafor ", weight = "1,25", email = ""))!!
        assertEquals(setOf("contactName", "phone", "email", "address", "city", "country", "parcelWeightGrams", "parcelLengthCm", "parcelWidthCm", "parcelHeightCm"), b.keys)
        assertEquals("Ada Okafor", b["contactName"]!!.jsonPrimitive.content)
        assertEquals("", b["email"]!!.jsonPrimitive.content)
        assertEquals(1250L, b["parcelWeightGrams"]!!.jsonPrimitive.long)
        // State only when typed; lat/lng both or neither.
        val withState = CourierPickupRules.body(good.copy(state = "Lagos", lat = 6.5, lng = 3.36, geoCity = "Lagos"))!!
        assertEquals("Lagos", withState["state"]!!.jsonPrimitive.content)
        assertTrue("lat" in withState && "lng" in withState)
        assertFalse("lat" in CourierPickupRules.body(good.copy(lat = 6.5))!!)
        // Any name, or none: sent as typed (trimmed), "" when empty.
        assertEquals("Kachi Studio 1", CourierPickupRules.body(good.copy(contactName = "Kachi Studio 1"))!!["contactName"]!!.jsonPrimitive.content)
        assertEquals("", CourierPickupRules.body(good.copy(contactName = "  "))!!["contactName"]!!.jsonPrimitive.content)
    }

    @Test fun serverFieldErrorsLandOnTheirFields() {
        val f = CourierPickupRules.fieldErrors(mapOf("contactName" to "Name!", "address" to "The courier couldn't find it.", "parcelHeightCm" to "Too tall", "parcelWidthCm" to "Too wide", "lat" to "Send lat and lng together.", "email" to "Bad"))
        assertEquals("Name!", f["contactName"])
        assertEquals("The courier couldn't find it.", f["address"]) // address wins over lat (first in)
        assertEquals("Too tall", f["dims"])
        assertEquals("Bad", f["email"])
        assertEquals("dims", CourierPickupRules.fieldFor("parcelLengthCm"))
    }

    @Test fun cityDefaultStartsEmptyAndKeepsTheParcel() {
        val dto = StudioCourierSettings(
            available = true, originCountries = listOf("NG"),
            settings = StudioCourierSettings.Saved(contactName = "Yard Lagos", phone = "0800", address = "Yard office", city = "Lagos", country = "NG", parcelWeightGrams = 1200, parcelLengthCm = 40, source = "city_default", cityPoint = StudioCourierSettings.CityPoint("cp1", "Lagos", "1 Yard Way"), lat = 6.0, lng = 3.0),
            readiness = "city_default",
        )
        val d = CourierPickupRules.toDraft(dto)
        assertEquals("", d.contactName)
        assertEquals("", d.address)
        assertEquals("1.2", d.weight)
        assertEquals("40", d.length)
        assertNull(d.lat)
        assertEquals("Yard's Lagos point", CourierPickupRules.statusLabel(dto))
        assertEquals(CourierBanner.CityPoint("Lagos", "1 Yard Way"), CourierBanner.of(dto))
    }

    @Test fun savedCoordsSurviveOnlyWhileTheAddressIsTheirs() {
        val dto = StudioCourierSettings(settings = StudioCourierSettings.Saved(contactName = "Ada Okafor", address = "12 Bode Thomas", city = "Lagos", country = "NG", lat = 6.5, lng = 3.3, source = "brand"))
        val d = CourierPickupRules.toDraft(dto)
        assertEquals(6.5, d.lat!!, 0.0)
        assertEquals(6.5, CourierPickupRules.keepCoords(d.copy(state = "Lagos")).lat!!, 0.0)
        assertNull(CourierPickupRules.keepCoords(d.copy(city = "Abuja")).lat)
        assertNull(CourierPickupRules.keepCoords(d.copy(address = " ")).lng)
    }

    @Test fun locationFillsEmptyFieldsAndRefusesAnotherCountry() {
        val fix = GeoFix(6.5, 3.36, GeoAddress(line1 = "12 Bode Thomas Street, Surulere", city = "Lagos", region = "Lagos", country = "NG"))
        val (filled, r) = CourierPickupRules.fill(fix, CourierDraft(country = "NG"))
        assertEquals("12 Bode Thomas Street, Surulere", filled.address)
        assertEquals("Lagos", filled.state)
        assertEquals(6.5, filled.lat!!, 0.0)
        assertEquals("Filled from your location — check it.", (r as LocateFill.Filled).message)

        val (kept, r2) = CourierPickupRules.fill(fix, CourierDraft(country = "NG", city = "Ikeja"))
        assertEquals("Ikeja", kept.city)
        assertNull(kept.lat)
        assertTrue((r2 as LocateFill.Filled).message.endsWith("Your location is in another city, so it isn't sent with this address."))

        val (same, r3) = CourierPickupRules.fill(fix.copy(address = fix.address.copy(country = "GH")), CourierDraft(country = "NG"))
        assertEquals("", same.address)
        assertEquals("Your location is outside Nigeria, where couriers collect. Type the pickup address instead.", (r3 as LocateFill.Refused).message)
    }

    @Test fun bannerOnlyForStatesAnAddressFixes() {
        fun dto(readiness: String, blocker: String? = "Add your pickup address.", available: Boolean = true) =
            StudioCourierSettings(available = available, readiness = readiness, blocker = blocker)
        assertEquals("Until then, checkout shows your own delivery prices.", (CourierBanner.of(dto("no_pickup")) as CourierBanner.NeedsPickup).detail)
        assertEquals("Not verified. Until then, checkout shows your own delivery prices.", (CourierBanner.of(dto("unverified", "Not verified.")) as CourierBanner.NeedsPickup).detail)
        assertNotNull(CourierBanner.of(dto("no_profile")))
        for (r in listOf("ready", "outside_area", "couriers_off")) assertNull(r, CourierBanner.of(dto(r)))
        assertNull(CourierBanner.of(dto("no_pickup", available = false)))
        assertNull(CourierBanner.of(dto("no_pickup", blocker = null)))
        assertNull(CourierBanner.of(dto("city_default"))) // city_default without a point: nothing to say
    }

    @Test fun courierDtoDecodes() {
        val json = """{"available":true,"provider":{"id":"shipbubble","label":"Shipbubble","sandbox":true},"currency":"NGN","originCountries":["NG"],
            "settings":{"contactName":"Ada Okafor","phone":"0803","email":"","address":"12 Bode","city":"Lagos","state":"","country":"NG","parcelWeightGrams":500,"parcelLengthCm":30,"parcelWidthCm":25,"parcelHeightCm":10,"lat":null,"lng":null,"verified":true,"formattedAddress":"12 Bode Thomas St, Lagos","verifiedAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:00:00Z","source":"brand","cityPoint":null},
            "blocker":null,"readiness":"ready","notice":null}"""
        val d = YardJson.decodeFromString(StudioCourierSettings.serializer(), json)
        assertEquals(CourierPickupStatus.Verified, CourierPickupRules.status(d))
        assertEquals("Couriers collect from 12 Bode Thomas St, Lagos." to true, CourierPickupRules.statusLine(d))
        assertEquals("Save and verify pickup address", CourierPickupRules.saveTitle(d))
        assertEquals("Pickup address verified with Shipbubble" to CourierPickupRules.SaveTone.Success, CourierPickupRules.savedMessage(d))
        // A refused address is saved with a notice: not an error.
        assertEquals("Pickup address saved, not verified yet" to CourierPickupRules.SaveTone.Notice, CourierPickupRules.savedMessage(d.copy(notice = "Saved. Shipbubble couldn't confirm this address yet.")))
    }

    // endregion

    // region Shipping profile

    /** A GET answer with fields the app doesn't model (`future`, `note`, `tag`) at every level. */
    private val raw: JsonObject = YardJson.parseToJsonElement(
        """{"brand":{"id":"b1","name":"Kachi","currency":"NGN","country":"NG"},
        "profile":{"originCountry":"NG","originCity":"Lagos","timeZone":"Africa/Lagos","handlingMin":1,"handlingMax":3,"cutoffLocal":"14:00","workdays":31,"localPickup":false,"pickupLocationId":null,"providerId":"manual","currency":"NGN","updatedAt":"2026-12-01T10:00:00Z","updatedBy":null,"future":"keep me"},
        "zones":[
          {"id":"z1","name":"Domestic","kind":"domestic","countries":["NG"],"enabled":true,"note":"zone extra","methods":[
            {"id":"m1","service":"standard","label":"Standard","enabled":true,"transitMin":1,"transitMax":3,"carrierLabel":null,"tag":"m extra","rates":[
              {"id":"r1","minSubtotalMinor":0,"amountMinor":250000},{"id":"r2","minSubtotalMinor":5000000,"amountMinor":0},{"id":"r3","minSubtotalMinor":2000000,"amountMinor":100000}]},
            {"id":"m2","service":"express","label":"Express","enabled":true,"transitMin":1,"transitMax":1,"carrierLabel":"GIG","rates":[{"id":"r4","minSubtotalMinor":0,"amountMinor":500000}]},
            {"id":"m3","service":"pickup","label":"Pickup","enabled":false,"transitMin":0,"transitMax":0,"carrierLabel":null,"rates":[{"id":"r5","minSubtotalMinor":0,"amountMinor":0}]}]},
          {"id":"z2","name":"International","kind":"international","countries":["*"],"enabled":false,"methods":[
            {"id":"m4","service":"standard","label":"Standard","enabled":true,"transitMin":7,"transitMax":14,"carrierLabel":null,"rates":[{"id":"r6","minSubtotalMinor":0,"amountMinor":2000000}]}]}],
        "closures":[{"id":"c1","dateFrom":"2026-12-24","dateTo":"2026-12-26","reason":"Christmas"}],
        "holidays":[{"date":"2026-12-25","name":"Christmas Day","country":"NG","kind":"public","estimated":false}],
        "destinationHolidays":{"NG":[]},"pickupOptions":[],"provider":{"id":"manual","label":"Your rates","kind":"manual"},"carriers":[]}""",
    ).jsonObject

    private val data = StudioShippingData.of(raw)

    @Test fun formReadsBasePriceFreeOverAndExtraTiers() {
        val f = StudioShippingRules.fromDto(data.dto)
        val std = f.zones[0].methods[0]
        assertEquals("2500", std.price)
        assertEquals("50000", std.freeOver)
        assertEquals(1, std.extraTiers)
        assertEquals("", f.zones[0].methods[1].freeOver)
        assertFalse(f.zones[1].enabled)
    }

    @Test fun unchangedSaveSendsBackEverythingButReadOnlyProfileFields() {
        val f = StudioShippingRules.fromDto(data.dto)
        val body = StudioShippingRules.body(data, f, f)!!
        val profile = raw["profile"]!!.jsonObject
        assertEquals("keep me", body["future"]!!.jsonPrimitive.content)
        for (k in StudioShippingRules.PROFILE_READ_ONLY) assertFalse(k, k in body)
        for (k in profile.keys - StudioShippingRules.PROFILE_READ_ONLY) assertEquals(k, profile[k], body[k])
        assertEquals(raw["zones"], body["zones"])
        assertEquals(raw["closures"], body["closures"])
        assertFalse("brand" in body || "holidays" in body || "provider" in body)
    }

    @Test fun editedSaveChangesOnlyWhatWasEdited() {
        val f = StudioShippingRules.fromDto(data.dto)
        val edited = f.copy(
            originCity = " Ikeja ",
            handlingMax = "4",
            workdays = 63,
            zones = f.zones.mapIndexed { i, z ->
                if (i != 0) z else z.copy(methods = z.methods.mapIndexed { k, m -> if (k == 0) m.copy(price = "3,000.50", freeOver = "60000", label = " Standard delivery ") else m })
            },
        )
        val body = StudioShippingRules.body(data, f, edited)!!
        assertEquals("Ikeja", body["originCity"]!!.jsonPrimitive.content)
        assertEquals(4L, body["handlingMax"]!!.jsonPrimitive.long)
        assertEquals(63L, body["workdays"]!!.jsonPrimitive.long)
        assertEquals("keep me", body["future"]!!.jsonPrimitive.content)
        val zones = body["zones"]!!.jsonArray
        val z0 = zones[0].jsonObject
        assertEquals("zone extra", z0["note"]!!.jsonPrimitive.content)
        val m0 = z0["methods"]!!.jsonArray[0].jsonObject
        assertEquals("m extra", m0["tag"]!!.jsonPrimitive.content)
        assertEquals("Standard delivery", m0["label"]!!.jsonPrimitive.content)
        val rates = m0["rates"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("r1" to (0L to 300050L), "r2" to (6000000L to 0L), "r3" to (2000000L to 100000L)), rates.map { it["id"]!!.jsonPrimitive.content to (it["minSubtotalMinor"]!!.jsonPrimitive.long to it["amountMinor"]!!.jsonPrimitive.long) })
        // Untouched methods and zones go back byte for byte.
        assertEquals(raw["zones"]!!.jsonArray[0].jsonObject["methods"]!!.jsonArray[1], z0["methods"]!!.jsonArray[1])
        assertEquals(raw["zones"]!!.jsonArray[0].jsonObject["methods"]!!.jsonArray[2], z0["methods"]!!.jsonArray[2])
        assertEquals(raw["zones"]!!.jsonArray[1], zones[1])
        assertEquals(raw["closures"], body["closures"])
    }

    @Test fun clearingFreeOverDropsTheFreeTierAndAddingOneCreatesIt() {
        val f = StudioShippingRules.fromDto(data.dto)
        fun ratesAfter(change: (ShippingMethodForm) -> ShippingMethodForm, zone: Int = 0): JsonArray {
            val edited = f.copy(zones = f.zones.mapIndexed { i, z -> if (i != zone) z else z.copy(enabled = true, methods = z.methods.mapIndexed { k, m -> if (k == 0) change(m) else m }) })
            return StudioShippingRules.body(data, f, edited)!!["zones"]!!.jsonArray[zone].jsonObject["methods"]!!.jsonArray[0].jsonObject["rates"]!!.jsonArray
        }
        val cleared = ratesAfter({ it.copy(freeOver = "") })
        assertEquals(listOf(0L, 2000000L), cleared.map { it.jsonObject["minSubtotalMinor"]!!.jsonPrimitive.long })
        val added = ratesAfter({ it.copy(freeOver = "100000") }, zone = 1)
        assertEquals(listOf(0L to 2000000L, 10000000L to 0L), added.map { it.jsonObject["minSubtotalMinor"]!!.jsonPrimitive.long to it.jsonObject["amountMinor"]!!.jsonPrimitive.long })
        assertEquals("r6", added[0].jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test fun validationMatchesTheWebsite() {
        val f = StudioShippingRules.fromDto(data.dto)
        assertTrue(StudioShippingRules.validate(f, "NGN").isEmpty())
        val bad = f.copy(
            originCity = "", handlingMin = "5", handlingMax = "2", cutoffLocal = "25:00", workdays = 0,
            zones = f.zones.mapIndexed { i, z ->
                if (i != 0) z else z.copy(methods = z.methods.mapIndexed { k, m -> if (k == 0) m.copy(label = "", transitMin = "x", price = "1.234", freeOver = "0") else m })
            },
        )
        val e = StudioShippingRules.validate(bad, "NGN")
        assertEquals("Enter the city you ship from.", e["originCity"])
        assertEquals("The longest time can't be shorter than the shortest.", e["handlingMax"])
        assertEquals("Use a time like 14:00.", e["cutoffLocal"])
        assertEquals("Choose at least one day.", e["workdays"])
        assertEquals("Give it a name.", e["zones.0.methods.0.label"])
        assertEquals("Use 0 to 60 days.", e["zones.0.methods.0.transitMin"])
        assertEquals("Enter a price in NGN, or 0 for free.", e["zones.0.methods.0.price"])
        assertEquals("Enter an order amount in NGN, or leave it empty.", e["zones.0.methods.0.freeOver"])
        assertNull(StudioShippingRules.body(data, f, bad))

        val allOff = f.copy(zones = f.zones.map { it.copy(enabled = false) })
        assertEquals("Turn on at least one zone, or shoppers can't check out.", StudioShippingRules.validate(allOff, "NGN")["zones"])
        val noMethods = f.copy(zones = f.zones.mapIndexed { i, z -> if (i == 0) z.copy(methods = z.methods.map { it.copy(enabled = false) }) else z })
        assertEquals("Turn on Standard or Express, or turn the zone off.", StudioShippingRules.validate(noMethods, "NGN")["zones.0.methods"])
    }

    @Test fun amountsRoundTripPerCurrency() {
        assertEquals("2500", StudioShippingRules.toInput(250000, "NGN"))
        assertEquals("12.50", StudioShippingRules.toInput(1250, "GBP"))
        assertEquals("640", StudioShippingRules.toInput(640, "JPY"))
        assertEquals(912050L, StudioShippingRules.parseAmount("9,120.50", "NGN"))
        assertEquals(640L, StudioShippingRules.parseAmount("640", "JPY"))
        assertNull(StudioShippingRules.parseAmount("6.4", "JPY"))
        assertNull(StudioShippingRules.parseAmount("-1", "NGN"))
        assertNull(StudioShippingRules.parseAmount("", "NGN"))
    }

    @Test fun serverErrorsWinAndLocalOnesWaitForSave() {
        val local = mapOf("originCity" to "local")
        assertTrue(StudioShippingRules.mergedErrors(local, submitted = false, server = emptyMap()).isEmpty())
        assertEquals("server", StudioShippingRules.mergedErrors(local, true, mapOf("originCity" to "server"))["originCity"])
        assertEquals("One field needs attention.", StudioShippingRules.attentionLine(1))
        assertEquals("Your role (Viewer) can't change shipping settings. Ask an owner or admin.", StudioShippingRules.roleCantSentence("viewer"))
    }

    @Test fun labelsAndLinks() {
        assertEquals("Everywhere no other zone covers", StudioShippingRules.countriesLabel(listOf("*")))
        assertEquals("Nigeria, Ghana, Kenya and 1 more", StudioShippingRules.countriesLabel(listOf("NG", "GH", "KE", "ZA")))
        assertEquals(StudioLink.Shipping(pickup = true), StudioLink.parse("https://yardstore.space/studio/shipping#courier-pickup"))
        assertEquals(StudioLink.Shipping(pickup = false), StudioLink.parse("/studio/shipping"))
        assertEquals(StudioLink.Shipping(pickup = true), StudioLink.parse("yard://studio/shipping/courier"))
        val nav = StudioNav()
        nav.show(StudioLink.Shipping(pickup = true))
        assertEquals(StudioTab.Me, nav.tab)
        assertEquals(listOf(StudioRoute.Shipping, StudioRoute.CourierPickup), nav.stack(StudioTab.Me).toList())
    }

    // endregion
}
