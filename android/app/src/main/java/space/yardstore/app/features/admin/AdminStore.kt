package space.yardstore.app.features.admin

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.core.content.edit
import space.yardstore.app.core.Config
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.CookieNames.ADMIN_COOKIES
import space.yardstore.app.core.networking.HTTPMethod
import space.yardstore.app.core.networking.MultipartPart
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.ToastCenter
import space.yardstore.app.features.auth.AuthPkce
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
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

/**
 * The queue counts Admin Home last read, for the tab bar's badges. Each is null when the role can't
 * read that queue (or its source failed). Memory only.
 */
data class AdminQueueSnapshot(
    val payoutsWaiting: Int? = null,
    val brandsWaiting: Int? = null,
    val supportUnread: Int? = null,
    val deliveryProblems: Int? = null,
    val claimedNotLive: Int? = null,
)

/** Thrown by [AdminStore.call] when the admin session is gone (401): Admin has closed. */
class AdminSignedOut : Exception(AdminHandoff.SIGNED_OUT)

/** Nothing about Admin is kept on the phone: clears the "known admin" flags an earlier build saved. */
class AdminPrefs(private val prefsProvider: () -> SharedPreferences? = { Config.preferences }) {
    fun clearLegacy() {
        val prefs = prefsProvider() ?: return
        val stale = prefs.all.keys.filter { it.startsWith(KEY) }
        if (stale.isNotEmpty()) prefs.edit { stale.forEach { remove(it) } }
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
 * - [open] shows admin mode, or starts the website sign-in first (there is no sign-in screen in the
 *   app); [close] goes back to Studio / shopping.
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
    var showing: Boolean by mutableStateOf(false)
        private set

    /** A short message for whoever is looking at the app: [AdminOverlay] shows it as a toast. */
    data class Notice(val message: String, val isError: Boolean = false)

    var notice: Notice? by mutableStateOf(null)
        private set

    fun noticeShown() {
        notice = null
    }

    internal fun p(path: String): String = baseOverride?.let { it.trimEnd('/') + path } ?: path

    // region Visit state (memory only, never saved: cleared when a visit starts and when it ends)

    /** Home's last counts: the tab bar's badges. */
    var queues: AdminQueueSnapshot? by mutableStateOf(null)
        internal set

    /** The hero cards closed during this visit (by id). Closing one shows no other card (Studio's rule). */
    var dismissedCards: Set<String> by mutableStateOf(emptySet())
        private set

    fun dismissCard(id: String) {
        dismissedCards = dismissedCards + id
    }

    /**
     * Bumped after an approve, reject, review, reply or status change: Home reloads in full when it is
     * on top again, and meanwhile reads only the counts behind the bar's badges.
     */
    var dataVersion: Int by mutableIntStateOf(0)
        private set

    fun bumpData() {
        dataVersion++
    }

    /** One per opening of Admin: the shell (selected tab, every tab's stack) is rebuilt for each visit. */
    var visit: Int by mutableIntStateOf(0)
        private set

    /**
     * How far each support thread was marked read this visit (thread id → last seq sent), so the
     * thread's 15 s poll sends nothing when nothing new came in.
     */
    internal val supportReadUpTo: MutableMap<String, Int> = mutableMapOf()

    /** Forgets this visit's counts, closed cards and read marks (Admin left the screen, or the session ended). */
    fun endVisit() {
        queues = null
        dismissedCards = emptySet()
        supportReadUpTo.clear()
    }

    private fun startVisit() {
        endVisit()
        visit++
    }

    // endregion

    val pages: List<AdminPage> get() = AdminRules.pages(profile)
    fun can(page: AdminPage): Boolean = page in pages

    init {
        runCatching { prefs.clearLegacy() }
        // Shopper sign-out signs Admin out too, while the admin cookie still works (time-boxed by
        // SessionStore; the cookie is deleted locally either way).
        session.addBeforeSignOutListener { shopperSignedOut() }
    }

    /** The shopper last seen by [sessionChanged] (null: none yet, or signed out). */
    private var lastShopperId: String? = null

    /** Where the website sign-in stands. */
    enum class WebSignIn {
        Idle,
        /** The Custom Tab is open at Yard's sign-in page; waiting for the https callback (App Link). */
        Waiting,
        /** Exchanging the code for the admin session. */
        Exchanging,
    }

    var webSignIn: WebSignIn by mutableStateOf(WebSignIn.Idle)
        private set

    /** Counts admin sessions, so a 401 that belongs to an earlier one (or to a sign-out under way) ends nothing. */
    private var sessionNumber = 0

    /** The server has accepted the session since Admin last opened. */
    private var confirmed = false

    /** The sign-in page should open now. Taken by [AdminOverlay], which has a context to open it with. */
    var startRequested: Boolean by mutableStateOf(false)
        private set

    /** The PKCE verifier of the sign-in in flight: in memory only, dropped after one use. */
    private var pendingVerifier: String? = null

    /** The site the start link is built on and the callback must come back from (tests: the mock server). */
    private val startBase get() = baseOverride?.toHttpUrlOrNull() ?: Config.baseHttpUrl

    /** Re-reads the admin half of GET /api/session. */
    suspend fun refresh() {
        try {
            val s: AdminSessionSnapshot = api.get(p("/api/session"))
            profile = s.admin
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /**
     * yard://admin (or "Sign in to Yard Admin" after the shopper sign-in refused a team account):
     * straight in with a live admin session, else Yard's own sign-in page opens at once in the
     * private browser window (the owner's decision: no screen in between). One at a time: nothing
     * happens while a sign-in is running.
     */
    fun open() {
        if (profile != null) {
            startVisit()
            confirmed = false
            showing = true
            return
        }
        if (startRequested || webSignIn != WebSignIn.Idle) return
        startRequested = true
    }

    /**
     * A new website sign-in: a fresh verifier (replacing any earlier one) and the app-start URL to
     * open in a Custom Tab.
     */
    fun beginWebSignIn(): String {
        startRequested = false
        val verifier = AuthPkce.newVerifier()
        pendingVerifier = verifier
        webSignIn = WebSignIn.Waiting
        return AdminHandoff.startUrl(AuthPkce.challenge(verifier), startBase)
    }

    /**
     * Back in Yard and no callback: the page was closed, or (not [left]) it never took Yard's place
     * on screen, which isn't worth a word. The verifier stays: a callback that still arrives (the page
     * left open) finishes as usual.
     */
    fun webSignInUnfinished(left: Boolean) {
        if (webSignIn != WebSignIn.Waiting) return
        webSignIn = WebSignIn.Idle
        if (left) notice = Notice(AdminHandoff.UNFINISHED)
    }

    /**
     * Android ended Yard while the sign-in page was open: the verifier went with it, so that sign-in
     * can't finish any more.
     */
    fun webSignInLost() {
        if (webSignIn == WebSignIn.Idle && !startRequested && !hasPendingSignIn && !showing && notice == null) notice = Notice(AdminHandoff.UNFINISHED)
    }

    /** Nothing on this phone could open the sign-in page. */
    fun webSignInCouldNotOpen() {
        cancelWebSignIn()
        notice = Notice(AdminHandoff.NO_BROWSER, isError = true)
    }

    /** Android doesn't hand the site's links to Yard: the sign-in could never come back, so it doesn't start. */
    fun webSignInNotLinked() {
        cancelWebSignIn()
        notice = Notice(AdminHandoff.notLinked(signInHost), isError = true)
    }

    /** The website the sign-in opens. */
    val signInHost: String get() = startBase.host

    /** Forgets the sign-in in flight. */
    private fun cancelWebSignIn() {
        pendingVerifier = null
        startRequested = false
        webSignIn = WebSignIn.Idle
    }

    private fun webSignInFailed(message: String) {
        webSignIn = WebSignIn.Idle
        notice = Notice(message, isError = true)
    }

    /**
     * `https://<site>/app/admin/complete…` came back: the verified App Link the Custom Tab hands to
     * the app (only this app can receive it; the retired `yard://admin/complete` never parses).
     * Ignored when no sign-in is waiting. A link without a code (a refusal) shows the app's own words
     * and leaves the verifier unspent: a forged refusal
     * can't cancel a real sign-in still open in the tab. Only a code spends the verifier (once),
     * then is exchanged; on success Admin opens.
     */
    suspend fun completeWebSignIn(url: String) {
        val callback = AdminHandoffCallback.parse(url, startBase) ?: return
        val verifier = pendingVerifier ?: return
        if (!callback.isSuccess) {
            webSignInFailed(callback.failureMessage)
            return
        }
        pendingVerifier = null
        webSignIn = WebSignIn.Exchanging
        try {
            val r: AdminExchangeResult = api.post(p(AdminHandoff.EXCHANGE_PATH), AdminExchangeBody(callback.code.orEmpty(), verifier))
            if (signedOutMeanwhile()) return
            if (r.profile == null) refresh() else profile = r.profile
            if (profile == null) {
                webSignInFailed(AdminHandoff.FALLBACK)
                return
            }
            webSignIn = WebSignIn.Idle
            didSignIn(profile)
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            if (signedOutMeanwhile()) return
            webSignInFailed(
                if (e.status == 400 || e.code == "invalid_code") AdminHandoff.failureMessage("expired")
                else e.message.ifEmpty { AdminHandoff.FALLBACK },
            )
        } catch (e: Exception) {
            if (signedOutMeanwhile()) return
            webSignInFailed(APIError.messageFor(APIError.network(e)))
        }
    }

    /** The shopper signed out while the code was exchanged: so does Admin, even if the exchange failed (it can have opened a session first). */
    private suspend fun signedOutMeanwhile(): Boolean {
        if (webSignIn == WebSignIn.Exchanging) return false
        signOut()
        return true
    }

    /** Back to Studio / shopping. The visit's counts and closed cards go once Admin has left the screen ([endVisit]). */
    fun close() {
        showing = false
    }

    /** Signed in (password + code) and the server confirmed an admin account: show admin mode. */
    fun didSignIn(p: AdminProfile?) {
        sessionNumber++
        confirmed = true
        profile = p
        if (p != null) startVisit()
        showing = p != null
    }

    /** True while a sign-in is waiting for its callback link (tests). */
    internal val hasPendingSignIn: Boolean get() = pendingVerifier != null

    /**
     * Who is signed in as a shopper changed. When a shopper's session ended (signed out here, or
     * elsewhere), Admin signs out too. A shopper signing in never loads an admin profile: Admin
     * only opens through its own sign-in.
     */
    suspend fun sessionChanged() {
        val now = session.shopper?.id
        val was = lastShopperId
        lastShopperId = now
        if (was != null && now == null && (profile != null || api.hasCookie(ADMIN_COOKIES))) {
            val wasShowing = showing
            shopperSignedOut()
            if (wasShowing) notice = Notice(AdminHandoff.SIGNED_OUT)
        }
    }

    /** The shopper signed out: sign out of Admin (server and locally) and close it. */
    suspend fun shopperSignedOut() {
        cancelWebSignIn()
        signOut()
    }

    // region Auth

    /** POST /api/auth/reauth?as=admin { code } — re-confirms the admin session for sensitive actions. */
    suspend fun reauth(code: String) {
        api.send(HTTPMethod.POST, p("/api/auth/reauth"), AdminReauthBody(code), query = listOf("as" to "admin"))
    }

    /**
     * POST /api/auth/sign-out?actor=admin (keeps the shopper and brand sessions). Always signs out
     * locally, even when the server can't be reached or the call is cancelled: deletes the admin
     * cookie (only that one) and forgets the profile.
     */
    suspend fun signOut() {
        // From here on a 401 is this sign-out, not a session that ended by itself.
        sessionNumber++
        try {
            api.send(HTTPMethod.POST, p("/api/auth/sign-out"), query = listOf("actor" to "admin"))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        } finally {
            sessionEnded()
        }
    }

    /** The admin session is over: delete its cookie locally and forget the profile. */
    private fun sessionEnded() {
        sessionNumber++
        api.deleteCookies(ADMIN_COOKIES)
        profile = null
        showing = false
        endVisit()
    }

    // endregion

    /**
     * Runs an admin request. A 401 means the admin session is gone: forget it, close Admin and say so,
     * or, when it had already ended before Admin opened, go to the sign-in page as if there were none.
     */
    suspend fun <T> call(block: suspend (api: APIClient) -> T): T {
        val number = sessionNumber
        try {
            val answer = block(api)
            if (number == sessionNumber) confirmed = true
            return answer
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            if (e.isUnauthorized) {
                if (number == sessionNumber) {
                    val wasShowing = showing
                    sessionEnded()
                    if (wasShowing && confirmed) notice = Notice(AdminHandoff.SIGNED_OUT) else if (wasShowing) open()
                }
                throw AdminSignedOut()
            }
            throw e
        }
    }
}

/**
 * The key of an admin screen's ViewModel, scoped to the signed-in admin: after a sign-out (or a
 * different admin signing in) the screen gets a new model instead of the last admin's data.
 */
fun adminModelKey(base: String, admin: AdminStore): String = "$base@${admin.profile?.id ?: "signed-out"}"

val LocalAdminStore = staticCompositionLocalOf<AdminStore> { error("AdminStore not provided (wrap in RootView or a preview)") }

/** An error's message for the person (network errors wrapped like the rest of the app). */
internal fun adminMessage(e: Throwable): String = when (e) {
    is AdminSignedOut -> e.message.orEmpty()
    is APIError -> APIError.messageFor(e)
    else -> APIError.messageFor(APIError.network(e))
}

/** An admin action's failure as a toast; nothing when Admin just closed (its own toast already says why). */
internal fun ToastCenter.showAdminError(e: Throwable) {
    if (e !is AdminSignedOut) show(adminMessage(e), Toast.Style.Error)
}

// region API

/** An id as one path segment (`/` encoded too). */
private fun enc(id: String) = Config.encodePathSegment(id)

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
        .also { bumpData() }
suspend fun AdminStore.rejectPayout(id: String, reason: String): AdminPayout =
    call { it.post<AdminPayoutEnvelope>(p("/api/admin/finance/payouts/${enc(id)}/reject"), PayoutRejectBody(reason.trim())).payout }
        .also { bumpData() }

suspend fun AdminStore.onboardings(): AdminOnboardings = call { it.get(p("/api/admin/catalog/onboardings"), listOf("limit" to "100")) }
suspend fun AdminStore.reviewOnboarding(id: String, approve: Boolean, note: String?) {
    call { it.send(HTTPMethod.POST, p("/api/admin/catalog/onboardings/${enc(id)}/review"), OnboardingReviewBody(if (approve) "approve" else "reject", note?.trim()?.ifEmpty { null })) }
    bumpData()
}

suspend fun AdminStore.supportCases(filter: String = "open"): SupportList = call { it.get(p("/api/admin/support"), listOf("filter" to filter)) }
suspend fun AdminStore.supportCase(id: String): SupportCase = call { it.get<SupportCaseEnvelope>(p("/api/admin/support/${enc(id)}")).case }
suspend fun AdminStore.supportThread(id: String): space.yardstore.app.features.studio.StudioThread =
    call { it.get(p("/api/admin/support/${enc(id)}/messages"), listOf("limit" to "50")) }
suspend fun AdminStore.supportReply(id: String, text: String, clientId: String = UUID.randomUUID().toString()) {
    call { it.send(HTTPMethod.POST, p("/api/admin/support/${enc(id)}/messages"), SupportSendBody(clientId, text)) }
    bumpData()
}
/**
 * Marks support thread [id] read up to [upToSeq], only when that moves its read point (the thread's
 * 15 s poll usually finds nothing new, and then sends nothing). The Support badge is then read again
 * from the queue counts alone: Home is not reloaded for a read.
 */
suspend fun AdminStore.supportRead(id: String, upToSeq: Int) {
    if (upToSeq <= (supportReadUpTo[id] ?: 0)) return
    call { it.send(HTTPMethod.POST, p("/api/admin/support/${enc(id)}/read"), space.yardstore.app.features.studio.StudioReadBody(upToSeq)) }
    supportReadUpTo[id] = upToSeq
    refreshSupportBadge()
}

/**
 * The unread support count behind the Support badge, again from GET /api/admin/queues/counts (one
 * light request). Only once Home has counts to update and when the role has Support; a failure keeps
 * the last count.
 */
internal suspend fun AdminStore.refreshSupportBadge() {
    if (queues == null || AdminPage.Support !in pages) return
    val counts = try {
        queueCounts()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        return
    }
    queues = queues?.copy(supportUnread = counts.support ?: return)
}
suspend fun AdminStore.setSupportStatus(id: String, resolved: Boolean): SupportCase =
    call { it.patch<SupportCaseEnvelope>(p("/api/admin/support/${enc(id)}"), SupportPatchBody(if (resolved) "resolved" else "open")).case }
        .also { bumpData() }

suspend fun AdminStore.users(q: String): AdminUsersPage = call { it.get(p("/api/admin/users"), listOf("q" to q.trim(), "limit" to "50")) }
suspend fun AdminStore.signInHelp(id: String): SignInHelp = call { it.get(p("/api/admin/users/${enc(id)}/sign-in")) }
suspend fun AdminStore.sendPasswordReset(id: String, key: String): PasswordResetResult =
    call { it.post(p("/api/admin/users/${enc(id)}/password-reset"), PasswordResetBody(key)) }

// endregion
