package space.yardstore.app.features.admin

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

// The admin wire shapes the app uses (the website's src/app/api/admin/** and src/lib/api/contracts:
// session.ts, founding.ts, from-website.ts, imports.ts, payouts.ts, support.ts, admin.ts). Money is
// integer minor units + an ISO currency; times are ISO 8601 UTC. Every property has a default unless
// the server always sends it (ids).

// region Session and sign-in

/** The `admin` half of GET /api/session (null without a `yard_a` session). */
@Serializable
data class AdminProfile(
    val id: String,
    val name: String = "",
    /** owner | finance | trust_safety | support | ads_ops | engineering */
    val role: String = "",
    val permissions: List<String> = emptyList(),
    val demo: Boolean = false,
    val photoSrc: String? = null,
)

/** GET /api/session, only what admin mode reads. `shopper.adminRole` is read when the server sends it. */
@Serializable
data class AdminSessionSnapshot(val admin: AdminProfile? = null, val shopper: Shopper? = null) {
    @Serializable
    data class Shopper(val id: String = "", val email: String = "", val adminRole: String? = null)
}

/** POST /api/auth/admin/app-exchange { code, verifier } (the website sign-in's hand-off, AdminHandoff). */
@Serializable
data class AdminExchangeBody(val code: String, val verifier: String)

/** → 200 `{ status: "signed_in", actor: "admin", profile }` and the `yard_a` cookie. */
@Serializable
data class AdminExchangeResult(
    val status: String = "",
    val actor: String = "",
    val profile: AdminProfile? = null,
)

/** POST /api/auth/reauth?as=admin { code }. */
@Serializable
data class AdminReauthBody(val code: String)

// endregion

// region Home

/** GET /api/admin/queues/counts: each count only when the role may view that queue. */
@Serializable
data class AdminQueueCounts(
    val messages: Int? = null,
    val content: Int? = null,
    val places: Int? = null,
    val charts: Int? = null,
    val delivery: Int? = null,
    val abuse: Int? = null,
    val support: Int? = null,
    val golive: Int? = null,
)

/**
 * GET /api/admin/overview (abuse.view). [salesDaily] is newer than the rest: an older server
 * doesn't send it, so it decodes to empty and Home keeps its 30-day-total hero (AdminHome.hero).
 */
@Serializable
data class AdminOverview(
    val brands: Brands = Brands(),
    val orders: Orders = Orders(),
    val sales30: List<Sales> = emptyList(),
    val daily: List<Day> = emptyList(),
    /** Paid sales per UTC day and currency, last 30 days (same definition as [sales30]); days with none may be absent. */
    val salesDaily: List<SalesDay> = emptyList(),
) {
    @Serializable data class Brands(val listed: Int = 0, val pendingReview: Int = 0, val total: Int = 0)
    @Serializable data class Orders(val total: Int = 0, val last30: Int = 0, val paid30: Int = 0)
    @Serializable data class Sales(val currency: String = "", val minor: Long = 0)
    @Serializable data class Day(val day: String = "", val signups: Int = 0, val orders: Int = 0)
    /** One day's paid sales in one currency ("YYYY-MM-DD", minor units). */
    @Serializable data class SalesDay(val day: String = "", val currency: String = "", val minor: Long = 0)
}

/** GET /api/admin/finance/overview (Owner and Finance): only the payout queue is read here. */
@Serializable
data class AdminFinanceOverview(val payoutQueue: List<QueueRow> = emptyList()) {
    @Serializable data class QueueRow(val status: String = "", val currency: String = "", val n: Int = 0, val total: Long = 0)
}

// endregion

// region Founding brands

/** One row of GET /api/admin/founding-brands (FoundingBrandRow). */
@Serializable
data class FoundingBrand(
    val id: String,
    val handle: String = "",
    val name: String = "",
    val city: String = "",
    val country: String = "",
    val currency: String = "",
    val category: String? = null,
    val logo: Image? = null,
    val banner: Image? = null,
    val foundingBadge: Boolean = false,
    val reviewStatus: String = "",
    val claimStatus: String = "unclaimed",
    /** setting_up | link_sent | claimed | live (derived on the server). */
    val status: String = "setting_up",
    val createdAt: String? = null,
    val claimedAt: String? = null,
    val claimedBy: Person? = null,
    val goLiveOnClaim: Boolean = false,
    val products: Products = Products(),
    val claimLink: ClaimLink? = null,
) {
    @Serializable data class Image(val mediaId: String = "", val src: String = "")
    @Serializable data class Person(val id: String = "", val name: String = "")
    @Serializable data class Products(val total: Int = 0, val published: Int = 0)
    /** The pending link (never its URL): `pending` | `expired`. */
    @Serializable data class ClaimLink(val id: String = "", val email: String = "", val status: String = "pending", val createdAt: String = "", val expiresAt: String = "")
}

@Serializable
data class FoundingBrandsPage(val items: List<FoundingBrand> = emptyList(), val nextCursor: String? = null)

/** POST /api/admin/founding-brands → 201 `{ brand }`; PATCH and GET answer the row itself. */
@Serializable
data class FoundingBrandEnvelope(val brand: FoundingBrand)

@Serializable
data class FoundingCreateBody(
    val name: String,
    val handle: String,
    val category: String,
    val city: String,
    val country: String,
    val currency: String,
    val story: String? = null,
    val instagram: String? = null,
    val tiktok: String? = null,
    val idempotencyKey: String,
)

/** PATCH /api/admin/founding-brands/{id}: the logo and banner (uploads of this brand). */
@Serializable
data class FoundingMediaPatch(val logoMediaId: String? = null, val bannerMediaId: String? = null)

/** GET /api/admin/founding-brands/handle?handle= */
@Serializable
data class HandleStatus(val handle: String = "", val status: String = "", val available: Boolean = false, val message: String? = null)

/** POST /api/admin/founding-brands/{id}/claim-link { email, idempotencyKey } → `{ url, link, created }`. */
@Serializable
data class ClaimLinkBody(val email: String, val idempotencyKey: String)

@Serializable
data class ClaimLinkResult(val url: String = "", val link: FoundingBrand.ClaimLink? = null, val created: Boolean = false)

/** POST /api/uploads?as=admin&purpose=storefront_cover&brandId= → `{ media }`. */
@Serializable
data class AdminUploadResult(val media: Media) {
    @Serializable data class Media(val id: String, val src: String = "")
}

// endregion

// region Create brand from website

@Serializable
data class WebsiteScanBody(val url: String, val consent: Boolean = true)

/** POST/GET /api/admin/founding-brands/from-website[/{id}] → WebsiteScanDto. */
@Serializable
data class WebsiteScan(
    val import: Import,
    val suggestion: Suggestion? = null,
    val duplicates: List<Duplicate> = emptyList(),
    val created: Created? = null,
) {
    @Serializable
    data class Import(
        val id: String,
        val sourceUrl: String = "",
        /** scanning | scanned | importing | done | failed */
        val status: String = "scanning",
        val error: String? = null,
        val warnings: List<String> = emptyList(),
        val progress: Progress = Progress(),
        val found: List<Product> = emptyList(),
        val categories: List<Category> = emptyList(),
    )

    @Serializable
    data class Progress(val phase: String = "start", val pagesFetched: Int = 0, val productsFound: Int = 0, val note: String? = null)

    @Serializable
    data class Category(val slug: String = "", val name: String = "", val subcategories: List<String> = emptyList())

    @Serializable
    data class Product(
        val key: String,
        val title: String = "",
        val priceMinor: Long? = null,
        val currency: String? = null,
        val images: List<String> = emptyList(),
        val options: List<Option> = emptyList(),
        val variants: List<Variant> = emptyList(),
        val categorySlug: String? = null,
        val subcategory: String? = null,
        val duplicate: Dup? = null,
    ) {
        @Serializable data class Option(val name: String = "", val values: List<Value> = emptyList()) {
            @Serializable data class Value(val value: String = "")
        }
        @Serializable data class Variant(val options: Map<String, String> = emptyMap(), val stock: Int? = null)
        @Serializable data class Dup(val reason: String = "")
    }

    @Serializable
    data class Suggestion(
        val name: String = "",
        val handle: String = "",
        val handleAvailable: Boolean = false,
        val category: String? = null,
        val city: String = "",
        val country: String? = null,
        val currency: String? = null,
        val why: List<String> = emptyList(),
        val location: String? = null,
        val story: String = "",
        val instagram: String? = null,
        val tiktok: String? = null,
        val logo: String? = null,
        val banner: String? = null,
        val images: List<String> = emptyList(),
    )

    @Serializable
    data class Duplicate(val id: String = "", val name: String = "", val handle: String = "", val founding: Boolean = false, val claimed: Boolean = false)

    @Serializable
    data class Created(val brand: FoundingBrand)
}

/** One ticked product as reviewed (importChoiceBody). */
@Serializable
data class ImportChoice(
    val key: String,
    val title: String,
    val priceMinor: Long,
    val currency: String,
    val categorySlug: String,
    val subcategory: String? = null,
    val sizes: List<String>? = null,
    val stock: Map<String, Int> = emptyMap(),
    val allowDuplicate: Boolean = false,
)

/** POST /api/admin/founding-brands/from-website/{id}/create */
@Serializable
data class WebsiteCreateBody(
    val brand: FoundingCreateBody,
    val logoUrl: String?,
    val bannerUrl: String?,
    val products: List<ImportChoice>,
    val goLiveOnClaim: Boolean,
    val watch: Boolean,
    val foundingBadge: Boolean,
)

// endregion

// region Payouts

@Serializable
data class AdminPayout(
    val id: String,
    val brandId: String = "",
    val brandName: String? = null,
    val currency: String = "",
    val amountMinor: Long = 0,
    val status: String = "",
    val requestedAt: String = "",
    val approvedAt: String? = null,
    val paidAt: String? = null,
    val failedAt: String? = null,
    val lastError: String? = null,
    val rejectReason: String? = null,
    val approvals: List<Approval> = emptyList(),
) {
    @Serializable data class Approval(val adminId: String = "", val adminName: String = "", val step: Int = 1, val at: String = "", val note: String? = null)
}

@Serializable
data class AdminPayoutsPage(val payouts: List<AdminPayout> = emptyList(), val nextBefore: String? = null)

/** GET /api/admin/finance/payouts/{id} → the payout and the brand's recent ledger lines. */
@Serializable
data class AdminPayoutDetail(val payout: AdminPayout, val entries: List<Entry> = emptyList()) {
    @Serializable
    data class Entry(
        val id: String = "",
        val at: String = "",
        val kind: String = "",
        val memo: String? = null,
        val signedMinor: Long = 0,
        val currency: String = "",
        val orderId: String? = null,
        val payoutId: String? = null,
    )
}

@Serializable
data class AdminPayoutEnvelope(val payout: AdminPayout)

@Serializable
data class PayoutApproveBody(val note: String? = null)

@Serializable
data class PayoutRejectBody(val reason: String)

// endregion

// region Brand review

/** GET /api/admin/catalog/onboardings → `{ onboardings }` (submitted first, oldest first; then recently approved). */
@Serializable
data class AdminOnboardings(val onboardings: List<Application> = emptyList()) {
    @Serializable
    data class Application(
        val id: String,
        val status: String = "",
        val brandId: String? = null,
        val submittedAt: String? = null,
        val updatedAt: String = "",
        val brandLogoSrc: String? = null,
        val data: JsonObject = JsonObject(emptyMap()),
        val risk: Risk? = null,
    )
    @Serializable data class Risk(val level: String = "", val reasons: List<String> = emptyList())
}

@Serializable
data class OnboardingReviewBody(val decision: String, val note: String? = null)

// endregion

// region Support

@Serializable
data class SupportCase(
    val id: String,
    val party: Party = Party(),
    val status: String = "open",
    val unread: Int = 0,
    val lastMessage: Last? = null,
    val assignee: Assignee? = null,
    val createdAt: String = "",
) {
    @Serializable data class Party(val kind: String = "shopper", val id: String = "", val name: String = "", val email: String? = null, val handle: String? = null)
    @Serializable data class Last(val preview: String = "", val at: String = "", val side: String = "")
    @Serializable data class Assignee(val id: String = "", val name: String = "")
}

@Serializable
data class SupportList(val items: List<SupportCase> = emptyList(), val nextCursor: String? = null, val counts: Counts = Counts()) {
    @Serializable data class Counts(val open: Int = 0, val resolved: Int = 0, val unread: Int = 0, val mine: Int = 0)
}

@Serializable
data class SupportCaseEnvelope(val case: SupportCase)

@Serializable
data class SupportSendBody(val clientId: String, val body: String, val kind: String = "text")

@Serializable
data class SupportPatchBody(val status: String)

// endregion

// region Users

@Serializable
data class AdminUser(
    val id: String,
    val name: String = "",
    val email: String = "",
    val status: String = "active",
    val adminRole: String? = null,
    val lastSignInAt: String? = null,
)

@Serializable
data class AdminUsersPage(val items: List<AdminUser> = emptyList(), val total: Int = 0)

/** GET /api/admin/users/{id}/sign-in (SignInHelpDto), what the app shows. */
@Serializable
data class SignInHelp(
    val userId: String = "",
    val name: String = "",
    val email: String = "",
    val status: String = "active",
    val password: Password = Password(),
    val providers: List<Provider> = emptyList(),
    val emailVerified: Boolean = false,
    val lockedUntil: String? = null,
    val lastSignInAt: String? = null,
    val bounced: Bounced? = null,
    val canSend: CanSend = CanSend(),
    val summary: Summary = Summary(),
    val ttlMinutes: Int = 120,
) {
    @Serializable data class Password(val set: Boolean = false, val updatedAt: String? = null)
    @Serializable data class Provider(val provider: String = "", val label: String = "", val email: String? = null)
    @Serializable data class Bounced(val reason: String = "", val at: String = "")
    @Serializable data class CanSend(val ok: Boolean = false, val reason: String? = null)
    /** tone: ok | warn | danger */
    @Serializable data class Summary(val tone: String = "ok", val text: String = "")
}

@Serializable
data class PasswordResetBody(val idempotencyKey: String)

@Serializable
data class PasswordResetResult(val help: SignInHelp, val sent: Sent) {
    @Serializable data class Sent(val to: String = "", val expiresAt: String = "", val ttlMinutes: Int = 0)
}

// endregion
