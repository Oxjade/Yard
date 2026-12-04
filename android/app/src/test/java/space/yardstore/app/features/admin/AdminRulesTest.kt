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

    @Test fun homeHasNoCountForAQueueTheRoleCantOpen() {
        val counts = AdminQueueCounts(support = 3, delivery = 1, golive = 2)
        val overview = AdminOverview(brands = AdminOverview.Brands(pendingReview = 5))
        // Finance: no Brand review and no Support page, so no brands or support count (no row, card or badge).
        val finance = AdminHomeData.from(counts, overview, null, null, listOf(AdminPage.Payouts))
        assertNull(finance.brandsWaiting)
        assertNull(finance.supportOpen)
        assertEquals(1, finance.deliveryProblems)
        assertEquals(2, finance.claimedNotLive)
        assertEquals(listOf("delivery", "golive"), AdminHome.attention(finance, listOf(AdminPage.Payouts), null).map { it.id })
        // Brand review: the review list's count, else (the list failed) the overview's.
        val reviewer = listOf(AdminPage.BrandReview, AdminPage.Support)
        assertEquals(5, AdminHomeData.from(counts, overview, null, null, reviewer).brandsWaiting)
        val list = AdminOnboardings(listOf(AdminOnboardings.Application("o1", status = "submitted"), AdminOnboardings.Application("o2", status = "approved")))
        assertEquals(1, AdminHomeData.from(counts, overview, null, list, reviewer).brandsWaiting)
        assertEquals(3, AdminHomeData.from(counts, overview, null, list, reviewer).supportOpen)
    }

    @Test fun badgeRefreshKeepsTheFiguresAndAnyCountThatDidntLoad() {
        val shown = AdminHomeData(payoutsWaiting = 4, brandsWaiting = 3, supportOpen = 5, deliveryProblems = 2, ordersToday = 7, orders30 = 40)
        val fresh = AdminHomeData(payoutsWaiting = 3, supportOpen = null, deliveryProblems = 0)
        val next = shown.withQueues(fresh)
        assertEquals(3, next.payoutsWaiting)
        assertEquals(3, next.brandsWaiting)
        assertEquals(5, next.supportOpen)
        assertEquals(0, next.deliveryProblems)
        assertEquals(7, next.ordersToday)
        assertEquals(40, next.orders30)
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

    @Test fun quickTilesPutPagesWithoutATabFirstAndHideALoneTile() {
        val owner = AdminRules.pages(admin("owner", "brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"))
        // Users has no tab for the owner (the bar holds Payouts, Review, Support), so it comes before them.
        assertEquals(listOf(AdminPage.Onboard, AdminPage.Users, AdminPage.Payouts, AdminPage.BrandReview), AdminHome.tiles(owner))
        // Finance has one page: a single tile is hidden.
        assertTrue(AdminHome.tiles(AdminRules.pages(admin("finance"))).isEmpty())
        assertEquals(listOf(AdminPage.BrandReview, AdminPage.Support, AdminPage.Users),
            AdminHome.tiles(AdminRules.pages(admin("trust_safety", "brands.restrict", "support.manage", "abuse.view"))))
        assertEquals(listOf(AdminPage.Support, AdminPage.Users), AdminHome.tiles(AdminRules.pages(admin("support", "support.manage", "abuse.view"))))
        assertEquals(listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Users),
            AdminHome.tiles(listOf(AdminPage.Onboard, AdminPage.Payouts, AdminPage.BrandReview, AdminPage.Users)))
        assertTrue(AdminHome.tiles(emptyList()).isEmpty())
        assertEquals("Onboard brand", AdminHome.tileTitle(AdminPage.Onboard))
        assertEquals("Brand review", AdminHome.tileTitle(AdminPage.BrandReview))
        assertEquals("Users", AdminHome.tileTitle(AdminPage.Users))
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
        // A queue whose page the role can't open has no row (no dead end), as it has no tile.
        assertTrue(AdminHome.attention(AdminHomeData(brandsWaiting = 2), pages, null).isEmpty())
        assertTrue(AdminHome.readsAnyQueue(AdminHomeData(supportOpen = 0)))
        assertFalse(AdminHome.readsAnyQueue(AdminHomeData(ordersToday = 3)))
    }

    // region Tabs, shell and store (Admin Home v2)

    private val ownerProfile = admin("owner", "brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose")

    @Test fun tabsPerRoleAreHomeUpToThreeQueuesAndMe() {
        assertEquals(listOf(AdminTab.Home, AdminTab.Payouts, AdminTab.Review, AdminTab.Support, AdminTab.Me), AdminTabs.forPages(AdminRules.pages(ownerProfile)))
        assertEquals(listOf(AdminTab.Home, AdminTab.Payouts, AdminTab.Me), AdminTabs.forPages(AdminRules.pages(admin("finance"))))
        assertEquals(listOf(AdminTab.Home, AdminTab.Review, AdminTab.Support, AdminTab.Users, AdminTab.Me),
            AdminTabs.forPages(AdminRules.pages(admin("trust_safety", "brands.restrict", "support.manage", "abuse.view"))))
        assertEquals(listOf(AdminTab.Home, AdminTab.Support, AdminTab.Users, AdminTab.Me), AdminTabs.forPages(AdminRules.pages(admin("support", "support.manage", "abuse.view"))))
        assertEquals(listOf(AdminTab.Home, AdminTab.Me), AdminTabs.forPages(AdminRules.pages(admin("ads_ops"))))
        assertEquals(listOf(AdminTab.Home, AdminTab.Me), AdminTabs.forPages(AdminRules.pages(admin("engineering"))))
        // Never more than five, never a Studio or Shop item.
        assertTrue(AdminTabs.forPages(AdminPage.entries.toList()).size <= 5)
        assertEquals(listOf("Home", "Payouts", "Brand review", "Support", "Users", "Me"), AdminTab.entries.map { it.title })
    }

    @Test fun tabBadgesAreTheQueueCountsOnly() {
        val q = AdminQueueSnapshot(payoutsWaiting = 4, brandsWaiting = 3, supportUnread = 120, deliveryProblems = 2, claimedNotLive = 1)
        assertEquals(4, AdminTabs.badge(AdminTab.Payouts, q))
        assertEquals(3, AdminTabs.badge(AdminTab.Review, q))
        assertEquals(120, AdminTabs.badge(AdminTab.Support, q))
        assertEquals(0, AdminTabs.badge(AdminTab.Home, q))
        assertEquals(0, AdminTabs.badge(AdminTab.Users, q))
        assertEquals(0, AdminTabs.badge(AdminTab.Me, q))
        assertEquals(0, AdminTabs.badge(AdminTab.Payouts, null))
        assertEquals(0, AdminTabs.badge(AdminTab.Payouts, AdminQueueSnapshot()))
    }

    @Test fun navKeepsAStackPerTabAndBackGoesHomeThenCloses() {
        val nav = AdminNav()
        nav.push(AdminRoute.Onboard)
        assertEquals(1, nav.depth)
        nav.select(AdminTab.Support)
        assertEquals(0, nav.depth)
        nav.push(AdminRoute.SupportThread("sc_1"))
        assertEquals(listOf<AdminRoute>(AdminRoute.SupportThread("sc_1")), nav.stack(AdminTab.Support).toList())
        assertEquals(listOf<AdminRoute>(AdminRoute.Onboard), nav.stack(AdminTab.Home).toList())
        // Re-tapping the current tab goes back to its root.
        nav.select(AdminTab.Support)
        assertEquals(0, nav.depth)
        nav.push(AdminRoute.SupportThread("sc_2"))
        // Back: pop, then Home, then nothing left (Admin closes).
        assertTrue(nav.back())
        assertEquals(AdminTab.Support, nav.tab)
        assertTrue(nav.back())
        assertEquals(AdminTab.Home, nav.tab)
        assertTrue(nav.back())
        assertEquals(0, nav.depth)
        assertFalse(nav.back())
    }

    @Test fun openingAPageSelectsItsTabOrPushesIt() {
        val tabs = AdminTabs.forPages(AdminRules.pages(ownerProfile))
        val nav = AdminNav()
        nav.open(AdminPage.Payouts, tabs)
        assertEquals(AdminTab.Payouts, nav.tab)
        assertEquals(0, nav.depth)
        nav.select(AdminTab.Home)
        // Users has no tab for the owner: pushed on Home.
        nav.open(AdminPage.Users, tabs)
        assertEquals(AdminTab.Home, nav.tab)
        assertEquals(listOf<AdminRoute>(AdminRoute.Users), nav.stack(AdminTab.Home).toList())
    }

    @Test fun lightStatusIconsOnlyOverTheVioletInTheLightTheme() {
        assertTrue(AdminTabs.lightStatusIcons(dark = true, homeVisible = false, heroUnderStatusBar = false))
        assertTrue(AdminTabs.lightStatusIcons(dark = false, homeVisible = true, heroUnderStatusBar = true))
        assertFalse(AdminTabs.lightStatusIcons(dark = false, homeVisible = true, heroUnderStatusBar = false))
        assertFalse(AdminTabs.lightStatusIcons(dark = false, homeVisible = false, heroUnderStatusBar = true))
    }

    @Test fun greetingLabelSkipsTheEmoji() {
        assertEquals("Hello, Jade, Owner", space.yardstore.app.features.studio.homeGreetingLabel("Jade", "Owner"))
        assertEquals("Hello, Jade", space.yardstore.app.features.studio.homeGreetingLabel("Jade", null))
        assertEquals("Hello, Jade", space.yardstore.app.features.studio.homeGreetingLabel("Jade", " "))
    }

    @Test fun tabBarButtonsNarrowOnlyWhenTheyMustAndNeverBelow48() {
        // Studio's four tabs and Admin's five on a 360dp phone: 58dp.
        assertEquals(58f, space.yardstore.app.designsystem.components.YardTabBar.buttonWidth(androidx.compose.ui.unit.Dp(412f), 4).value, 0.01f)
        assertEquals(58f, space.yardstore.app.designsystem.components.YardTabBar.buttonWidth(androidx.compose.ui.unit.Dp(360f), 5).value, 0.01f)
        // Five at 320dp: (320 − 16 − 10 − 24) / 5 = 54.
        assertEquals(54f, space.yardstore.app.designsystem.components.YardTabBar.buttonWidth(androidx.compose.ui.unit.Dp(320f), 5).value, 0.01f)
        assertEquals(48f, space.yardstore.app.designsystem.components.YardTabBar.buttonWidth(androidx.compose.ui.unit.Dp(200f), 5).value, 0.01f)
        assertEquals("Payouts, 4", space.yardstore.app.designsystem.components.YardTabBar.accessibilityLabel("Payouts", 4))
        assertEquals("Home", space.yardstore.app.designsystem.components.YardTabBar.accessibilityLabel("Home", 0))
        assertEquals("4", space.yardstore.app.designsystem.components.YardTabBar.badgeText(4))
        assertEquals("99", space.yardstore.app.designsystem.components.YardTabBar.badgeText(99))
        assertEquals("99+", space.yardstore.app.designsystem.components.YardTabBar.badgeText(100))
    }

    // endregion

    // region Figures (Admin Home v2)

    /** Seven UTC days, today last. */
    private val week7 = (24..30).map { "2026-11-$it" }

    private fun salesDay(day: String, currency: String, minor: Long) = AdminOverview.SalesDay(day, currency, minor)

    /** Owner data with salesDaily: NGN on most days (none on the 26th), GBP twice, USD once a month ago. */
    private val withDaily = AdminHomeData(
        ordersToday = 12,
        sales30 = listOf(AdminOverview.Sales("NGN", 482_500_000), AdminOverview.Sales("GBP", 1_250_000), AdminOverview.Sales("USD", 30_000)),
        orders30 = 661,
        paid30 = 604,
        week = listOf(19, 22, 17, 25, 21, 18, 12),
        days = (1..23).map { "2026-11-${"%02d".format(it)}" } + week7,
        salesDaily = listOf(
            salesDay("2026-11-01", "NGN", 400_000_000),
            salesDay("2026-11-01", "USD", 30_000),
            salesDay("2026-11-24", "NGN", 20_000_000),
            salesDay("2026-11-25", "NGN", 15_000_000),
            // 26th: no row (counts as 0).
            salesDay("2026-11-27", "NGN", 10_000_000),
            salesDay("2026-11-28", "GBP", 1_000_000),
            salesDay("2026-11-29", "NGN", 25_000_000),
            salesDay("2026-11-30", "NGN", 12_500_000),
            salesDay("2026-11-30", "GBP", 250_000),
        ),
    )

    @Test fun salesDailyIsOptionalAndDecodesWhenSent() {
        val old = space.yardstore.app.core.models.YardJson.decodeFromString(AdminOverview.serializer(), """{"sales30":[{"currency":"NGN","minor":100}]}""")
        assertTrue(old.salesDaily.isEmpty())
        val new = space.yardstore.app.core.models.YardJson.decodeFromString(AdminOverview.serializer(),
            """{"sales30":[{"currency":"NGN","minor":3000000000}],"salesDaily":[{"day":"2026-11-30","currency":"NGN","minor":3000000000}]}""")
        assertEquals(listOf(salesDay("2026-11-30", "NGN", 3_000_000_000)), new.salesDaily)
        val d = AdminHomeData.from(AdminQueueCounts(golive = 2), new, null, null)
        assertEquals(new.salesDaily, d.salesDaily)
        assertEquals(2, d.claimedNotLive)
    }

    @Test fun modesPickTheFirstThatHolds() {
        assertEquals(AdminHome.Mode.MoneyWindows, AdminHome.mode(withDaily))
        // Fewer than 7 days, or no salesDaily (an older server): the 30-day total.
        assertEquals(AdminHome.Mode.MoneyTotal, AdminHome.mode(withDaily.copy(days = week7.take(6))))
        assertEquals(AdminHome.Mode.MoneyTotal, AdminHome.mode(withDaily.copy(salesDaily = emptyList())))
        assertEquals(AdminHome.Mode.Orders, AdminHome.mode(AdminHomeData(ordersToday = 3)))
        assertEquals(AdminHome.Mode.None, AdminHome.mode(AdminHomeData(payoutsWaiting = 1)))
        assertEquals(StudioRange.entries.toList(), AdminHome.ranges(withDaily))
        assertTrue(AdminHome.ranges(withDaily.copy(salesDaily = emptyList())).isEmpty())
    }

    @Test fun moneyWindowsSumSalesDailyInTheLargestCurrency() {
        val today = AdminHome.hero(withDaily, StudioRange.Today)!!
        assertEquals("Platform sales", today.label)
        assertEquals("Platform sales today", today.amountLabel)
        assertEquals(12_500_000L, today.value)
        assertEquals("NGN", today.currency)
        assertEquals("12 orders", today.delta)
        assertEquals(listOf(AdminOverview.Sales("GBP", 250_000)), today.also)

        val week = AdminHome.hero(withDaily, StudioRange.Week)!!
        // 20m + 15m + 0 (no row on the 26th) + 10m + 25m + 12.5m.
        assertEquals(82_500_000L, week.value)
        assertEquals("NGN", week.currency)
        assertEquals("Platform sales, past 7 days", week.amountLabel)
        assertEquals("+${space.yardstore.app.features.studio.studioMoney(12_500_000, "NGN")} today", week.delta)
        assertEquals(listOf(AdminOverview.Sales("GBP", 1_250_000)), week.also)

        val month = AdminHome.hero(withDaily, StudioRange.Month)!!
        // The Month amount is sales30's own total, the same currency in every window.
        assertEquals(482_500_000L, month.value)
        assertEquals("NGN", month.currency)
        assertEquals("Platform sales, past 30 days", month.amountLabel)
        assertEquals("+${space.yardstore.app.features.studio.studioMoney(82_500_000, "NGN")} past week", month.delta)
        assertEquals(listOf("GBP", "USD"), month.also.map { it.currency })
        // Month is the default window.
        assertEquals(StudioRange.Month, AdminHomeModel(null).range)
    }

    @Test fun moneyChipsSayWhenNothingSold() {
        val quiet = withDaily.copy(ordersToday = 0, salesDaily = listOf(salesDay("2026-11-01", "NGN", 482_500_000)))
        assertEquals("No orders yet", AdminHome.hero(quiet, StudioRange.Today)!!.delta)
        assertEquals("1 order", AdminHome.hero(quiet.copy(ordersToday = 1), StudioRange.Today)!!.delta)
        assertEquals("No sales today", AdminHome.hero(quiet, StudioRange.Week)!!.delta)
        assertEquals("No sales past week", AdminHome.hero(quiet, StudioRange.Month)!!.delta)
        assertEquals(0L, AdminHome.hero(quiet, StudioRange.Today)!!.value)
        assertTrue(AdminHome.hero(quiet, StudioRange.Week)!!.also.isEmpty())
    }

    @Test fun withoutSalesDailyTheHeroIsExactlyTheOldOne() {
        val old = withDaily.copy(salesDaily = emptyList())
        for (r in StudioRange.entries) {
            val h = AdminHome.hero(old, r)!!
            assertEquals("Platform sales, past 30 days", h.label)
            assertEquals(h.label, h.amountLabel)
            assertEquals(482_500_000L, h.value)
            assertEquals("+134 orders past week", h.delta)
            assertEquals(listOf("GBP", "USD"), h.also.map { it.currency })
        }
    }

    @Test fun ordersTileFollowsTheWindowOnlyWithMoneyWindows() {
        assertEquals(AdminHome.OrdersTile(12, "Today", null), AdminHome.ordersTile(withDaily, StudioRange.Today))
        assertEquals(AdminHome.OrdersTile(134, "Past 7 days", null), AdminHome.ordersTile(withDaily, StudioRange.Week))
        assertEquals(AdminHome.OrdersTile(661, "Past 30 days", "604 paid"), AdminHome.ordersTile(withDaily, StudioRange.Month))
        // Older server: always the 30 days.
        assertEquals(AdminHome.OrdersTile(661, "Past 30 days", "604 paid"), AdminHome.ordersTile(withDaily.copy(salesDaily = emptyList()), StudioRange.Today))
        // No overview: no tile.
        assertNull(AdminHome.ordersTile(AdminHomeData(payoutsWaiting = 1), StudioRange.Month))
    }

    @Test fun bigTotalsAreNotCapped() {
        val shown = space.yardstore.app.features.studio.studioMoney(3_000_000_000, "NGN")
        assertTrue(shown, shown.filter { it.isDigit() }.startsWith("30000000"))
        val capped = space.yardstore.app.features.studio.studioMoney(Int.MAX_VALUE.toLong(), "NGN")
        assertFalse(shown == capped)
    }

    @Test fun cardPriorityIsPayoutsThenReviewThenSupportWithNoFallThrough() {
        val all = AdminHomeData(payoutsWaiting = 4, brandsWaiting = 3, supportOpen = 5)
        val owner = AdminRules.pages(ownerProfile)
        assertEquals("payouts", AdminHome.card(all, owner)!!.id)
        // The role can't open Payouts: Review is first.
        val review = AdminHome.card(all, owner - AdminPage.Payouts)!!
        assertEquals("review", review.id)
        assertEquals("3 brands waiting for review", review.lead)
        assertEquals("Read each application, then approve it or send it back.", review.text)
        assertEquals("Open brand review", review.cta)
        assertEquals(AdminPage.BrandReview, review.page)
        val support = AdminHome.card(all.copy(payoutsWaiting = 0, brandsWaiting = 0), owner)!!
        assertEquals("5 unread support tickets", support.lead)
        assertEquals("Shoppers and brands are waiting on Yard.", support.text)
        assertEquals("Open support", support.cta)
        assertEquals("1 unread support ticket", AdminHome.card(AdminHomeData(supportOpen = 1), owner)!!.lead)
        assertEquals("1 brand waiting for review", AdminHome.card(AdminHomeData(brandsWaiting = 1), owner)!!.lead)
        // Closed this visit: no card at all, not the next one.
        assertNull(AdminHome.card(all, owner, dismissed = setOf("payouts")))
        // The closed card's queue comes back as a row.
        assertEquals(listOf("payouts", "review", "support"), AdminHome.attention(all, owner, null).map { it.id })
        assertEquals(listOf("payouts", "support"), AdminHome.attention(all, owner, review).map { it.id })
    }

    @Test fun claimedNotLiveIsARowOnTheWebsite() {
        val rows = AdminHome.attention(AdminHomeData(claimedNotLive = 2, deliveryProblems = 0), emptyList(), null)
        val golive = rows.single()
        assertEquals("golive", golive.id)
        assertEquals("Claimed, not live yet", golive.title)
        assertEquals("Brands that claimed but haven't published", golive.detail)
        assertEquals("/admin/brands", golive.webPath)
        assertTrue(AdminHome.readsAnyQueue(AdminHomeData(claimedNotLive = 0)))
    }

    @Test fun allCaughtUpNeverSitsUnderACardThatSaysSomethingIsWaiting() {
        val finance = AdminRules.pages(admin("finance"))
        val d = AdminHomeData(payoutsWaiting = 4, supportOpen = 0, deliveryProblems = 0)
        val card = AdminHome.card(d, finance)
        // The card shows the payouts and hides their row: no rows, but not caught up either.
        assertTrue(AdminHome.attention(d, finance, card).isEmpty())
        assertFalse(AdminHome.caughtUp(d, finance, card))
        // Card closed: the payouts row is back, still not caught up.
        assertFalse(AdminHome.caughtUp(d, finance, null))
        // Nothing waiting in any queue the role reads: caught up.
        assertTrue(AdminHome.caughtUp(d.copy(payoutsWaiting = 0), finance, null))
        // No queue the role reads: nothing to say.
        assertFalse(AdminHome.caughtUp(AdminHomeData(ordersToday = 3), finance, null))
    }

    @Test fun meToolTitlesMatchIos() {
        assertEquals("Onboard brands", AdminHome.toolTitle(AdminPage.Onboard))
        assertEquals("Founding brands", AdminHome.toolTitle(AdminPage.FoundingBrands))
        assertEquals("Users", AdminHome.toolTitle(AdminPage.Users))
    }

    @Test fun figureShowsOnlyForRolesThatReadThePlatformsFigures() {
        assertTrue(AdminHome.showsFigure(ownerProfile))
        assertFalse(AdminHome.showsFigure(admin("finance")))
        assertFalse(AdminHome.showsFigure(null))
    }

    // endregion

    @Test fun initialsFromTheAdminsName() {
        assertEquals("AO", AdminHome.initials("Ada Obi"))
        assertEquals("T", AdminHome.initials("  tunde "))
        assertEquals("AB", AdminHome.initials("Ada Bisi Obi"))
        assertEquals("A", AdminHome.initials(""))
    }

    // endregion
}
