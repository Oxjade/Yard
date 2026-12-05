package space.yardstore.app.features.studio

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okhttp3.CookieJar
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.stores.SessionStore
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

private val gtbank = StudioPayoutBank("058", "GTBank")
private val access = StudioPayoutBank("044", "Access Bank")

/** The payout account flow's pure rules: digits, when to ask the bank, error mapping, the body. */
class StudioPayoutAccountRulesTest {
    private val r = StudioPayoutAccountRules

    @Test fun digitsOnlyAtMostTen() {
        assertEquals("0123456789", r.digits("0123 456-789"))
        assertEquals("0123456789", r.digits("012345678901234"))
        assertEquals("", r.digits("abc"))
        assertEquals("12", r.digits(" 1a2 "))
        // Other scripts' digits are not account digits.
        assertEquals("", r.digits("١٢٣"))
        assertTrue(r.isComplete("0123456789"))
        assertFalse(r.isComplete("012345678"))
        assertFalse(r.isComplete("01234567a9"))
    }

    @Test fun looksUpOnlyAtTenDigitsWithABankOnceAndNeverTwice() {
        val k = r.key("058", "0123456789")
        assertFalse(r.shouldLookUp(null, "0123456789", lookup = true, answered = emptySet(), inFlight = null))
        assertFalse(r.shouldLookUp("058", "012345678", lookup = true, answered = emptySet(), inFlight = null))
        assertTrue(r.shouldLookUp("058", "0123456789", lookup = true, answered = emptySet(), inFlight = null))
        assertFalse(r.shouldLookUp("058", "0123456789", lookup = true, answered = setOf(k), inFlight = null))
        assertFalse(r.shouldLookUp("058", "0123456789", lookup = true, answered = emptySet(), inFlight = k))
        assertFalse(r.shouldLookUp("058", "0123456789", lookup = false, answered = emptySet(), inFlight = null))
        assertFalse(r.shouldLookUp("058", "0123456789", lookup = true, answered = emptySet(), inFlight = null, paused = true))
        // Another bank with the same number is another check.
        assertTrue(r.shouldLookUp("044", "0123456789", lookup = true, answered = setOf(k), inFlight = null))
    }

    @Test fun lookupFailures() {
        val notFound = APIError(400, "validation", "Check the highlighted fields.", mapOf("accountNumber" to "We couldn't find this account at that bank."))
        assertEquals(PayoutLookupFailure.NotFound("We couldn't find this account at that bank."), r.lookupFailure(notFound))
        assertEquals(PayoutLookupFailure.NotFound("Choose your bank."), r.lookupFailure(APIError(400, "validation", "Bad.", mapOf("bankCode" to "Choose your bank."))))
        assertEquals(PayoutLookupFailure.NotFound("Bad."), r.lookupFailure(APIError(400, "validation", "Bad.")))
        assertEquals(
            PayoutLookupFailure.Unavailable("Account checks aren't available here. Type the name on the account instead."),
            r.lookupFailure(APIError(409, "conflict", "Account checks aren't available here. Type the name on the account instead.")),
        )
        assertTrue(r.lookupFailure(APIError(429, "rate_limited", "Too many checks.")) is PayoutLookupFailure.RateLimited)
        assertTrue(r.lookupFailure(APIError(503, "not_configured", "The bank check didn't answer.")) is PayoutLookupFailure.Retry)
        assertTrue(r.lookupFailure(APIError(0, "network", "You're offline.")) is PayoutLookupFailure.Retry)
        assertTrue(r.lookupFailure(IOException("reset")) is PayoutLookupFailure.Retry)
        assertEquals(
            PayoutLookupFailure.Refused("Only the brand owner can change the payout account."),
            r.lookupFailure(APIError(403, "forbidden", "Only the brand owner can change the payout account.")),
        )
    }

    @Test fun saveFailures() {
        assertEquals(PayoutSaveFailure.Reauth(listOf("password")), r.saveFailure(APIError(403, "forbidden", "Confirm it's you.", mapOf("reauth" to "required"))))
        assertEquals(
            PayoutSaveFailure.Reauth(listOf("apple", "google")),
            r.saveFailure(APIError(403, "forbidden", "Confirm it's you.", mapOf("reauth" to "required", "reauthWith" to "apple,google"))),
        )
        assertEquals(PayoutSaveFailure.Number("Enter the 10-digit account number."), r.saveFailure(APIError(400, "validation", "x", mapOf("accountNumber" to "Enter the 10-digit account number."))))
        assertEquals(PayoutSaveFailure.Name("Too short."), r.saveFailure(APIError(400, "validation", "x", mapOf("accountName" to "Too short."))))
        assertEquals(
            PayoutSaveFailure.General("Only the brand owner can change the payout account."),
            r.saveFailure(APIError(403, "forbidden", "Only the brand owner can change the payout account.")),
        )
        assertEquals(PayoutSaveFailure.General("Too many tries."), r.saveFailure(APIError(429, "rate_limited", "Too many tries.")))
    }

    @Test fun saveNeedsTheBanksNameOrATypedName() {
        val confirmed = PayoutLookupState.Confirmed(StudioPayoutLookup("pd_1", "ADA OBI", "058", "GTBank", "6789"))
        assertFalse(r.canSave(gtbank, "0123456789", lookup = true, state = PayoutLookupState.Idle, typedName = ""))
        assertFalse(r.canSave(gtbank, "0123456789", lookup = true, state = PayoutLookupState.Checking("GTBank"), typedName = ""))
        assertFalse(r.canSave(gtbank, "0123456789", lookup = true, state = PayoutLookupState.Failed("No.", false), typedName = ""))
        assertTrue(r.canSave(gtbank, "0123456789", lookup = true, state = confirmed, typedName = ""))
        // A confirmation for another bank or number never enables Save.
        assertFalse(r.canSave(access, "0123456789", lookup = true, state = confirmed, typedName = ""))
        assertFalse(r.canSave(gtbank, "0123451111", lookup = true, state = confirmed, typedName = ""))
        assertFalse(r.canSave(null, "0123456789", lookup = true, state = confirmed, typedName = ""))
        assertFalse(r.canSave(gtbank, "012345678", lookup = true, state = confirmed, typedName = ""))
        // Without checks: a typed name of 2+ characters.
        assertFalse(r.canSave(gtbank, "0123456789", lookup = false, state = PayoutLookupState.Idle, typedName = " A "))
        assertTrue(r.canSave(gtbank, "0123456789", lookup = false, state = PayoutLookupState.Idle, typedName = "Ad"))
    }

    @Test fun bodySendsTheNameOnlyWhenTyped() {
        val confirmed = PayoutLookupState.Confirmed(StudioPayoutLookup("pd_1", "ADA OBI", "058", "GTBank", "6789"))
        val checked = r.body("NG", "NGN", gtbank, "0123456789", lookup = true, state = confirmed, typedName = "ignored")!!
        assertEquals(StudioPayoutAccountBody("NG", "NGN", "058", "GTBank", "0123456789", null), checked)
        val json = YardJson.encodeToString(StudioPayoutAccountBody.serializer(), checked)
        assertEquals("""{"country":"NG","currency":"NGN","bankCode":"058","bankName":"GTBank","accountNumber":"0123456789"}""", json)
        val typed = r.body("NG", "NGN", gtbank, "0123456789", lookup = false, state = PayoutLookupState.Idle, typedName = "  Ada Obi ")!!
        assertEquals("Ada Obi", typed.accountName)
        assertNull(r.body("NG", "NGN", gtbank, "0123456789", lookup = true, state = PayoutLookupState.Idle, typedName = ""))
    }

    @Test fun linesAndMonograms() {
        assertEquals("GTBank •••• 6789", r.accountLine("GTBank", "6789"))
        assertEquals("Bank account •••• 6789", r.accountLine(null, "6789"))
        assertEquals("GTBank", r.accountLine("GTBank", null))
        assertEquals("GTBank, account ending 6 7 8 9", r.spokenLine("GTBank", "6789"))
        assertEquals("GT", r.monogram("GTBank"))
        assertEquals("AB", r.monogram("Access Bank"))
        assertEquals("FB", r.monogram("First Bank of Nigeria"))
        assertEquals("?", r.monogram(""))
    }

    @Test fun searchMatchesWordsAnyCaseAndCodes() {
        val banks = StudioPayoutAccountPreviewData.banks
        assertEquals(banks, r.filter(banks, ""))
        assertEquals(listOf("GTBank"), r.filter(banks, "gtb").map { it.name })
        assertEquals(listOf("First Bank of Nigeria"), r.filter(banks, "nigeria first").map { it.name })
        assertEquals(listOf("United Bank for Africa"), r.filter(banks, "UNITED").map { it.name })
        assertEquals(listOf("GTBank"), r.filter(banks, "058").map { it.name })
        assertEquals(1, r.filter(listOf(StudioPayoutBank("050", "\u00c9cobank Nigeria")), "ecobank").size)
        assertTrue(r.filter(banks, "nonexistent").isEmpty())
    }

    @Test fun banksAreCleanedAndSorted() {
        val cleaned = r.cleaned(listOf(StudioPayoutBank("057", "Zenith Bank"), StudioPayoutBank("", "No code"), StudioPayoutBank("044", "Access Bank"), StudioPayoutBank("044", "Access Bank (dup)")))
        assertEquals(listOf("044", "057"), cleaned.map { it.code })
    }

    @Test fun onlyTheOwnerEdits() {
        assertTrue(r.canEdit("owner"))
        for (role in listOf("admin", "finance", "designer", "fulfilment", "viewer", "", null)) assertFalse(r.canEdit(role))
    }

    @Test fun cooldownNoteWhileItLasts() {
        val now = Instant.parse("2026-12-05T10:00:00Z")
        val note = r.cooldownNote("2026-12-06T10:00:00Z", now, ZoneId.of("Africa/Lagos"))
        assertEquals("Payout requests pause for 24 hours after a change, until Sun 6 Dec, 11:00.", note)
        assertNull(r.cooldownNote("2026-12-05T09:00:00Z", now))
        assertNull(r.cooldownNote(null, now))
    }

    @Test fun decodesTheWireLeniently() {
        val account = YardJson.decodeFromString(
            StudioPayoutAccountResponse.serializer(),
            """{"account":{"country":"NG","currency":"NGN","bankCode":"058","bankName":"GTBank","accountName":"ADA OBI","accountLast4":"6789",
               "recipientProvider":"bachs","verified":true,"changedAt":"2026-12-05T10:00:00.000Z","cooldownUntil":"2026-12-06T10:00:00.000Z","newField":1}}""",
        ).account
        assertEquals("bachs", account.recipientProvider)
        assertTrue(account.verified)
        assertEquals("2026-12-06T10:00:00.000Z", account.cooldownUntil)
        val someday = YardJson.decodeFromString(StudioPayoutAccount.serializer(), """{"recipientProvider":"newpay","cooldownUntil":null}""")
        assertEquals("newpay", someday.recipientProvider)
        assertNull(someday.cooldownUntil)
        val banks = YardJson.decodeFromString(StudioPayoutBanks.serializer(), """{"country":"NG","currency":"NGN","lookup":true,"banks":[{"code":"058","name":"GTBank"}]}""")
        assertTrue(banks.lookup)
        assertEquals(listOf(gtbank), banks.banks)
        val payouts = YardJson.decodeFromString(StudioPayouts.serializer(), """{"currency":"NGN","balances":[],"account":null,"payouts":[]}""")
        assertNull(payouts.account)
    }
}

/** The flow against a fake server: debounce, cancel, no re-checks, 409/429, save and re-confirm. */
@OptIn(ExperimentalCoroutinesApi::class)
class StudioPayoutAccountModelTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    private val lookups = CopyOnWriteArrayList<String>()
    private val puts = CopyOnWriteArrayList<String>()

    @Volatile private var banksLookup = true
    @Volatile private var banksStatus = 200
    /** Answer for each check (bank code, number); default: ADA OBI at that bank. */
    @Volatile private var lookupAnswer: (String, String) -> MockResponse = { bank, number -> ok(lookupJson(bank, number)) }
    @Volatile private var lookupDelayMs = 0L
    @Volatile private var putNeedsReauth = false
    @Volatile private var reauthed = false

    private fun ok(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
    private fun error(code: Int, c: String, message: String, fields: String = "null") =
        ok("""{"error":{"code":"$c","message":"$message","fields":$fields}}""", code)

    private fun lookupJson(bank: String, number: String) =
        """{"destinationId":"pd_1","accountName":"ADA OBI","bankCode":"$bank","bankName":"${if (bank == "058") "GTBank" else "Access Bank"}","accountLast4":"${number.takeLast(4)}"}"""

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                return when (path) {
                    "/api/session" -> ok(
                        """{ "shopper": { "id": "u_1", "name": "Ada", "brands": [ { "id": "b_1", "handle": "kachi", "name": "Kachi", "role": "owner", "status": "approved", "canOpenStudio": true } ] } }""",
                    )
                    "/api/studio/session/switch" -> ok("""{"actor":"brand","profile":{"brand":{"id":"b_1","name":"Kachi"},"role":"owner","permissions":[]}}""")
                    "/api/studio/payouts/banks" -> if (banksStatus != 200) {
                        error(banksStatus, "forbidden", "Needs finance.")
                    } else {
                        ok("""{"country":"NG","currency":"NGN","lookup":$banksLookup,"banks":[{"code":"058","name":"GTBank"},{"code":"044","name":"Access Bank"}]}""")
                    }
                    "/api/studio/payouts/account/lookup" -> {
                        val body = request.body.readUtf8()
                        lookups += body
                        val number = Regex("\"accountNumber\":\"(\\d+)\"").find(body)!!.groupValues[1]
                        val bank = Regex("\"bankCode\":\"(\\w+)\"").find(body)!!.groupValues[1]
                        lookupAnswer(bank, number).setBodyDelay(lookupDelayMs, TimeUnit.MILLISECONDS)
                    }
                    "/api/studio/payouts/account" -> {
                        puts += request.body.readUtf8()
                        if (putNeedsReauth && !reauthed) {
                            error(403, "forbidden", "Confirm it's you to continue.", """{"reauth":"required","reauthWith":"password"}""")
                        } else {
                            ok("""{"account":{"country":"NG","currency":"NGN","bankCode":"058","bankName":"GTBank","accountName":"ADA OBI","accountLast4":"6789","recipientProvider":"bachs","verified":true,"changedAt":"2026-12-05T10:00:00.000Z","cooldownUntil":"2026-12-06T10:00:00.000Z"}}""")
                        }
                    }
                    "/api/auth/reauth" -> {
                        reauthed = true
                        ok("{}")
                    }
                    else -> error(404, "not_found", "Not found.")
                }
            }
        }
        server.start()
        val base = server.url("/")
        val http = APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
            .addInterceptor { chain ->
                val original = chain.request()
                val rewritten = original.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()
                chain.proceed(original.newBuilder().url(rewritten).build())
            }
            .build()
        api = APIClient(http)
    }

    @After fun tearDown() = server.shutdown()

    private fun store(): StudioStore = runBlocking {
        val session = SessionStore(api)
        session.refresh()
        StudioStore(api, session, StudioPrefs { null }).also { it.sessionChanged() }
    }

    private suspend fun TestScope.model(s: StudioStore = store()): StudioPayoutAccountModel {
        val m = StudioPayoutAccountModel(s, scope = backgroundScope)
        m.loadBanks()
        return m
    }

    /** Types [digits] one key at a time, [gapMs] apart (virtual time). */
    private fun TestScope.type(m: StudioPayoutAccountModel, digits: String, gapMs: Long = 50) {
        for (i in 1..digits.length) {
            m.updateNumber(digits.take(i))
            advanceTimeBy(gapMs)
            runCurrent()
        }
    }

    @Test fun banksLoadWithTheLookupFlag() = runTest {
        val m = model()
        assertEquals(listOf("Access Bank", "GTBank"), m.banks.map { it.name })
        assertTrue(m.lookupEnabled)
        assertEquals("NG", m.country)
        assertEquals("NGN", m.currency)
    }

    @Test fun banksRefusedForOtherRoles() = runTest {
        banksStatus = 403
        val m = model()
        assertTrue(m.banks.isEmpty())
        assertEquals("Payout details are for the owner, admins and finance.", m.banksError)
    }

    @Test fun checksOnceAfterTheTenthDigitAndTheDebounce() = runTest {
        val m = model()
        m.choose(gtbank)
        assertEquals(PayoutAccountStep.Number, m.step)
        type(m, "012345678")
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(0, m.lookupsSent)
        assertEquals(PayoutLookupState.Idle, m.lookup)

        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS - 50)
        runCurrent()
        assertEquals(0, m.lookupsSent)
        advanceTimeBy(100)
        runCurrent()
        m.awaitLookup()
        assertEquals(1, m.lookupsSent)
        assertEquals(1, lookups.size)
        assertEquals("""{"bankCode":"058","accountNumber":"0123456789"}""", lookups[0])
        val confirmed = m.lookup as PayoutLookupState.Confirmed
        assertEquals("ADA OBI", confirmed.account.accountName)
        assertTrue(m.canSave)
    }

    @Test fun aChangeWithinTheDebounceSendsOnlyTheLastNumber() = runTest {
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(200)
        runCurrent()
        m.updateNumber("012345678") // backspace
        m.updateNumber("0123456780")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(1, lookups.size)
        assertTrue(lookups[0].contains("0123456780"))
        assertEquals("6780", (m.lookup as PayoutLookupState.Confirmed).account.accountLast4)
    }

    @Test fun aChangeCancelsTheCheckInFlight() = runTest {
        lookupDelayMs = 600
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        assertEquals(PayoutLookupState.Checking("GTBank"), m.lookup)
        // Another bank while the first check is out: that one is cancelled, the new pair is checked.
        m.back()
        m.choose(access)
        assertEquals(PayoutLookupState.Idle, m.lookup)
        lookupDelayMs = 0
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(2, m.lookupsSent)
        assertTrue(lookups.last().contains("\"bankCode\":\"044\""))
        // The cancelled GTBank answer never lands on screen; Save is for what is shown.
        assertEquals("044", (m.lookup as PayoutLookupState.Confirmed).account.bankCode)
        assertTrue(m.canSave)
    }

    @Test fun aResolvedPairIsNeverCheckedAgain() = runTest {
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(1, lookups.size)
        m.updateNumber("012345678")
        assertEquals(PayoutLookupState.Idle, m.lookup)
        m.updateNumber("0123456789")
        // Known at once: no wait, no request.
        assertTrue(m.lookup is PayoutLookupState.Confirmed)
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(1, lookups.size)
        // Picking the same bank again changes nothing either.
        m.back()
        m.choose(gtbank)
        assertTrue(m.lookup is PayoutLookupState.Confirmed)
        assertEquals(1, lookups.size)
    }

    @Test fun notFoundShowsTheFieldMessageAndIsRemembered() = runTest {
        lookupAnswer = { _, _ -> error(400, "validation", "Check the highlighted fields.", """{"accountNumber":"We couldn't find this account at that bank. Check the bank and the 10-digit number."}""") }
        val m = model()
        m.choose(gtbank)
        m.updateNumber("1111111111")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(PayoutLookupState.Failed("We couldn't find this account at that bank. Check the bank and the 10-digit number.", canRetry = false), m.lookup)
        assertFalse(m.canSave)
        m.updateNumber("111111111")
        m.updateNumber("1111111111")
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(1, lookups.size)
        assertTrue(m.lookup is PayoutLookupState.Failed)
    }

    @Test fun conflictSwitchesToTheTypedName() = runTest {
        lookupAnswer = { _, _ -> error(409, "conflict", "Account checks aren't available here. Type the name on the account instead.") }
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertFalse(m.lookupEnabled)
        assertEquals("Account checks aren't available here. Type the name on the account instead.", m.lookupNote)
        assertFalse(m.canSave)
        m.updateName("A")
        assertFalse(m.canSave)
        m.updateName("Ada Obi")
        assertTrue(m.canSave)
        // No more checks once they're off.
        m.updateNumber("0123456780")
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(1, lookups.size)
        assertTrue(m.save())
        assertTrue(puts.single().contains("\"accountName\":\"Ada Obi\""))
    }

    @Test fun banksWithoutLookupNeverCheck() = runTest {
        banksLookup = false
        val m = model()
        assertFalse(m.lookupEnabled)
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(0, lookups.size)
        assertEquals(PayoutLookupState.Idle, m.lookup)
    }

    @Test fun rateLimitPausesAutomaticChecksUntilTryAgain() = runTest {
        lookupAnswer = { _, _ -> error(429, "rate_limited", "Too many checks. Try again in a few minutes.") }
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(PayoutLookupState.Failed("Too many checks. Try again in a few minutes.", canRetry = true), m.lookup)
        m.updateNumber("0123456780")
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(1, lookups.size)
        assertTrue((m.lookup as PayoutLookupState.Failed).canRetry)
        lookupAnswer = { bank, number -> ok(lookupJson(bank, number)) }
        m.retryLookup()
        runCurrent()
        m.awaitLookup()
        assertEquals(2, lookups.size)
        assertTrue(m.lookup is PayoutLookupState.Confirmed)
    }

    @Test fun saveSendsTheBodyAndTellsMeToReload() = runTest {
        val s = store()
        val m = model(s)
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        val before = s.payoutsRevision
        assertTrue(m.save())
        assertEquals("""{"country":"NG","currency":"NGN","bankCode":"058","bankName":"GTBank","accountNumber":"0123456789"}""", puts.single())
        assertEquals("ADA OBI", m.saved?.accountName)
        assertEquals(before + 1, s.payoutsRevision)
        assertEquals("6789", s.savedPayoutAccount?.accountLast4)
    }

    @Test fun reauthAsksThenSavesTheSameAccount() = runTest {
        putNeedsReauth = true
        val s = store()
        val m = model(s)
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertFalse(m.save())
        val request = m.reauth
        assertNotNull(request)
        assertEquals(listOf("password"), request!!.methods)
        assertEquals("Payouts will go to GTBank •••• 6789.", request.reason)
        assertNull(m.saved)
        // The sheet: POST /api/auth/reauth?as=brand { password }, then the same save again.
        s.reauthWithPassword("hunter22")
        request.retry()
        assertEquals(2, puts.size)
        assertEquals(puts[0], puts[1])
        assertEquals("GTBank", m.saved?.bankName)
        assertEquals(1, s.payoutsRevision)
    }

    @Test fun nonOwnerSaveShowsTheServersWords() = runTest {
        lookupAnswer = { _, _ -> error(403, "forbidden", "Only the brand owner can change the payout account.") }
        val m = model()
        m.choose(gtbank)
        m.updateNumber("0123456789")
        advanceTimeBy(StudioPayoutAccountRules.DEBOUNCE_MS + 10)
        runCurrent()
        m.awaitLookup()
        assertEquals(PayoutLookupState.Failed("Only the brand owner can change the payout account.", canRetry = false), m.lookup)
        assertFalse(m.canSave)
    }
}
