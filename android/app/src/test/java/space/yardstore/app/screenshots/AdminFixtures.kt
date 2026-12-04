package space.yardstore.app.screenshots

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.mockwebserver.MockResponse
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.admin.AdminFinanceOverview
import space.yardstore.app.features.admin.AdminOnboardings
import space.yardstore.app.features.admin.AdminOverview
import space.yardstore.app.features.admin.AdminPayout
import space.yardstore.app.features.admin.AdminPayoutDetail
import space.yardstore.app.features.admin.AdminPayoutsPage
import space.yardstore.app.features.admin.AdminProfile
import space.yardstore.app.features.admin.AdminQueueCounts
import space.yardstore.app.features.admin.FoundingBrand
import space.yardstore.app.features.admin.FoundingBrandEnvelope
import space.yardstore.app.features.admin.FoundingBrandsPage
import space.yardstore.app.features.admin.SignInHelp
import space.yardstore.app.features.admin.SupportCase
import space.yardstore.app.features.admin.SupportCaseEnvelope
import space.yardstore.app.features.admin.SupportList
import space.yardstore.app.features.inbox.InboxMessage
import space.yardstore.app.features.studio.StudioThread

/** Admin mode's screenshot data (features/admin), served by [FakeYardBackend] under /api/admin/. */
object AdminFixtures {
    val profile = AdminProfile(
        "adm_1", "Ada Obi", "owner",
        listOf("brands.founding", "brands.restrict", "support.manage", "abuse.view", "catalog.propose"),
    )

    val counts = AdminQueueCounts(support = 4, delivery = 2, golive = 1)
    private val dailyOrders = listOf(19, 22, 17, 25, 21, 18, 24, 20, 23, 19, 26, 22, 18, 21, 25, 20, 17, 23, 24, 19, 22, 21, 26, 24, 18, 27, 22, 29, 31, 18)
    private fun day(i: Int) = java.time.LocalDate.of(2026, 11, 3).plusDays(i.toLong()).toString()

    /** An older server's overview: sales only as one 30-day total per currency (no salesDaily). */
    val overview = AdminOverview(
        brands = AdminOverview.Brands(listed = 112, pendingReview = 3, total = 140),
        orders = AdminOverview.Orders(total = 4_210, last30 = 661, paid30 = 604),
        sales30 = listOf(AdminOverview.Sales("NGN", 482_500_000), AdminOverview.Sales("GBP", 1_250_000)),
        daily = dailyOrders.mapIndexed { i, n -> AdminOverview.Day(day(i), orders = n) },
    )

    /**
     * Today's server: the same overview plus salesDaily, whose sum per currency equals sales30
     * (₦7,300 an order, ₦300 less on the first day; £5,000, £4,500 and £3,000 on three days).
     */
    val overviewDaily = overview.copy(
        salesDaily = dailyOrders.mapIndexed { i, n -> AdminOverview.SalesDay(day(i), "NGN", n * 730_000L - if (i == 0) 30_000L else 0L) } + listOf(
            AdminOverview.SalesDay(day(17), "GBP", 500_000),
            AdminOverview.SalesDay(day(26), "GBP", 450_000),
            AdminOverview.SalesDay(day(29), "GBP", 300_000),
        ),
    )

    /** Who Admin Home's screenshots are signed in as, and what the fake backend answers for them. */
    enum class Variant { OwnerDaily, OwnerOld, Finance, Support, NoPages, Error }

    /** The variant [respond] serves (reset after every capture). */
    @Volatile var variant: Variant = Variant.OwnerDaily

    /** The variant a screenshot key asks for ("admin-home-finance" → Finance). */
    fun variantFor(screen: String): Variant = when (screen.removePrefix("admin-home-").substringBefore("-inset").substringBefore("-cutout").substringBefore("-scrolled")) {
        "owner-b" -> Variant.OwnerOld
        "finance" -> Variant.Finance
        "support" -> Variant.Support
        "nopages" -> Variant.NoPages
        "error" -> Variant.Error
        else -> Variant.OwnerDaily
    }

    fun profileFor(v: Variant): AdminProfile = when (v) {
        Variant.OwnerDaily, Variant.OwnerOld, Variant.Error -> profile
        Variant.Finance -> AdminProfile("adm_2", "Tunde Bello", "finance", emptyList())
        Variant.Support -> AdminProfile("adm_3", "Jade Mensah", "support", listOf("support.manage", "abuse.view"))
        Variant.NoPages -> AdminProfile("adm_4", "Sam Reid", "ads_ops", emptyList())
    }

    private fun refusal(status: Int, message: String) = MockResponse().setResponseCode(status)
        .setHeader("Content-Type", "application/json")
        .setBody("""{"error":{"code":"${if (status == 403) "forbidden" else "server"}","message":"$message"}}""")

    private fun forbidden() = refusal(403, "Your role can't open this.")

    /** The variant's answer for Home's four sources (null: the shared fixtures below). */
    private fun homeSource(path: String): MockResponse? = when (variant) {
        Variant.OwnerDaily -> if (path == "/api/admin/overview") json(overviewDaily) else null
        Variant.OwnerOld -> null
        Variant.Error -> when (path) {
            "/api/admin/queues/counts", "/api/admin/overview", "/api/admin/finance/overview", "/api/admin/catalog/onboardings" ->
                refusal(503, "Yard Admin can't be reached right now. Try again in a moment.")
            else -> null
        }
        Variant.Finance -> when (path) {
            "/api/admin/queues/counts" -> json(AdminQueueCounts())
            "/api/admin/overview" -> forbidden()
            else -> null
        }
        Variant.Support -> when (path) {
            "/api/admin/queues/counts" -> json(AdminQueueCounts(support = 4))
            "/api/admin/finance/overview" -> forbidden()
            else -> null
        }
        Variant.NoPages -> when (path) {
            "/api/admin/queues/counts" -> json(AdminQueueCounts())
            "/api/admin/overview", "/api/admin/finance/overview" -> forbidden()
            else -> null
        }
    }
    val finance = AdminFinanceOverview(listOf(
        AdminFinanceOverview.QueueRow("requested", "NGN", 3, 9_200_000),
        AdminFinanceOverview.QueueRow("awaiting_second_approval", "GBP", 1, 84_000),
    ))

    private fun app(id: String, name: String, handle: String, city: String, country: String, risk: String = "low") = AdminOnboardings.Application(
        id, "submitted", submittedAt = "2026-12-01T09:30:00Z", updatedAt = "2026-12-01T09:30:00Z",
        data = buildJsonObject {
            put("brand", buildJsonObject { put("name", name); put("handle", handle) })
            put("business", buildJsonObject { put("city", city); put("country", JsonPrimitive(country)) })
        },
        risk = AdminOnboardings.Risk(risk),
    )
    val onboardings = AdminOnboardings(listOf(
        app("ob_1", "Lagos Linen Co", "lagos-linen", "Lagos", "NG"),
        app("ob_2", "Kente Room", "kente-room", "Accra", "GH", risk = "high"),
        app("ob_3", "Maison Rive", "maison-rive", "Paris", "FR"),
    ))

    val brand = FoundingBrand(
        "fb_1", handle = "kachi-studio", name = "Kachi Studio", city = "Lagos", country = "NG", currency = "NGN",
        status = "link_sent", products = FoundingBrand.Products(12, 0),
        claimLink = FoundingBrand.ClaimLink("cl_1", "hello@kachistudio.com", "pending", "2026-12-01T10:00:00Z", "2026-12-08T10:00:00Z"),
    )
    val brands = FoundingBrandsPage(listOf(
        brand,
        FoundingBrand("fb_2", handle = "tide-and-thread", name = "Tide & Thread", city = "London", country = "GB", currency = "GBP", status = "claimed", claimStatus = "claimed", claimedBy = FoundingBrand.Person("u2", "Sam Reid")),
        FoundingBrand("fb_3", handle = "nairobi-knits", name = "Nairobi Knits", city = "Nairobi", country = "KE", currency = "KES"),
        FoundingBrand("fb_4", handle = "oro-goods", name = "Oro Goods", city = "Accra", country = "GH", currency = "GHS", status = "link_sent",
            claimLink = FoundingBrand.ClaimLink("cl_4", "team@orogoods.com", "expired", "2026-11-20T10:00:00Z", "2026-11-27T10:00:00Z")),
    ))

    val payouts = AdminPayoutsPage(listOf(
        AdminPayout("po_1", "b1", "Kachi Studio", "NGN", 4_800_000, "requested", "2026-12-02T08:00:00Z"),
        AdminPayout("po_2", "b2", "Tide & Thread", "GBP", 84_000, "awaiting_second_approval", "2026-12-01T16:20:00Z",
            approvals = listOf(AdminPayout.Approval("adm_2", "Tunde Bello", 1, "2026-12-02T07:10:00Z", "Ledger checked"))),
        AdminPayout("po_3", "b3", "Lagos Linen Co", "NGN", 4_400_000, "requested", "2026-11-30T11:45:00Z"),
    ))
    val payout = AdminPayoutDetail(
        payouts.payouts[1],
        listOf(
            AdminPayoutDetail.Entry("le_1", "2026-11-28T10:00:00Z", "sale", "Order YD-4821", 52_000, "GBP", orderId = "o1"),
            AdminPayoutDetail.Entry("le_2", "2026-11-29T12:00:00Z", "sale", "Order YD-4870", 38_000, "GBP", orderId = "o2"),
            AdminPayoutDetail.Entry("le_3", "2026-11-29T12:00:00Z", "fee", "Yard fee", -6_000, "GBP"),
        ),
    )

    val cases = SupportList(listOf(
        SupportCase("sc_1", SupportCase.Party("shopper", "s1", "Chidi Okafor", "chidi@example.com"), unread = 2,
            lastMessage = SupportCase.Last("My order hasn't moved since Friday", "2026-12-02T09:12:00Z", "customer"), createdAt = "2026-12-01T09:00:00Z"),
        SupportCase("sc_2", SupportCase.Party("brand", "b1", "Kachi Studio", handle = "kachi-studio"),
            lastMessage = SupportCase.Last("When does the next payout run?", "2026-12-01T18:40:00Z", "brand"), createdAt = "2026-12-01T18:00:00Z"),
    ), counts = SupportList.Counts(open = 2))
    val thread = StudioThread(
        conversation = StudioFixtures.conversations.items[0],
        messages = listOf(
            InboxMessage("sm1", seq = 1, side = "customer", body = "Hi, my order hasn't moved since Friday.", createdAt = "2026-12-02T09:10:00Z"),
            InboxMessage("sm2", seq = 2, side = "customer", body = "Order YD-4821", createdAt = "2026-12-02T09:12:00Z"),
            InboxMessage("sm3", seq = 3, side = "support", body = "Thanks Chidi, I'm checking with the courier now.", createdAt = "2026-12-02T09:20:00Z"),
        ),
    )

    val help = SignInHelp(
        "u1", "Chidi Okafor", "chidi@example.com",
        password = SignInHelp.Password(true, "2026-10-04T12:00:00Z"),
        providers = listOf(SignInHelp.Provider("google", "Google")),
        emailVerified = true, lastSignInAt = "2026-11-30T20:00:00Z",
        canSend = SignInHelp.CanSend(true),
        summary = SignInHelp.Summary("warn", "Five wrong passwords in the last hour. A reset email lets them back in."),
    )

    private inline fun <reified T> json(value: T): MockResponse =
        MockResponse().setHeader("Content-Type", "application/json").setBody(YardJson.encodeToString(value))

    /** GET /api/admin/... for the screenshots (everything else 404s, as for an unknown route). */
    fun respond(path: String): MockResponse? = homeSource(path) ?: when {
        path == "/api/admin/queues/counts" -> json(counts)
        path == "/api/admin/overview" -> json(overview)
        path == "/api/admin/finance/overview" -> json(finance)
        path == "/api/admin/catalog/onboardings" -> json(onboardings)
        path == "/api/admin/founding-brands" -> json(brands)
        path.startsWith("/api/admin/founding-brands/") -> json(FoundingBrandEnvelope(brands.items.first { path.endsWith(it.id) }))
        path == "/api/admin/finance/payouts" -> json(payouts)
        path.startsWith("/api/admin/finance/payouts/") -> json(payout)
        path == "/api/admin/support" -> json(cases)
        path.startsWith("/api/admin/support/") && path.endsWith("/messages") -> json(thread)
        path.startsWith("/api/admin/support/") && path.endsWith("/read") -> MockResponse().setResponseCode(204)
        path.startsWith("/api/admin/support/") -> json(SupportCaseEnvelope(cases.items.first { path.endsWith(it.id) }))
        path.endsWith("/sign-in") && path.startsWith("/api/admin/users/") -> json(help)
        else -> null
    }
}
