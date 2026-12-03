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
import space.yardstore.app.features.studio.StudioRange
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
        assertNull(none.orders30)
        assertTrue(none.week.isEmpty())
    }

    private fun days(vararg orders: Int) = orders.mapIndexed { i, n -> AdminOverview.Day("2026-11-${10 + i}", orders = n) }

    private val month = days(*IntArray(23) { 1 }, 2, 0, 3, 1, 0, 4, 5)

    @Test fun homeDataReadsTheOverviewsSeriesAndTotals() {
        val o = AdminOverview(
            orders = AdminOverview.Orders(total = 900, last30 = 38, paid30 = 31),
            sales30 = listOf(AdminOverview.Sales("GBP", 1_250_000), AdminOverview.Sales("USD", 0), AdminOverview.Sales("NGN", 482_500_000)),
            daily = month,
        )
        val d = AdminHomeData.from(null, o, null, null)
        assertEquals(listOf(2, 0, 3, 1, 0, 4, 5), d.week)
        assertEquals(38, d.orders30)
        assertEquals(31, d.paid30)
        assertEquals(5, d.ordersToday)
        // Zero totals dropped, largest first.
        assertEquals(listOf("NGN", "GBP"), d.sales30.map { it.currency })
    }

    @Test fun salesHeroIsTheThirtyDayTotalWithNoMadeUpWindows() {
        val d = AdminHomeData(ordersToday = 5, sales30 = listOf(AdminOverview.Sales("NGN", 482_500_000), AdminOverview.Sales("GBP", 1_250_000)), orders30 = 38, week = listOf(2, 0, 3, 1, 0, 4, 5))
        // Sales come as one 30-day total: no Today/Week to pick.
        assertTrue(AdminHome.ranges(d).isEmpty())
        val h = AdminHome.hero(d, StudioRange.Today)!!
        assertEquals("Platform sales, past 30 days", h.label)
        assertEquals(482_500_000L, h.value)
        assertEquals("NGN", h.currency)
        // The pill counts orders (the overview has no sales per day), never a money delta.
        assertEquals("+15 orders past week", h.delta)
        assertEquals(listOf("GBP"), h.also.map { it.currency })
    }

    @Test fun withNoSalesOrdersAreTheNumberAndCanBeWindowed() {
        val d = AdminHomeData(ordersToday = 5, orders30 = 38, week = listOf(2, 0, 3, 1, 0, 4, 5))
        assertEquals(StudioRange.entries.toList(), AdminHome.ranges(d))
        val today = AdminHome.hero(d, StudioRange.Today)!!
        assertEquals(5L, today.value)
        assertNull(today.currency)
        assertNull(today.delta)
        val week = AdminHome.hero(d, StudioRange.Week)!!
        assertEquals(15L, week.value)
        assertEquals("+5 orders today", week.delta)
        val month = AdminHome.hero(d, StudioRange.Month)!!
        assertEquals(38L, month.value)
        assertEquals("+15 orders past week", month.delta)
        assertEquals("No orders today", AdminHome.hero(d.copy(ordersToday = 0), StudioRange.Week)!!.delta)
    }

    @Test fun noOverviewMeansNoHeroNumberAndNoDelta() {
        assertNull(AdminHome.hero(AdminHomeData(payoutsWaiting = 2), StudioRange.Month))
        assertTrue(AdminHome.ranges(AdminHomeData()).isEmpty())
        assertNull(AdminHome.weekDelta(listOf(1, 2)))
        assertEquals("No orders past week", AdminHome.weekDelta(List(7) { 0 }))
        assertEquals("+1 order past week", AdminHome.weekDelta(listOf(0, 0, 0, 0, 0, 0, 1)))
        assertEquals("No orders yet this week", AdminHome.weekCaption(List(7) { 0 }))
        assertEquals("1 order this week", AdminHome.weekCaption(listOf(0, 0, 0, 0, 0, 0, 1)))
    }

    @Test fun quickTilesFollowTheRolesPages() {
        val owner = AdminRules.pages(admin("owner", "brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"))
        assertEquals(listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Support), AdminHome.tiles(owner))
        assertEquals(listOf(AdminPage.Payouts), AdminHome.tiles(AdminRules.pages(admin("finance"))))
        // Users fills in when Support (or another) isn't there.
        assertEquals(listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Users),
            AdminHome.tiles(listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Users)))
        assertTrue(AdminHome.tiles(emptyList()).isEmpty())
        assertEquals("Onboard brand", AdminHome.tileTitle(AdminPage.Onboard))
        assertEquals("Brand review", AdminHome.tileTitle(AdminPage.BrandReview))
    }

    @Test fun heroCardOnlyForRealPayoutsTheRoleCanOpen() {
        val d = AdminHomeData(payoutsWaiting = 3)
        val c = AdminHome.card(d, listOf(AdminPage.Payouts))!!
        assertEquals("3 payouts waiting for approval", c.lead)
        assertEquals(AdminPage.Payouts, c.page)
        assertEquals("1 payout waiting for approval", AdminHome.card(AdminHomeData(payoutsWaiting = 1), listOf(AdminPage.Payouts))!!.lead)
        assertNull(AdminHome.card(AdminHomeData(payoutsWaiting = 0), listOf(AdminPage.Payouts)))
        assertNull(AdminHome.card(d, listOf(AdminPage.Support)))
        assertNull(AdminHome.card(AdminHomeData(), listOf(AdminPage.Payouts)))
    }

    @Test fun attentionRowsSkipZerosAndTheCardsPayouts() {
        val d = AdminHomeData(payoutsWaiting = 3, brandsWaiting = 0, supportOpen = 4, deliveryProblems = 2)
        val pages = listOf(AdminPage.Payouts, AdminPage.Support)
        val card = AdminHome.card(d, pages)
        assertEquals(listOf("support", "delivery"), AdminHome.attention(d, pages, card).map { it.id })
        val all = AdminHome.attention(d, pages, null)
        assertEquals(listOf("payouts", "support", "delivery"), all.map { it.id })
        assertEquals(AdminPage.Payouts, all[0].page)
        assertEquals("/admin/delivery", all[2].webPath)
        // A row whose page the role can't open has nowhere to go.
        assertNull(AdminHome.attention(AdminHomeData(brandsWaiting = 2), pages, null).single().page)
        assertTrue(AdminHome.readsAnyQueue(AdminHomeData(supportOpen = 0)))
        assertFalse(AdminHome.readsAnyQueue(AdminHomeData(ordersToday = 3)))
    }

    @Test fun initialsFromTheAdminsName() {
        assertEquals("AO", AdminHome.initials("Ada Obi"))
        assertEquals("T", AdminHome.initials("  tunde "))
        assertEquals("AB", AdminHome.initials("Ada Bisi Obi"))
        assertEquals("A", AdminHome.initials(""))
    }

    // endregion
}
