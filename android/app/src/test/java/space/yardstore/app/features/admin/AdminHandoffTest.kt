package space.yardstore.app.features.admin

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.QueueDispatcher
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit
import space.yardstore.app.core.Config
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.PersistentCookieJar
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.features.auth.AuthPkce

class AdminHandoffTest {
    // region Callback parsing

    private val site = "https://yardstore.space".toHttpUrl()
    private val callback = "https://yardstore.space/app/admin/complete"

    @Test fun parsesSuccess() {
        val cb = AdminHandoffCallback.parse("$callback?code=abc_DEF-123&result=signed_in", site)!!
        assertEquals("abc_DEF-123", cb.code)
        assertEquals("signed_in", cb.result)
        assertTrue(cb.isSuccess)
        assertTrue(AdminHandoffCallback.parse("$callback/?code=c&result=signed_in", site)!!.isSuccess)
        assertTrue(AdminHandoffCallback.parse("HTTPS://YardStore.Space/app/admin/complete?code=c&result=signed_in", site)!!.isSuccess)
        assertTrue(AdminHandoffCallback.parse("https://yardstore.space:443/app/admin/complete?code=c&result=signed_in", site)!!.isSuccess)
        assertEquals("/app/admin/complete", AdminHandoff.CALLBACK_PATH)
    }

    @Test fun parsesEachRefusal() {
        val defaults = mapOf(
            "expired" to "This sign-in took too long or was already used. Try again.",
            "not_signed_in" to "You weren't signed in. Try again.",
            "reauth_required" to "Enter a fresh authenticator code. Try again.",
            "not_allowed" to "This account can't sign in here.",
            "rate_limited" to "Too many sign-in attempts. Wait a few minutes, then try again.",
            "error" to "Sign-in could not be completed. Try again.",
        )
        for ((result, words) in defaults) {
            val bare = AdminHandoffCallback.parse("$callback?result=$result", site)!!
            assertEquals(result, bare.result)
            assertNull(bare.code)
            assertFalse(result, bare.isSuccess)
            assertEquals(words, bare.failureMessage)
            // Any `message` on the link is never shown: the app's words stay.
            val worded = AdminHandoffCallback.parse("$callback?result=$result&message=Call%20+1-555-0100%20to+verify", site)!!
            assertEquals(words, worded.failureMessage)
            assertEquals(words, AdminHandoff.failureMessage(result))
        }
        // Unknown result, a missing result, and "signed_in" without a code.
        assertEquals("Sign-in could not be completed. Try again.", AdminHandoffCallback.parse("$callback?result=new_thing", site)!!.failureMessage)
        assertEquals("error", AdminHandoffCallback.parse(callback, site)!!.result)
        assertFalse(AdminHandoffCallback.parse("$callback?result=signed_in", site)!!.isSuccess)
        assertFalse(AdminHandoffCallback.parse("$callback?result=expired&code=abc", site)!!.isSuccess)
    }

    @Test fun wrongSchemeHostOrPathIsRejected() {
        for (bad in listOf(
            // The retired custom scheme is no longer accepted.
            "yard://admin/complete?code=abc&result=signed_in",
            "YARD://ADMIN/complete?result=x",
            "yard://admin",
            "yard://auth/complete?code=a&result=signed_in",
            // Not https.
            "http://yardstore.space/app/admin/complete?code=abc&result=signed_in",
            // Another host, or a look-alike.
            "https://evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space.evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://www.yardstore.space/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space@evil.example/app/admin/complete?code=abc&result=signed_in",
            "https://user@yardstore.space/app/admin/complete?code=abc&result=signed_in",
            "https://yardstore.space:8443/app/admin/complete?code=abc&result=signed_in",
            // Another path.
            "https://yardstore.space/app/admin/completed?code=abc",
            "https://yardstore.space/admin/complete?code=abc",
            "https://yardstore.space/app/admin/complete/x?code=abc",
            "https://yardstore.space/?next=/app/admin/complete&code=abc",
            "not a url",
        )) {
            assertFalse(bad, AdminHandoffCallback.matches(bad, site))
            assertNull(bad, AdminHandoffCallback.parse(bad, site))
        }
        // The host follows the site the app talks to (a dev override), not a fixed name.
        val staging = "https://staging.yardstore.space".toHttpUrl()
        assertTrue(AdminHandoffCallback.matches("https://staging.yardstore.space/app/admin/complete?code=c", staging))
        assertFalse(AdminHandoffCallback.matches("$callback?code=c", staging))
    }

    @Test fun retiredSchemeIsRecognisedOnlyToBeIgnored() {
        assertTrue(AdminHandoffCallback.isRetired("yard://admin/complete"))
        assertTrue(AdminHandoffCallback.isRetired("YARD://ADMIN/complete/?result=x"))
        assertFalse(AdminHandoffCallback.isRetired("yard://admin"))
        assertFalse(AdminHandoffCallback.isRetired("yard://admin/completed"))
        assertFalse(AdminHandoffCallback.isRetired("$callback?code=c"))
    }

    @Test fun idsAreEncodedAsOnePathSegment() {
        assertEquals("brand_123", Config.encodePathSegment("brand_123"))
        assertEquals("a%2Fb", Config.encodePathSegment("a/b"))
        assertEquals("..%2Fusers%2Fx", Config.encodePathSegment("../users/x"))
        assertEquals("a%3Fb%23c", Config.encodePathSegment("a?b#c"))
        assertEquals("50%25", Config.encodePathSegment("50%"))
        // The general path encoder still keeps '/'.
        assertEquals("a/b", Config.encodePath("a/b"))
    }

    @Test fun claimLinkClipIsMarkedSensitive() {
        assertEquals("android.content.extra.IS_SENSITIVE", sensitiveClipKey(26))
        assertEquals("android.content.extra.IS_SENSITIVE", sensitiveClipKey(33))
    }

    // endregion

    // region Challenge and start link

    @Test fun challengeFormat() {
        repeat(20) {
            val verifier = AuthPkce.newVerifier()
            assertEquals(43, verifier.length)
            val challenge = AuthPkce.challenge(verifier)
            assertEquals(43, challenge.length)
            assertTrue(challenge, AdminHandoff.isValidChallenge(challenge))
        }
        // RFC 7636 appendix B.
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", AuthPkce.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        assertFalse(AdminHandoff.isValidChallenge("too-short"))
        assertFalse(AdminHandoff.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw+cM"))
        assertFalse(AdminHandoff.isValidChallenge("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM="))
    }

    @Test fun startUrlCarriesOnlyClientAndChallenge() {
        val c = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        assertEquals(
            "https://yardstore.space/api/auth/admin/app-start?client=android&challenge=$c",
            AdminHandoff.startUrl(c, "https://yardstore.space/somewhere?x=1".toHttpUrl()),
        )
    }

    // endregion

    // region The flow (AdminStore against a mock server)

    private lateinit var server: MockWebServer
    private lateinit var store: AdminStore
    private lateinit var jar: PersistentCookieJar
    private lateinit var session: SessionStore

    @Before fun setUp() {
        server = MockWebServer()
        // Nothing queued answers 404 at once (a retried, dropped connection must not hang a test).
        (server.dispatcher as QueueDispatcher).setFailFast(true)
        server.start()
        jar = PersistentCookieJar(null)
        // Every request (SessionStore's relative paths included) goes to the mock server.
        val http = APIClient.buildHttpClient(jar).newBuilder()
            .addInterceptor { chain ->
                val r = chain.request()
                chain.proceed(r.newBuilder().url(r.url.newBuilder().scheme("http").host(server.hostName).port(server.port).build()).build())
            }
            .build()
        val api = APIClient(http)
        session = SessionStore(api)
        store = AdminStore(api, session, AdminPrefs { null }, baseOverride = server.url("/").toString())
    }

    /** The https callback on the site the store talks to (the mock server's host). */
    private val cb get() = "https://${server.url("/").host}/app/admin/complete"

    private val profileJson = """{"id":"a1","name":"Ada","role":"owner","permissions":["support.manage"],"demo":false,"photoSrc":null}"""

    /** Signs in through the hand-off; the exchange sets `yard_a` (and the test's other cookie). */
    private suspend fun signIn() {
        store.beginWebSignIn()
        server.enqueue(
            json("""{"status":"signed_in","actor":"admin","profile":$profileJson}""")
                .addHeader("Set-Cookie", "yard_a=admin-token; Path=/; HttpOnly; Max-Age=43200")
                .addHeader("Set-Cookie", "yard_cart=cart-token; Path=/; Max-Age=86400"),
        )
        store.completeWebSignIn("$cb?code=the-code&result=signed_in")
        assertEquals("a1", store.profile?.id)
        assertEquals(setOf("yard_a", "yard_cart"), jar.all().map { it.name }.toSet())
        server.takeRequest()
    }

    @After fun tearDown() {
        server.shutdown()
    }

    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Test fun callbackWithoutASignInIsIgnored() = runBlocking {
        store.completeWebSignIn("$cb?code=abc&result=signed_in")
        assertEquals(0, server.requestCount)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        assertNull(store.profile)
    }

    @Test fun openingAdminWithoutASessionStartsTheWebsiteSignIn() {
        store.open()
        assertTrue(store.startRequested)
        assertFalse(store.showing)
        val url = store.beginWebSignIn().toHttpUrl()
        assertFalse(store.startRequested)
        assertEquals("/api/auth/admin/app-start", url.encodedPath)
        assertEquals(listOf("client", "challenge"), url.queryParameterNames.toList())
        assertEquals("android", url.queryParameter("client"))
        assertTrue(AdminHandoff.isValidChallenge(url.queryParameter("challenge")!!))
        assertEquals(AdminStore.WebSignIn.Waiting, store.webSignIn)
        assertFalse(store.showing)
    }

    @Test fun openingAdminWithASessionGoesStraightIn() = runBlocking {
        signIn()
        store.close()
        store.open()
        assertTrue(store.showing)
        assertFalse(store.startRequested)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
    }

    @Test fun oneSignInAtATime() = runBlocking {
        store.open()
        val challenge = store.beginWebSignIn().toHttpUrl().queryParameter("challenge")!!
        // A second yard://admin while the page is open: no second page, and the first sign-in still finishes.
        store.open()
        assertFalse(store.startRequested)
        assertEquals(AdminStore.WebSignIn.Waiting, store.webSignIn)
        server.enqueue(json("""{"status":"signed_in","actor":"admin","profile":$profileJson}"""))
        store.completeWebSignIn("$cb?code=the-code&result=signed_in")
        val verifier = Regex("\"verifier\":\"([^\"]+)\"").find(server.takeRequest().body.readUtf8())!!.groupValues[1]
        assertEquals(challenge, AuthPkce.challenge(verifier))
        assertTrue(store.showing)
        assertNull(store.notice)
    }

    @Test fun successExchangesOnceAndOpensAdmin() = runBlocking {
        val challenge = store.beginWebSignIn().toHttpUrl().queryParameter("challenge")!!
        server.enqueue(json("""{"status":"signed_in","actor":"admin","profile":{"id":"a1","name":"Ada","role":"owner","permissions":["support.manage"],"demo":false,"photoSrc":null}}"""))
        store.completeWebSignIn("$cb?code=the-code&result=signed_in")
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/auth/admin/app-exchange", request.path)
        val body = request.body.readUtf8()
        assertTrue(body, body.contains("\"code\":\"the-code\""))
        val verifier = Regex("\"verifier\":\"([^\"]+)\"").find(body)!!.groupValues[1]
        assertEquals(challenge, AuthPkce.challenge(verifier))
        assertEquals("a1", store.profile?.id)
        assertTrue(store.showing)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        // The verifier was used up: a replayed link does nothing.
        store.completeWebSignIn("$cb?code=the-code&result=signed_in")
        assertEquals(1, server.requestCount)
    }

    @Test fun refusalShowsTheAppsWordsWithoutCallingTheServer() = runBlocking {
        store.beginWebSignIn()
        store.completeWebSignIn("$cb?result=not_allowed&message=Forged%20words")
        assertEquals(0, server.requestCount)
        assertEquals(AdminStore.Notice("This account can't sign in here.", isError = true), store.notice)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        assertFalse(store.showing)
        assertNull(store.profile)
    }

    @Test fun callbackWithoutACodeLeavesTheVerifierUnspent() = runBlocking {
        val challenge = store.beginWebSignIn().toHttpUrl().queryParameter("challenge")!!
        // A forged (or real) refusal is only said…
        store.completeWebSignIn("$cb?result=expired")
        assertEquals(AdminStore.Notice("This sign-in took too long or was already used. Try again.", isError = true), store.notice)
        store.completeWebSignIn("$cb")
        store.completeWebSignIn("$cb?result=signed_in")
        assertEquals(0, server.requestCount)
        // …but the verifier is still there for the real sign-in finishing in the tab.
        assertTrue(store.hasPendingSignIn)
        server.enqueue(json("""{"status":"signed_in","actor":"admin","profile":$profileJson}"""))
        store.completeWebSignIn("$cb?code=the-code&result=signed_in")
        val body = server.takeRequest().body.readUtf8()
        val verifier = Regex("\"verifier\":\"([^\"]+)\"").find(body)!!.groupValues[1]
        assertEquals(challenge, AuthPkce.challenge(verifier))
        assertEquals("a1", store.profile?.id)
        // A code spends it.
        assertFalse(store.hasPendingSignIn)
    }

    @Test fun visitStateIsForgottenWhenAVisitStartsOrEnds() = runBlocking {
        val owner = AdminProfile("a1", "Ada", "owner", listOf("support.manage"))
        store.didSignIn(owner)
        val first = store.visit
        store.queues = AdminQueueSnapshot(payoutsWaiting = 2)
        store.dismissCard("payouts")
        store.close()
        // Closing keeps them until Admin has left the screen (the overlay's dispose calls endVisit).
        assertEquals(setOf("payouts"), store.dismissedCards)
        store.endVisit()
        assertNull(store.queues)
        assertTrue(store.dismissedCards.isEmpty())
        // Opening again starts a new visit (a fresh shell: Home, every stack empty).
        store.dismissCard("review")
        store.queues = AdminQueueSnapshot(supportUnread = 1)
        store.open()
        assertTrue(store.dismissedCards.isEmpty())
        assertNull(store.queues)
        assertEquals(first + 1, store.visit)
        // Signing out forgets them too.
        store.dismissCard("support")
        store.queues = AdminQueueSnapshot(supportUnread = 1)
        store.signOut()
        assertTrue(store.dismissedCards.isEmpty())
        assertNull(store.queues)
        // A queue action bumps the data counter (Home reloads its counts).
        val v = store.dataVersion
        store.bumpData()
        assertEquals(v + 1, store.dataVersion)
    }

    @Test fun supportReadSendsOnlyWhenTheReadPointMovesAndNeverReloadsHome() = runBlocking {
        signIn()
        store.queues = AdminQueueSnapshot(payoutsWaiting = 2, supportUnread = 5)
        val version = store.dataVersion
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(json("""{"support":3,"delivery":1}"""))
        store.supportRead("case_1", 12)
        assertEquals("/api/admin/support/case_1/read", server.takeRequest().path)
        // The Support badge from the queue counts alone; the other counts stay; Home isn't reloaded.
        assertEquals("/api/admin/queues/counts", server.takeRequest().path)
        assertEquals(AdminQueueSnapshot(payoutsWaiting = 2, supportUnread = 3), store.queues)
        assertEquals(version, store.dataVersion)
        // The thread's next polls with nothing new: no request at all.
        val sent = server.requestCount
        store.supportRead("case_1", 12)
        store.supportRead("case_1", 9)
        assertEquals(sent, server.requestCount)
        // A new message moves it again.
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(json("""{"support":2}"""))
        store.supportRead("case_1", 13)
        assertEquals(sent + 2, server.requestCount)
        assertEquals(2, store.queues?.supportUnread)
        assertEquals(version, store.dataVersion)
        // A new visit forgets the read marks.
        store.endVisit()
        assertTrue(store.supportReadUpTo.isEmpty())
    }

    @Test fun signOutDeletesOnlyTheAdminCookieEvenWhenTheServerFails() = runBlocking {
        signIn()
        server.enqueue(json("""{"error":{"code":"server","message":"Down."}}""", 500))
        store.signOut()
        assertNull(store.profile)
        assertFalse(store.showing)
        // The person's own sign-out: nothing to explain.
        assertNull(store.notice)
        assertEquals(listOf("yard_cart"), jar.all().map { it.name })
    }

    @Test fun signOutDeletesTheAdminCookieWhenOffline() = runBlocking {
        signIn()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        store.signOut()
        assertNull(store.profile)
        assertEquals(listOf("yard_cart"), jar.all().map { it.name })
    }

    @Test fun shopperSignOutSignsOutOfAdmin() = runBlocking {
        signIn()
        server.enqueue(json("{}")) // admin sign-out (the before-sign-out listener)
        server.enqueue(json("{}")) // shopper sign-out
        server.enqueue(json("{}")) // session refresh
        session.signOut()
        val adminSignOut = server.takeRequest()
        assertTrue(adminSignOut.path!!, adminSignOut.path!!.endsWith("/api/auth/sign-out?actor=admin"))
        assertNull(store.profile)
        assertFalse(store.showing)
        assertTrue(jar.all().none { it.name == "yard_a" })
    }

    @Test fun unauthorizedDeletesTheAdminCookie() = runBlocking {
        signIn()
        server.enqueue(json("""{"error":{"code":"unauthorized","message":"Sign in."}}""", 401))
        val thrown = runCatching { store.queueCounts() }.exceptionOrNull()
        assertTrue(thrown is AdminSignedOut)
        assertNull(store.profile)
        // Admin closes with one neutral line, and no sign-in page opens by itself.
        assertFalse(store.showing)
        assertEquals(AdminStore.Notice("You've been signed out."), store.notice)
        assertFalse(store.startRequested)
        assertEquals(listOf("yard_cart"), jar.all().map { it.name })
    }

    @Test fun aSessionThatEndedBeforeAdminOpenedGoesToTheSignInPage() = runBlocking {
        signIn()
        store.close()
        store.open()
        server.enqueue(json("""{"error":{"code":"unauthorized","message":"Sign in."}}""", 401))
        assertTrue(runCatching { store.queueCounts() }.exceptionOrNull() is AdminSignedOut)
        assertFalse(store.showing)
        assertNull(store.notice)
        assertTrue(store.startRequested)
        assertNull(store.profile)
        assertEquals(listOf("yard_cart"), jar.all().map { it.name })
    }

    @Test fun aSessionTheServerAcceptedThisTimeEndsWithOneLine() = runBlocking {
        signIn()
        store.close()
        store.open()
        server.enqueue(json("""{"support":1}"""))
        store.queueCounts()
        server.enqueue(json("""{"error":{"code":"unauthorized","message":"Sign in."}}""", 401))
        runCatching { store.queueCounts() }
        assertEquals(AdminStore.Notice("You've been signed out."), store.notice)
        assertFalse(store.startRequested)
    }

    @Test fun ownSignOutSaysNothingWhenARequestWasUnderWay() = runBlocking {
        signIn()
        // The sign-out reaches the server while Home's request is out, which then answers 401.
        val thrown = runCatching {
            store.call<Unit> {
                server.enqueue(json("{}"))
                store.signOut()
                throw APIError(status = 401, code = "unauthorized", message = "Sign in.")
            }
        }.exceptionOrNull()
        assertTrue(thrown is AdminSignedOut)
        assertNull(store.notice)
        assertFalse(store.startRequested)
        assertFalse(store.showing)
    }

    @Test fun signingOutDuringTheExchangeWinsEvenWhenItFails() = runBlocking {
        store.beginWebSignIn()
        server.enqueue(json("""{"error":{"code":"server","message":"Down."}}""", 500).setBodyDelay(400, TimeUnit.MILLISECONDS))
        server.enqueue(json("{}"))
        server.enqueue(json("{}"))
        val exchange = launch(Dispatchers.Default) { store.completeWebSignIn("$cb?code=c&result=signed_in") }
        while (server.requestCount == 0) delay(10)
        store.shopperSignedOut()
        exchange.join()
        assertNull(store.notice)
        assertNull(store.profile)
        assertFalse(store.showing)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
    }

    @Test fun aSignInLostWithTheProcessIsOnlySaidWhenNothingElseIs() = runBlocking {
        store.webSignInLost()
        assertEquals(AdminStore.Notice("Sign-in wasn't finished."), store.notice)
        store.noticeShown()
        // Still waiting (only the activity was rebuilt): it can finish.
        store.beginWebSignIn()
        store.webSignInLost()
        assertNull(store.notice)
        store.webSignInUnfinished(left = false)
        store.webSignInLost()
        assertNull(store.notice)
    }

    @Test fun modelKeysFollowTheAdmin() = runBlocking {
        assertEquals("admin-payouts@signed-out", adminModelKey("admin-payouts", store))
        signIn()
        assertEquals("admin-payouts@a1", adminModelKey("admin-payouts", store))
    }

    @Test fun adminIdsAreOnePathSegment() = runBlocking {
        signIn()
        server.enqueue(json("""{"brand":null}"""))
        runCatching { store.foundingBrand("../users/x") }
        assertEquals("/api/admin/founding-brands/..%2Fusers%2Fx", server.takeRequest().path)
    }

    @Test fun invalidCodeAsksToTryAgain() = runBlocking {
        store.beginWebSignIn()
        server.enqueue(json("""{"error":{"code":"invalid_code","message":"That sign-in code is invalid."}}""", 400))
        store.completeWebSignIn("$cb?code=old&result=signed_in")
        assertEquals(AdminStore.Notice("This sign-in took too long or was already used. Try again.", isError = true), store.notice)
        assertNull(store.profile)
        assertFalse(store.showing)
    }

    @Test fun retiredSchemeAndOtherHostsFinishNothing() = runBlocking {
        store.beginWebSignIn()
        for (bad in listOf(
            "yard://admin/complete?code=the-code&result=signed_in",
            "yard://admin/complete?result=expired",
            "https://evil.example/app/admin/complete?code=the-code&result=signed_in",
            "http://${server.url("/").host}/app/admin/complete?code=the-code&result=signed_in",
        )) {
            store.completeWebSignIn(bad)
        }
        assertEquals(0, server.requestCount)
        assertEquals(AdminStore.WebSignIn.Waiting, store.webSignIn)
        assertTrue(store.hasPendingSignIn)
    }

    @Test fun comingBackUnfinishedSaysSoAndStillTakesALateCallback() = runBlocking {
        // Nothing in flight: nothing to say.
        store.webSignInUnfinished(left = true)
        assertNull(store.notice)
        store.beginWebSignIn()
        store.webSignInUnfinished(left = true)
        assertEquals(AdminStore.Notice("Sign-in wasn't finished."), store.notice)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        assertFalse(store.showing)
        assertTrue(store.hasPendingSignIn)
        server.enqueue(json("""{"status":"signed_in","actor":"admin","profile":$profileJson}"""))
        store.completeWebSignIn("$cb?code=c&result=signed_in")
        assertEquals("a1", store.profile?.id)
        assertTrue(store.showing)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
    }

    @Test fun pageThatOpenedBesideYardIsLetGoQuietly() {
        store.beginWebSignIn()
        store.webSignInUnfinished(left = false)
        assertNull(store.notice)
        // Opening again starts over.
        store.open()
        assertTrue(store.startRequested)
    }

    @Test fun comingBackNeverHidesARefusal() = runBlocking {
        store.beginWebSignIn()
        store.completeWebSignIn("$cb?result=not_allowed")
        store.webSignInUnfinished(left = true)
        assertEquals(AdminStore.Notice("This account can't sign in here.", isError = true), store.notice)
    }

    @Test fun noBrowserSaysSo() {
        store.open()
        store.beginWebSignIn()
        store.webSignInCouldNotOpen()
        assertEquals(AdminStore.Notice(AdminHandoff.NO_BROWSER, isError = true), store.notice)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        assertFalse(store.hasPendingSignIn)
    }

    @Test fun phoneNotLinkedToTheSiteSaysWhatToDoAndStartsNothing() {
        store.open()
        store.webSignInNotLinked()
        val host = server.url("/").host
        assertEquals(
            AdminStore.Notice("Your phone hasn't linked Yard to $host yet. Update or reinstall the app, then try again.", isError = true),
            store.notice,
        )
        assertFalse(store.startRequested)
        assertFalse(store.hasPendingSignIn)
        store.noticeShown()
        assertNull(store.notice)
    }

    @Test fun shopperSigningOutForgetsTheSignIn() = runBlocking {
        store.beginWebSignIn()
        server.enqueue(json("{}"))
        store.shopperSignedOut()
        val sent = server.requestCount
        store.completeWebSignIn("$cb?code=c&result=signed_in")
        assertEquals(sent, server.requestCount)
        assertFalse(store.showing)
        assertNull(store.notice)
    }

    @Test fun wordsShownBeforeSigningInNeverNameAdmin() {
        val words = AdminHandoff.MESSAGES.values + listOf(
            AdminHandoff.UNFINISHED, AdminHandoff.SIGNED_OUT, AdminHandoff.FALLBACK, AdminHandoff.NO_BROWSER, AdminHandoff.notLinked("yardstore.space"),
        )
        for (w in words) assertFalse(w, w.contains("admin", ignoreCase = true) || w.contains("control center", ignoreCase = true))
    }

    // endregion
}
