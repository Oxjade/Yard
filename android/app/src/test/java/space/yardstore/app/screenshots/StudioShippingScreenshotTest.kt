package space.yardstore.app.screenshots

import android.app.Application
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.CourierBanner
import space.yardstore.app.features.studio.LocalStudioNav
import space.yardstore.app.features.studio.StudioCourierBannerCard
import space.yardstore.app.features.studio.StudioCourierPickupModel
import space.yardstore.app.features.studio.StudioCourierPickupScreen
import space.yardstore.app.features.studio.StudioCourierSettings
import space.yardstore.app.features.studio.StudioNav
import space.yardstore.app.features.studio.StudioShippingData
import space.yardstore.app.features.studio.StudioShippingModel
import space.yardstore.app.features.studio.StudioShippingScreen

/**
 * Studio › Shipping (tall phone, whole page): `build/outputs/roborazzi/studio-pickup-<dark|light>.png`
 * (verified, sandbox), `studio-pickup-errors-*` (city point, local field errors after Save),
 * `studio-pickup-readonly-*` (a viewer), `studio-shipping-*` (the profile editor),
 * `studio-shipping-readonly-*` and `studio-courier-banners-*` (both banner kinds).
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h2200dp-port-xhdpi")
class StudioShippingScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))

        val verified = StudioCourierSettings(
            available = true,
            provider = StudioCourierSettings.Provider("shipbubble", "Shipbubble", sandbox = true),
            currency = "NGN",
            originCountries = listOf("NG"),
            settings = StudioCourierSettings.Saved(
                contactName = "Ada Okafor", phone = "0803 123 4567", email = "", address = "12 Bode Thomas Street, Surulere",
                city = "Lagos", state = "Lagos", country = "NG", parcelWeightGrams = 750, parcelLengthCm = 30, parcelWidthCm = 25, parcelHeightCm = 10,
                verified = true, formattedAddress = "12 Bode Thomas St, Surulere, Lagos", updatedAt = "2026-12-01T10:00:00Z", source = "brand",
            ),
            readiness = "ready",
        )

        val cityPoint = StudioCourierSettings(
            available = true,
            provider = StudioCourierSettings.Provider("shipbubble", "Shipbubble"),
            currency = "NGN",
            originCountries = listOf("NG"),
            settings = StudioCourierSettings.Saved(
                contactName = "Yard Lagos", phone = "0800", address = "1 Yard Way", city = "Lagos", country = "NG", verified = true,
                updatedAt = "2026-12-01T10:00:00Z", source = "city_default", cityPoint = StudioCourierSettings.CityPoint("cp1", "Lagos", "1 Yard Way, Yaba"),
            ),
            readiness = "city_default",
        )

        val shipping: StudioShippingData = StudioShippingData.of(
            YardJson.parseToJsonElement(
                """{"brand":{"id":"b1","name":"Kachi Studio","currency":"NGN","country":"NG"},
                "profile":{"originCountry":"NG","originCity":"Lagos","timeZone":"Africa/Lagos","handlingMin":1,"handlingMax":3,"cutoffLocal":"14:00","workdays":31,"localPickup":false,"pickupLocationId":null,"providerId":"manual","currency":"NGN","updatedAt":"2026-12-01T10:00:00Z","updatedBy":"u1"},
                "zones":[
                  {"id":"z1","name":"Domestic","kind":"domestic","countries":["NG"],"enabled":true,"methods":[
                    {"id":"m1","service":"standard","label":"Standard","enabled":true,"transitMin":1,"transitMax":3,"carrierLabel":null,"rates":[{"id":"r1","minSubtotalMinor":0,"amountMinor":250000},{"id":"r2","minSubtotalMinor":5000000,"amountMinor":0}]},
                    {"id":"m2","service":"express","label":"Express","enabled":true,"transitMin":1,"transitMax":1,"carrierLabel":null,"rates":[{"id":"r3","minSubtotalMinor":0,"amountMinor":500000},{"id":"r4","minSubtotalMinor":2000000,"amountMinor":300000}]},
                    {"id":"m3","service":"pickup","label":"Pickup","enabled":false,"transitMin":0,"transitMax":0,"carrierLabel":null,"rates":[{"id":"r5","minSubtotalMinor":0,"amountMinor":0}]}]},
                  {"id":"z2","name":"Regional","kind":"regional","countries":["GH","KE","ZA"],"enabled":true,"methods":[
                    {"id":"m4","service":"standard","label":"Standard","enabled":true,"transitMin":4,"transitMax":8,"carrierLabel":null,"rates":[{"id":"r6","minSubtotalMinor":0,"amountMinor":1500000}]},
                    {"id":"m5","service":"express","label":"Express","enabled":false,"transitMin":2,"transitMax":4,"carrierLabel":null,"rates":[{"id":"r7","minSubtotalMinor":0,"amountMinor":3000000}]}]},
                  {"id":"z3","name":"International","kind":"international","countries":["*"],"enabled":false,"methods":[
                    {"id":"m6","service":"standard","label":"Standard","enabled":true,"transitMin":7,"transitMax":14,"carrierLabel":null,"rates":[{"id":"r8","minSubtotalMinor":0,"amountMinor":2000000}]}]}],
                "closures":[{"id":"c1","dateFrom":"2026-12-24","dateTo":"2026-12-26","reason":"Christmas break"}],
                "holidays":[{"date":"2026-12-25","name":"Christmas Day","country":"NG","kind":"public","estimated":false},{"date":"2026-12-26","name":"Boxing Day","country":"NG","kind":"public","estimated":false},{"date":"2027-01-01","name":"New Year's Day","country":"NG","kind":"public","estimated":false},{"date":"2027-03-20","name":"Eid al-Fitr","country":"NG","kind":"public","estimated":true}],
                "destinationHolidays":{},"pickupOptions":[],"provider":{"id":"manual","label":"Your rates","kind":"manual"},"carriers":[]}""",
            ).jsonObject,
        )
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"

    private fun shoot(name: String, content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.setContent {
            YardPreview(darkTheme = dark) {
                CompositionLocalProvider(LocalStudioNav provides StudioNav()) { content() }
            }
        }
        repeat(6) {
            compose.mainClock.advanceTimeBy(250)
            compose.waitForIdle()
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/$name-$mode.png")
    }

    @Test fun pickup() = shoot("studio-pickup") { StudioCourierPickupScreen(StudioCourierPickupModel(null, verified)) }

    @Test fun pickupErrors() {
        val model = StudioCourierPickupModel(null, cityPoint)
        model.edit { it.copy(contactName = "Kachi Studio", phone = "12", address = "12", weight = "0") }
        runBlocking { model.save() }
        shoot("studio-pickup-errors") { StudioCourierPickupScreen(model) }
    }

    @Test fun pickupReadOnly() = shoot("studio-pickup-readonly") {
        StudioCourierPickupScreen(StudioCourierPickupModel(null, verified.copy(provider = verified.provider?.copy(sandbox = false)), previewCanManage = false, previewRole = "viewer"))
    }

    @Test fun shippingProfile() = shoot("studio-shipping") { StudioShippingScreen(StudioShippingModel(null, shipping), showsBanner = false) }

    @Test fun shippingReadOnly() = shoot("studio-shipping-readonly") {
        StudioShippingScreen(StudioShippingModel(null, shipping, previewCanManage = false, previewRole = "finance"), showsBanner = false)
    }

    @Test fun banners() = shoot("studio-courier-banners") {
        Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
            StudioCourierBannerCard(CourierBanner.of(StudioCourierSettings(available = true, readiness = "no_pickup", blocker = "Add your pickup address."))!!, onOpen = {}, onDismiss = {})
            StudioCourierBannerCard(CourierBanner.of(StudioCourierSettings(available = true, readiness = "unverified", blocker = "Your pickup address isn't verified yet."))!!, onOpen = {}, onDismiss = {})
            StudioCourierBannerCard(CourierBanner.of(cityPoint)!!, onOpen = {}, onDismiss = {})
        }
    }
}
