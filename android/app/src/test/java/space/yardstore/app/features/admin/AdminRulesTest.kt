package space.yardstore.app.features.admin

import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.features.studio.StudioPillStyle
import java.time.Instant

class AdminRulesTest {
    private fun admin(role: String, vararg permissions: String) = AdminProfile("a1", "Ada", role, permissions.toList())

    // region Permission → visible pages

    @Test fun signedOutSeesNoPages() = assertEquals(emptyList<AdminPage>(), AdminRules.pages(null))

    @Test fun ownerWithEverythingSeesEveryPageInHomeOrder() {
        val p = admin("owner", "brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose")
        assertEquals(AdminPage.entries.toList(), AdminRules.pages(p))
        assertTrue(AdminRules.canScanWebsite(p))
    }

    @Test fun payoutsFollowTheRoleNotAPermission() {
        assertEquals(listOf(AdminPage.Payouts), AdminRules.pages(admin("finance")))
        assertFalse(AdminPage.Payouts in AdminRules.pages(admin("support", "support.manage", "abuse.view")))
    }

    @Test fun supportRoleSeesSupportAndUsers() {
        assertEquals(listOf(AdminPage.Support, AdminPage.Users), AdminRules.pages(admin("support", "support.manage", "abuse.view")))
        // Searching users needs abuse.view as well as support.manage.
        assertEquals(listOf(AdminPage.Support), AdminRules.pages(admin("support", "support.manage")))
    }

    @Test fun foundingWithoutCatalogProposeCannotScanAWebsite() {
        val p = admin("trust_safety", "brands.founding", "brands.restrict")
        assertEquals(listOf(AdminPage.Onboard, AdminPage.FoundingBrands, AdminPage.BrandReview), AdminRules.pages(p))
        assertFalse(AdminRules.canScanWebsite(p))
    }

    @Test fun switchShowsForALiveProfileTheServerFlagOrARememberedAdmin() {
        assertFalse(AdminRules.showsSwitch(null, null, false))
        assertFalse(AdminRules.showsSwitch(null, " ", false))
        assertTrue(AdminRules.showsSwitch(admin("support"), null, false))
        assertTrue(AdminRules.showsSwitch(null, "finance", false))
        assertTrue(AdminRules.showsSwitch(null, null, true))
    }

    @Test fun totpTakesSixDigitsIgnoringSpaces() {
        assertEquals("123456", AdminRules.totp("123 456"))
        assertNull(AdminRules.totp("12345"))
        assertNull(AdminRules.totp("12345a"))
        assertNull(AdminRules.totp("1234567"))
    }

    // endregion

    // region Claim-link status

    private val now = Instant.parse("2026-12-02T12:00:00Z")
    private fun link(status: String = "pending", expires: String = "2026-12-05T12:00:00Z") =
        FoundingBrand.ClaimLink("l1", "owner@brand.com", status, "2026-11-28T12:00:00Z", expires)

    @Test fun noLinkYetOffersSend() {
        val s = AdminOnboardRules.claimState(FoundingBrand("b"), now)
        assertEquals("No link yet", s.label)
        assertEquals(AdminOnboardRules.ClaimAction.Send, s.action)
        assertEquals("Send claim link", AdminOnboardRules.actionTitle(s.action))
    }

    @Test fun pendingLinkIsLinkSentWithResend() {
        val s = AdminOnboardRules.claimState(FoundingBrand("b", status = "link_sent", claimLink = link()), now)
        assertEquals("Link sent", s.label)
        assertEquals(StudioPillStyle.Violet, s.style)
        assertEquals("Sent to owner@brand.com", s.detail)
        assertEquals(AdminOnboardRules.ClaimAction.Resend, s.action)
    }

    @Test fun expiredLinkByStatusOrDateOffersANewLink() {
        val byStatus = AdminOnboardRules.claimState(FoundingBrand("b", claimLink = link(status = "expired")), now)
        val byDate = AdminOnboardRules.claimState(FoundingBrand("b", claimLink = link(expires = "2026-12-01T12:00:00Z")), now)
        for (s in listOf(byStatus, byDate)) {
            assertEquals("Link expired", s.label)
            assertEquals(AdminOnboardRules.ClaimAction.NewLink, s.action)
        }
    }

    @Test fun claimedAndLiveOfferNothing() {
        val claimed = AdminOnboardRules.claimState(FoundingBrand("b", claimStatus = "claimed", status = "claimed", claimedBy = FoundingBrand.Person("u", "Tolu"), claimLink = link()), now)
        assertEquals("Claimed", claimed.label)
        assertEquals("Claimed by Tolu", claimed.detail)
        assertEquals(AdminOnboardRules.ClaimAction.None, claimed.action)
        assertEquals("Live", AdminOnboardRules.claimState(FoundingBrand("b", status = "live"), now).label)
    }

    // endregion

    // region QR payload

    @Test fun qrCodeCarriesTheClaimUrlExactly() {
        val url = "https://yard.space/claim/AbC_123-xyz?ref=app"
        val modules = AdminQr.modules(url)!!
        assertTrue(modules.isNotEmpty())
        modules.forEach { assertEquals(modules.size, it.size) }
        assertEquals(modules.map { it.toList() }, AdminQr.modules(url)!!.map { it.toList() })
        // Render with a quiet zone and decode it back.
        val scale = 4
        val quiet = 4
        val side = (modules.size + quiet * 2) * scale
        val pixels = IntArray(side * side) { i ->
            val x = (i % side) / scale - quiet
            val y = (i / side) / scale - quiet
            val dark = x in modules.indices && y in modules.indices && modules[y][x]
            if (dark) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
        }
        val decoded = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(RGBLuminanceSource(side, side, pixels))))
        assertEquals(url, decoded.text)
    }

    @Test fun blankTextHasNoQrCode() = assertNull(AdminQr.modules("  "))

    @Test fun shareTextCarriesTheUrl() =
        assertTrue(AdminOnboardRules.shareText("Lagos Linen", "https://yard.space/claim/x").endsWith("https://yard.space/claim/x"))

    // endregion

    // region Handles and scanned products

    @Test fun handlesNormaliseToTheWebsiteRule() {
        assertEquals("lagos-linen-co", AdminOnboardRules.handle("  Lagos Linen_Co"))
        // While typing, a trailing hyphen stays (the next word follows); handleProblem flags it.
        assertEquals("lagos-", AdminOnboardRules.handle("Lagos "))
        assertNull(AdminOnboardRules.handleProblem("lagos-linen"))
        assertEquals("Use at least 3 characters.", AdminOnboardRules.handleProblem("ab"))
        assertEquals("Use lowercase letters, numbers and single hyphens.", AdminOnboardRules.handleProblem("lagos-"))
    }

    @Test fun aForeignCurrencyPriceStartsEmptyAndUnticked() {
        val p = WebsiteScan.Product("k", "Shirt", priceMinor = 2500, currency = "USD")
        val d = AdminOnboardRules.draft(p, "NGN", "clothing", emptyList())
        assertEquals("", d.price)
        assertFalse(d.on)
        val same = AdminOnboardRules.draft(p.copy(currency = "NGN", priceMinor = 1_250_050), "NGN", "clothing", emptyList())
        assertEquals("12500.5", same.price)
        assertTrue(same.on)
    }

    @Test fun choiceCarriesSizesAndStockInMinorUnits() {
        val p = WebsiteScan.Product(
            "k", "Shirt",
            options = listOf(WebsiteScan.Product.Option("Size", listOf(WebsiteScan.Product.Option.Value("S"), WebsiteScan.Product.Option.Value("M")))),
            variants = listOf(WebsiteScan.Product.Variant(mapOf("Size" to "S"), 3), WebsiteScan.Product.Variant(mapOf("Size" to "M"), null)),
            categorySlug = "clothing",
        )
        val c = AdminOnboardRules.choice(p, AdminOnboardRules.ProductDraft(true, " Shirt ", "1,500.25", "clothing"), "GBP")
        assertEquals(150025L, c.priceMinor)
        assertEquals(listOf("S", "M"), c.sizes)
        assertEquals(mapOf("S" to 3), c.stock)
        assertEquals("Shirt", c.title)
        assertNull(AdminOnboardRules.minor("0", "GBP"))
    }

    // endregion

    // region Payouts and Home

    @Test fun payoutActionsMirrorTheWebsite() {
        val waiting = AdminPayout("p", status = "awaiting_second_approval", approvals = listOf(AdminPayout.Approval(adminId = "a1")))
        assertTrue(AdminPayoutRules.canApprove(waiting))
        assertTrue(AdminPayoutRules.approvedBy(waiting, "a1"))
        assertFalse(AdminPayoutRules.approvedBy(waiting, "a2"))
        assertFalse(AdminPayoutRules.canApprove(waiting.copy(status = "approved")))
        assertTrue(AdminPayoutRules.canReject(waiting.copy(status = "approved")))
        assertFalse(AdminPayoutRules.canReject(waiting.copy(status = "paid")))
        assertEquals("Awaiting second approval", AdminPayoutRules.statusLabel("awaiting_second_approval"))
    }

    @Test fun homeCountsComeFromWhatTheRoleCanRead() {
        val finance = AdminFinanceOverview(listOf(
            AdminFinanceOverview.QueueRow("requested", "NGN", 2, 100),
            AdminFinanceOverview.QueueRow("awaiting_second_approval", "GBP", 1, 50),
            AdminFinanceOverview.QueueRow("approved", "NGN", 4, 10),
        ))
        val d = AdminHomeData.from(AdminQueueCounts(support = 3, delivery = 1), AdminOverview(brands = AdminOverview.Brands(pendingReview = 5), daily = listOf(AdminOverview.Day("d1", orders = 2), AdminOverview.Day("d2", orders = 7))), finance, null)
        assertEquals(3, d.payoutsWaiting)
        assertEquals(5, d.brandsWaiting)
        assertEquals(3, d.supportOpen)
        assertEquals(1, d.deliveryProblems)
        assertEquals(7, d.ordersToday)
        val none = AdminHomeData.from(null, null, null, null)
        assertTrue(none.isEmpty)
    }

    // endregion
}
