package space.yardstore.app.features.admin

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.core.content.edit
import space.yardstore.app.core.Config
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod
import space.yardstore.app.core.networking.MultipartPart
import space.yardstore.app.core.stores.SessionStore
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException

/** The admin pages the app has, in the order Admin Home lists them. */
enum class AdminPage(val title: String) {
    Onboard("Onboard a brand"),
    FoundingBrands("Founding brands"),
    Payouts("Payouts"),
    BrandReview("Brand review"),
    Support("Support"),
    Users("Users"),
}

/**
 * The pure decisions behind admin mode (unit-tested). The server still enforces every permission;
 * these only hide pages an admin's role can't use (src/lib/permissions.ts).
 */
object AdminRules {
    /** Roles that see Admin › Finance (ADMIN_FINANCE_ROLES): payouts are gated by role, not by permission. */
    private val financeRoles = setOf("owner", "finance")

    fun canFinance(role: String?): Boolean = role in financeRoles

    /** The pages [profile] may open, in Home's order. */
    fun pages(profile: AdminProfile?): List<AdminPage> {
        if (profile == null) return emptyList()
        val p = profile.permissions.toSet()
        return AdminPage.entries.filter { page ->
            when (page) {
                AdminPage.Onboard, AdminPage.FoundingBrands -> "brands.founding" in p
                AdminPage.Payouts -> canFinance(profile.role)
                AdminPage.BrandReview -> "brands.restrict" in p
                AdminPage.Support -> "support.manage" in p
                // Search is abuse.view; the diagnosis and the reset email are support.manage.
                AdminPage.Users -> "abuse.view" in p && "support.manage" in p
            }
        }
    }

    /** "Create from website" also needs catalog.propose (the import sends Suggestions from Yard). */
    fun canScanWebsite(profile: AdminProfile?): Boolean =
        profile != null && "brands.founding" in profile.permissions && "catalog.propose" in profile.permissions

    /** Whether the Admin switch shows for this account on this device. */
    fun showsSwitch(liveProfile: AdminProfile?, serverAdminRole: String?, rememberedAdmin: Boolean): Boolean =
        liveProfile != null || !serverAdminRole.isNullOrBlank() || rememberedAdmin

    /** A typed authenticator code: six digits, spaces ignored; null when it isn't one. */
    fun totp(text: String): String? = text.filter { !it.isWhitespace() }.takeIf { it.length == 6 && it.all(Char::isDigit) }

    /** Role words for the header ("Trust & safety"). */
    fun roleLabel(role: String): String = when (role) {
        "owner" -> "Owner"
        "finance" -> "Finance"
        "trust_safety" -> "Trust & safety"
        "support" -> "Support"
        "ads_ops" -> "Ads operations"
        "engineering" -> "Engineering"
        else -> role.replace('_', ' ').replaceFirstChar { it.uppercase() }
    }

    /** A request key the founding and claim-link endpoints accept (8–80 of A-Z a-z 0-9 _ -). */
    fun idempotencyKey(): String = "app-" + UUID.randomUUID().toString()
}

/** Thrown by [AdminStore.call] when the admin session is gone (401): the switch asks to sign in again. */
class AdminSignedOut : Exception("Your admin session ended. Sign in again.")

/** Local memory: accounts that signed in as admin on this device (SharedPreferences `yard`). */
class AdminPrefs(private val prefsProvider: () -> SharedPreferences? = { Config.preferences }) {
    private val memory = mutableSetOf<String>()
    fun isKnown(userId: String): Boolean = userId in memory || prefsProvider()?.getBoolean(KEY + userId, false) == true
    fun remember(userId: String) {
        memory += userId
        prefsProvider()?.edit { putBoolean(KEY + userId, true) }
    }
    companion object { const val KEY = "yard.admin.known." }
}

/**
 * Admin mode: the admin session (`yard_a`, password + authenticator code), whether admin mode is
 * showing, and every admin API call. App-scoped (`AppContainer.admin`), Compose state; read it with
 * `LocalAdminStore.current`.
 *
 * - [refresh] reads the `admin` profile from GET /api/session (null: no admin session).
 * - [call] runs an admin request; a 401 drops the profile and throws [AdminSignedOut].
 * - [open] shows admin mode (or the sign-in sheet first), [close] goes back to Studio / shopping.
 */
class AdminStore(
    internal val api: APIClient,
    private val session: SessionStore,
    private val prefs: AdminPrefs = AdminPrefs(),
    /** Tests only: prefix paths with a mock server's base URL. */
    internal val baseOverride: String? = null,
) {
    var profile: AdminProfile? by mutableStateOf(null)
        private set
    /** `shopper.adminRole` from GET /api/session, when the server sends it. */
    var serverAdminRole: String? by mutableStateOf(null)
        private set
    var showing: Boolean by mutableStateOf(false)
        private set
    /** The Admin sign-in sheet is showing. */
    var showsSignIn: Boolean by mutableStateOf(false)
    private var revision by mutableStateOf(0)

    internal fun p(path: String): String = baseOverride?.let { it.trimEnd('/') + path } ?: path

    val pages: List<AdminPage> get() = AdminRules.pages(profile)
    fun can(page: AdminPage): Boolean = page in pages

    /** Whether this signed-in account sees the Admin switch on this device. */
    val showsSwitch: Boolean
        get() {
            revision
            val id = session.shopper?.id ?: return false
            return AdminRules.showsSwitch(profile, serverAdminRole, prefs.isKnown(id))
        }

    /** The email the sign-in sheet starts with (the shopper's). */
    val email: String get() = session.shopper?.email.orEmpty()

    /** Re-reads the admin half of GET /api/session. */
    suspend fun refresh() {
        try {
            val s: AdminSessionSnapshot = api.get(p("/api/session"))
            profile = s.admin
            serverAdminRole = s.shopper?.adminRole
            if (s.admin != null) session.shopper?.id?.let { prefs.remember(it); revision += 1 }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /** The switch's "Admin": straight in with a live session, else the sign-in sheet. */
    fun open() {
        if (profile != null) showing = true else showsSignIn = true
    }

    fun close() {
        showing = false
    }

    /** Signed in (password + code): keep the profile, remember this account is an admin, show admin mode. */
    fun didSignIn(p: AdminProfile?) {
        profile = p
        session.shopper?.id?.let { prefs.remember(it) }
        revision += 1
        showsSignIn = false
        showing = p != null
    }

    /** Signed out of the shopper account: admin mode closes and forgets the profile. */
    fun sessionChanged() {
        if (session.shopper == null) {
            profile = null
            serverAdminRole = null
            showing = false
            showsSignIn = false
        }
    }

    // region Auth

    suspend fun signIn(email: String, password: String): AdminSignInResult =
        api.post(p("/api/auth/sign-in"), AdminSignInBody(email.trim(), password))

    suspend fun verify(challenge: String, code: String): AdminSignInResult =
        api.post(p("/api/auth/mfa/verify"), AdminMfaBody(challenge, code))

    /** POST /api/auth/reauth?as=admin { code } — re-confirms the admin session for sensitive actions. */
    suspend fun reauth(code: String) {
        api.send(HTTPMethod.POST, p("/api/auth/reauth"), AdminReauthBody(code), query = listOf("as" to "admin"))
    }

    /** POST /api/auth/sign-out?actor=admin (keeps the shopper and brand sessions). */
    suspend fun signOut() {
        try {
            api.send(HTTPMethod.POST, p("/api/auth/sign-out"), query = listOf("actor" to "admin"))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
        profile = null
        showing = false
    }

    // endregion

    /** Runs an admin request. A 401 means the admin session is gone: forget it and ask to sign in. */
    suspend fun <T> call(block: suspend (api: APIClient) -> T): T {
        try {
            return block(api)
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            if (e.isUnauthorized) {
                profile = null
                showing = false
                showsSignIn = true
                throw AdminSignedOut()
            }
            throw e
        }
    }
}

val LocalAdminStore = staticCompositionLocalOf<AdminStore> { error("AdminStore not provided (wrap in RootView or a preview)") }

/** An error's message for the person (network errors wrapped like the rest of the app). */
internal fun adminMessage(e: Throwable): String = when (e) {
    is AdminSignedOut -> e.message.orEmpty()
    is APIError -> APIError.messageFor(e)
    else -> APIError.messageFor(APIError.network(e))
}

// region API

private fun enc(id: String) = Config.encodePath(id)

suspend fun AdminStore.queueCounts(): AdminQueueCounts = call { it.get(p("/api/admin/queues/counts")) }
suspend fun AdminStore.overview(): AdminOverview = call { it.get(p("/api/admin/overview")) }
suspend fun AdminStore.financeOverview(): AdminFinanceOverview = call { it.get(p("/api/admin/finance/overview")) }

suspend fun AdminStore.foundingBrands(cursor: String? = null): FoundingBrandsPage =
    call { it.get(p("/api/admin/founding-brands"), listOf("cursor" to cursor, "limit" to "50")) }
suspend fun AdminStore.foundingBrand(id: String): FoundingBrand =
    call { it.get<FoundingBrandEnvelope>(p("/api/admin/founding-brands/${enc(id)}")).brand }
suspend fun AdminStore.createFoundingBrand(body: FoundingCreateBody): FoundingBrand =
    call { it.post<FoundingBrandEnvelope>(p("/api/admin/founding-brands"), body).brand }
suspend fun AdminStore.patchFoundingMedia(id: String, body: FoundingMediaPatch): FoundingBrand =
    call { it.patch<FoundingBrandEnvelope>(p("/api/admin/founding-brands/${enc(id)}"), body).brand }
suspend fun AdminStore.handleStatus(handle: String): HandleStatus =
    call { it.get(p("/api/admin/founding-brands/handle"), listOf("handle" to handle)) }
suspend fun AdminStore.issueClaimLink(id: String, email: String, key: String): ClaimLinkResult =
    call { it.post(p("/api/admin/founding-brands/${enc(id)}/claim-link"), ClaimLinkBody(email.trim(), key)) }

/** A logo or banner for founding brand [brandId]: POST /api/uploads?as=admin&purpose=storefront_cover&brandId= */
suspend fun AdminStore.uploadBrandImage(brandId: String, jpeg: ByteArray): AdminUploadResult.Media =
    call {
        it.upload<AdminUploadResult>(
            p("/api/uploads"),
            listOf(MultipartPart.File("file", "image.jpg", "image/jpeg", jpeg)),
            query = listOf("purpose" to "storefront_cover", "as" to "admin", "brandId" to brandId),
        ).media
    }

suspend fun AdminStore.startWebsiteScan(url: String): WebsiteScan =
    call { it.post(p("/api/admin/founding-brands/from-website"), WebsiteScanBody(url.trim())) }
suspend fun AdminStore.websiteScan(id: String): WebsiteScan =
    call { it.get(p("/api/admin/founding-brands/from-website/${enc(id)}")) }
suspend fun AdminStore.createFromWebsite(id: String, body: WebsiteCreateBody): WebsiteScan =
    call { it.post(p("/api/admin/founding-brands/from-website/${enc(id)}/create"), body) }

/** Payouts across brands, newest first; [statuses] empty = all. */
suspend fun AdminStore.payouts(statuses: List<String>, before: String? = null): AdminPayoutsPage =
    call { it.get(p("/api/admin/finance/payouts"), statuses.map { s -> "status" to s } + listOf("limit" to "100", "before" to before)) }
suspend fun AdminStore.payout(id: String): AdminPayoutDetail = call { it.get(p("/api/admin/finance/payouts/${enc(id)}")) }
suspend fun AdminStore.approvePayout(id: String, note: String?): AdminPayout =
    call { it.post<AdminPayoutEnvelope>(p("/api/admin/finance/payouts/${enc(id)}/approve"), PayoutApproveBody(note?.trim()?.ifEmpty { null })).payout }
suspend fun AdminStore.rejectPayout(id: String, reason: String): AdminPayout =
    call { it.post<AdminPayoutEnvelope>(p("/api/admin/finance/payouts/${enc(id)}/reject"), PayoutRejectBody(reason.trim())).payout }

suspend fun AdminStore.onboardings(): AdminOnboardings = call { it.get(p("/api/admin/catalog/onboardings"), listOf("limit" to "100")) }
suspend fun AdminStore.reviewOnboarding(id: String, approve: Boolean, note: String?) {
    call { it.send(HTTPMethod.POST, p("/api/admin/catalog/onboardings/${enc(id)}/review"), OnboardingReviewBody(if (approve) "approve" else "reject", note?.trim()?.ifEmpty { null })) }
}

suspend fun AdminStore.supportCases(filter: String = "open"): SupportList = call { it.get(p("/api/admin/support"), listOf("filter" to filter)) }
suspend fun AdminStore.supportCase(id: String): SupportCase = call { it.get<SupportCaseEnvelope>(p("/api/admin/support/${enc(id)}")).case }
suspend fun AdminStore.supportThread(id: String): space.yardstore.app.features.studio.StudioThread =
    call { it.get(p("/api/admin/support/${enc(id)}/messages"), listOf("limit" to "50")) }
suspend fun AdminStore.supportReply(id: String, text: String, clientId: String = UUID.randomUUID().toString()) {
    call { it.send(HTTPMethod.POST, p("/api/admin/support/${enc(id)}/messages"), SupportSendBody(clientId, text)) }
}
suspend fun AdminStore.supportRead(id: String, upToSeq: Int) {
    call { it.send(HTTPMethod.POST, p("/api/admin/support/${enc(id)}/read"), space.yardstore.app.features.studio.StudioReadBody(upToSeq)) }
}
suspend fun AdminStore.setSupportStatus(id: String, resolved: Boolean): SupportCase =
    call { it.patch<SupportCaseEnvelope>(p("/api/admin/support/${enc(id)}"), SupportPatchBody(if (resolved) "resolved" else "open")).case }

suspend fun AdminStore.users(q: String): AdminUsersPage = call { it.get(p("/api/admin/users"), listOf("q" to q.trim(), "limit" to "50")) }
suspend fun AdminStore.signInHelp(id: String): SignInHelp = call { it.get(p("/api/admin/users/${enc(id)}/sign-in")) }
suspend fun AdminStore.sendPasswordReset(id: String, key: String): PasswordResetResult =
    call { it.post(p("/api/admin/users/${enc(id)}/password-reset"), PasswordResetBody(key)) }

// endregion
