package space.yardstore.app.screenshots

import android.app.Application
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import space.yardstore.app.core.models.BrandCard
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.BankLogo
import space.yardstore.app.designsystem.components.BrandLogo
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.bag.BagPaymentMethod
import space.yardstore.app.features.bag.CheckoutOptionRow
import space.yardstore.app.designsystem.components.BankLogoStack
import space.yardstore.app.designsystem.components.NigeriaEverydayBankCodes
import space.yardstore.app.features.brands.BrandDirectoryCard
import space.yardstore.app.features.search.SearchBrandHit
import space.yardstore.app.features.search.SearchBrandRow
import space.yardstore.app.features.studio.PayoutAccountStep
import space.yardstore.app.features.studio.StudioGroup
import space.yardstore.app.features.studio.StudioPayoutAccount
import space.yardstore.app.features.studio.StudioPayoutAccountGroup
import space.yardstore.app.features.studio.StudioPayoutAccountModel
import space.yardstore.app.features.studio.StudioPayoutAccountPreviewData
import space.yardstore.app.features.studio.StudioPayoutAccountScreen
import space.yardstore.app.features.studio.StudioPayouts
import space.yardstore.app.features.studio.StudioBrandMark

/**
 * Bank and brand logos: `build/outputs/roborazzi/logos-payout-banks-<dark|light>.png` (Studio's
 * bank picker), `logos-payout-confirmed-*` (the bank's name for the account),
 * `logos-payout-card-*` (Studio › Me's payout account, a matched and an unknown bank, checkout's
 * bank transfer) and `logos-brands-*` (brand rows and cards with and without a logo).
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = "w412dp-h915dp-port-xhdpi")
class LogosScreenshotTest(private val dark: Boolean) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun params(): List<Array<Any>> = listOf(arrayOf<Any>(true), arrayOf<Any>(false))
    }

    @get:Rule val compose = createComposeRule()
    private val mode get() = if (dark) "dark" else "light"

    private fun settle() = repeat(6) {
        compose.mainClock.advanceTimeBy(250)
        compose.waitForIdle()
    }

    @Test fun payoutBanks() {
        val model = StudioPayoutAccountModel.preview(PayoutAccountStep.Bank, StudioPayoutAccountPreviewData.banks)
        compose.setContent { YardPreview(darkTheme = dark) { StudioPayoutAccountScreen(model, {}, {}) } }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/logos-payout-banks-$mode.png")
    }

    @Test fun payoutConfirmed() {
        val model = StudioPayoutAccountPreviewData.confirmedModel()
        compose.setContent { YardPreview(darkTheme = dark) { StudioPayoutAccountScreen(model, {}, {}) } }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/logos-payout-confirmed-$mode.png")
    }

    @Test fun payoutCard() {
        val gt = StudioPayouts(currency = "NGN", account = StudioPayoutAccount("NG", "NGN", "058", "GTBank", "ADA OBI", "6789", verified = true))
        val unknown = StudioPayouts(currency = "NGN", account = StudioPayoutAccount("NG", "NGN", "999", "Lagoon Savings Co-op", "ADA OBI", "4321"))
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
                    StudioPayoutAccountGroup(gt, canEdit = true) {}
                    StudioPayoutAccountGroup(unknown, canEdit = false) {}
                    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s), verticalAlignment = Alignment.CenterVertically) {
                        listOf("044", "057", "033", "011", "50211", "999992", "50515").forEach { BankLogo(it, null, size = 36.dp) }
                        BankLogo(null, "Kuda", size = 36.dp)
                        BankLogo(null, "Not a bank", size = 36.dp)
                    }
                    CheckoutOptionRow(
                        title = BagPaymentMethod.BankTransfer.title("NG"),
                        detail = BagPaymentMethod.BankTransfer.detail("NG"),
                        isSelected = true,
                        icon = BagPaymentMethod.BankTransfer.icon,
                        below = { BankLogoStack(NigeriaEverydayBankCodes, Modifier.padding(top = Spacing.xs)) },
                    ) {}
                }
            }
        }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/logos-payout-card-$mode.png")
    }

    @Test fun brands() {
        val context: Context = RuntimeEnvironment.getApplication()
        FakeImages.install(context)
        val hits = listOf(
            SearchBrandHit("b1", "kachi", "Kachi Studio", "Lagos", "NG", logoSrc = "/api/media/logo-kachi"),
            SearchBrandHit("b2", "tide", "Tide & Thread", "London", "GB"),
            SearchBrandHit("b3", "linen", "Lagos Linen Co", "Lagos", "NG", logoSrc = "/api/media/logo-linen"),
            SearchBrandHit("b4", "o", "Ø", "Accra", "GH"),
        )
        compose.setContent {
            YardPreview(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(Color.yard.bg).padding(vertical = Spacing.l), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                    hits.forEach { SearchBrandRow(it) }
                    Row(Modifier.padding(horizontal = Spacing.gutter), horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                        BrandDirectoryCard(BrandCard("c1", name = "Kachi Studio", city = "Lagos", country = "NG", logoSrc = "/api/media/logo-kachi", coverSrc = "/api/media/cover-1"), Modifier.width(180.dp))
                        BrandDirectoryCard(BrandCard("c2", name = "Tide & Thread", city = "London", country = "GB", coverSrc = "/api/media/cover-2"), Modifier.width(180.dp))
                    }
                    Row(Modifier.padding(horizontal = Spacing.gutter), horizontalArrangement = Arrangement.spacedBy(Spacing.m), verticalAlignment = Alignment.CenterVertically) {
                        BrandLogo("Acme Studio", null, size = 72.dp)
                        BrandLogo("Acme Studio", "/api/media/logo-acme", size = 56.dp)
                        StudioBrandMark("Kachi Studio", "KS", null, size = 44.dp)
                        BrandLogo("Lagos Thread", null, size = 28.dp)
                        BrandLogo("Ø", null, size = 24.dp)
                    }
                    Text("Sizes 72 / 56 / 44 / 28 / 24", style = YardFonts.caption, color = Color.yard.ink3, modifier = Modifier.padding(horizontal = Spacing.gutter))
                }
            }
        }
        settle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/logos-brands-$mode.png")
    }
}
