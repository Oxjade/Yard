package space.yardstore.app.features.admin

import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.PersistentCookieJar
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.features.auth.AuthPkce

class AdminHandoffTest {
    // region Callback parsing

    @Test fun parsesSuccess() {
        val cb = AdminHandoffCallback.parse("yard://admin/complete?code=abc_DEF-123&result=signed_in")!!
        assertEquals("abc_DEF-123", cb.code)
        assertEquals("signed_in", cb.result)
        assertNull(cb.message)
        assertTrue(cb.isSuccess)
        assertTrue(AdminHandoffCallback.parse("yard://admin/complete/?code=c&result=signed_in")!!.isSuccess)
    }

    @Test fun parsesEachRefusal() {
        val defaults = mapOf(
            "expired" to "This sign-in took too long or was already used. Try again.",
            "not_signed_in" to "You weren't signed in to the Control Center. Try again.",
            "reauth_required" to "Enter a fresh authenticator code. Try again.",
            "not_allowed" to "This account can't use Yard Admin.",
            "rate_limited" to "Too many sign-in attempts. Wait a few minutes, then try again.",
            "error" to "Admin sign-in could not be completed. Try again.",
        )
        for ((result, words) in defaults) {
            val bare = AdminHandoffCallback.parse("yard://admin/complete?result=$result")!!
            assertEquals(result, bare.result)
            assertNull(bare.code)
            assertFalse(result, bare.isSuccess)
            assertEquals(words, bare.failureMessage)
            // The server's words win when it sent some.
            val worded = AdminHandoffCallback.parse("yard://admin/complete?result=$result&message=Server%20words+here")!!
            assertEquals("Server words here", worded.failureMessage)
        }
        // Unknown result without words, a missing result, and "signed_in" without a code.
        assertEquals("Admin sign-in could not be completed. Try again.", AdminHandoffCallback.parse("yard://admin/complete?result=new_thing")!!.failureMessage)
        assertEquals("error", AdminHandoffCallback.parse("yard://admin/complete")!!.result)
        assertFalse(AdminHandoffCallback.parse("yard://admin/complete?result=signed_in")!!.isSuccess)
        assertFalse(AdminHandoffCallback.parse("yard://admin/complete?result=expired&code=abc")!!.isSuccess)
    }

    @Test fun onlyTheAdminHandoffMatches() {
        assertTrue(AdminHandoffCallback.matches("yard://admin/complete"))
        assertTrue(AdminHandoffCallback.matches("YARD://ADMIN/complete?result=x"))
        assertFalse(AdminHandoffCallback.matches("yard://admin"))
        assertFalse(AdminHandoffCallback.matches("yard://admin/completed"))
        assertFalse(AdminHandoffCallback.matches("yard://auth/complete?code=a"))
        assertFalse(AdminHandoffCallback.matches("https://yardstore.space/admin/complete"))
        assertNull(AdminHandoffCallback.parse("yard://auth/complete?code=a&result=signed_in"))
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

    @Before fun setUp() {
        server = MockWebServer()
        server.start()
        val api = APIClient(APIClient.buildHttpClient(PersistentCookieJar(null)))
        store = AdminStore(api, SessionStore(api), AdminPrefs { null }, baseOverride = server.url("/").toString())
    }

    @After fun tearDown() {
        server.shutdown()
    }

    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Test fun callbackWithoutASignInIsIgnored() = runBlocking {
        store.completeWebSignIn("yard://admin/complete?code=abc&result=signed_in")
        assertEquals(0, server.requestCount)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        assertNull(store.profile)
    }

    @Test fun openStartsTheWebsiteSignIn() {
        store.open()
        assertTrue(store.showsSignIn)
        assertTrue(store.startRequested)
        val url = store.beginWebSignIn().toHttpUrl()
        assertFalse(store.startRequested)
        assertEquals("/api/auth/admin/app-start", url.encodedPath)
        assertEquals(listOf("client", "challenge"), url.queryParameterNames.toList())
        assertEquals("android", url.queryParameter("client"))
        assertTrue(AdminHandoff.isValidChallenge(url.queryParameter("challenge")!!))
        assertEquals(AdminStore.WebSignIn.Waiting, store.webSignIn)
    }

    @Test fun successExchangesOnceAndOpensAdmin() = runBlocking {
        val challenge = store.beginWebSignIn().toHttpUrl().queryParameter("challenge")!!
        server.enqueue(json("""{"status":"signed_in","actor":"admin","profile":{"id":"a1","name":"Ada","role":"owner","permissions":["support.manage"],"demo":false,"photoSrc":null}}"""))
        store.completeWebSignIn("yard://admin/complete?code=the-code&result=signed_in")
        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/auth/admin/app-exchange", request.path)
        val body = request.body.readUtf8()
        assertTrue(body, body.contains("\"code\":\"the-code\""))
        val verifier = Regex("\"verifier\":\"([^\"]+)\"").find(body)!!.groupValues[1]
        assertEquals(challenge, AuthPkce.challenge(verifier))
        assertEquals("a1", store.profile?.id)
        assertTrue(store.showing)
        assertFalse(store.showsSignIn)
        assertEquals(AdminStore.WebSignIn.Idle, store.webSignIn)
        // The verifier was used up: a replayed link does nothing.
        store.completeWebSignIn("yard://admin/complete?code=the-code&result=signed_in")
        assertEquals(1, server.requestCount)
    }

    @Test fun refusalShowsWordsWithoutCallingTheServer() = runBlocking {
        store.beginWebSignIn()
        store.completeWebSignIn("yard://admin/complete?result=not_allowed&message=This%20admin%20account%20can%E2%80%99t%20use%20the%20app.")
        assertEquals(0, server.requestCount)
        assertEquals(AdminStore.WebSignIn.Failed("This admin account can’t use the app."), store.webSignIn)
        assertTrue(store.showsSignIn)
        assertNull(store.profile)
    }

    @Test fun invalidCodeAsksToTryAgain() = runBlocking {
        store.beginWebSignIn()
        server.enqueue(json("""{"error":{"code":"invalid_code","message":"That sign-in code is invalid."}}""", 400))
        store.completeWebSignIn("yard://admin/complete?code=old&result=signed_in")
        assertEquals(AdminStore.WebSignIn.Failed("This sign-in took too long or was already used. Try again."), store.webSignIn)
        assertNull(store.profile)
        assertFalse(store.showing)
    }

    @Test fun closingTheSheetForgetsTheSignIn() = runBlocking {
        store.beginWebSignIn()
        store.cancelWebSignIn()
        store.completeWebSignIn("yard://admin/complete?code=c&result=signed_in")
        assertEquals(0, server.requestCount)
        assertFalse(store.showsSignIn)
    }

    // endregion
}
