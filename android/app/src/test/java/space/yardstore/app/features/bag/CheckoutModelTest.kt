package space.yardstore.app.features.bag

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.PersistentCookieJar
import java.util.Collections

@OptIn(ExperimentalCoroutinesApi::class)
class CheckoutModelTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    private val dispatcher = StandardTestDispatcher()
    private val requests: MutableList<Pair<RecordedRequest, String>> = Collections.synchronizedList(mutableListOf())

    // Route → response; tests replace entries.
    @Volatile private var options = MockResponse().setBody("""{"mode":"live","provider":"paystack","currencies":["NGN"]}""")
    @Volatile private var cart = MockResponse().setBody(BagFixtures.CART_OK)
    @Volatile private var start = MockResponse().setResponseCode(201).setBody(BagFixtures.checkout("pending_payment", "https://checkout.paystack.com/abc123"))
    @Volatile private var get = MockResponse().setBody(BagFixtures.checkout("pending_payment", null))
    @Volatile private var verify = MockResponse().setBody(BagFixtures.checkout("pending_payment", null))
    @Volatile private var shippingQuote = MockResponse().setBody(BagFixtures.COURIER_QUOTE)
    /** GET /api/checkout/promo. 404: a server from before promo codes. */
    @Volatile private var promoThere = 404
    /** POST /api/checkout/promo: the codes asked about → the answer. */
    @Volatile private var promoAnswer: (codes: List<String>) -> MockResponse = { MockResponse().setResponseCode(405) }

    private val models = mutableListOf<CheckoutModel>()

    @Before fun setUp() {
        BagCheckoutOptions.cached = null
        forgetPromos()
        Dispatchers.setMain(dispatcher)
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = request.body.readUtf8()
                requests += request to body
                val path = request.path.orEmpty().substringBefore('?')
                return when {
                    path == "/api/checkout/options" -> options
                    path == "/api/shipping/quote" -> shippingQuote
                    path == "/api/cart" -> cart
                    path == "/api/checkout" -> start
                    path == "/api/checkout/promo" -> if (request.method == "GET") {
                        MockResponse().setResponseCode(promoThere)
                    } else {
                        promoAnswer(YardJson.decodeFromString(BagPromoBody.serializer(), body).codes)
                    }
                    path.endsWith("/verify") -> verify
                    path.startsWith("/api/checkout/") -> get
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        val http = APIClient.buildHttpClient(PersistentCookieJar(null)).newBuilder()
            .addInterceptor { chain ->
                val r = chain.request()
                val url = r.url.newBuilder().scheme("http").host(server.hostName).port(server.port).build()
                chain.proceed(r.newBuilder().url(url).build())
            }
            .build()
        api = APIClient(http)
    }

    @After fun tearDown() {
        BagCheckoutOptions.cached = null
        forgetPromos()
        models.forEach { it.cancelPolling() }
        server.shutdown()
        Dispatchers.resetMain()
    }

    private fun forgetPromos() {
        BagPromoCheck.isKnown = false
        BagPromoCheck.kept = emptyList()
    }

    private fun newModel(): CheckoutModel = CheckoutModel(quotes = BagQuoteLoader(api), api = api).also {
        it.changeCountry("NG")
        it.displayCurrency = "NGN"
        models += it
    }

    private fun CheckoutModel.fillNigeria() {
        name = "Ada Obi"
        phone = "0803 123 4567"
        line1 = "12 Allen Avenue"
        line2 = "Flat 3"
        city = "Ikeja"
        region = "Lagos"
        postcode = ""
    }

    private suspend fun ready(): CheckoutModel {
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        m.fillNigeria()
        return m
    }

    /** Lets virtual time and real network I/O both run until [cond] holds. */
    private fun TestScope.waitFor(timeoutMs: Long = 5_000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (true) {
            advanceUntilIdle()
            if (cond()) return
            if (System.currentTimeMillis() > end) fail("Timed out waiting")
            Thread.sleep(5)
        }
    }

    private fun bodiesFor(path: String) = synchronized(requests) { requests.filter { it.first.path.orEmpty().substringBefore('?') == path }.map { it.second } }

    @Test fun validationFollowsCountryRules() = runTest(dispatcher) {
        // A deployment that delivers to the UK too, so the checkout can switch to it.
        options = MockResponse().setBody("""{"mode":"live","provider":"paystack","currencies":["NGN"],"deliveryCountries":["NG","GB"]}""")
        val m = newModel()
        m.loadOptions()
        assertEquals(setOf("name", "phone", "line1", "city", "region"), m.localErrors.keys)
        assertNull(m.error("name")) // nothing shows before the first attempt
        m.fillNigeria()
        assertTrue(m.localErrors.isEmpty())
        m.region = "Atlantis"
        assertEquals("Choose a state.", m.localErrors["region"])

        m.changeCountry("GB")
        assertEquals("", m.region)
        m.phone = "07700 900123"
        m.postcode = "12345"
        assertNull(m.localErrors["region"]) // county is optional in the UK
        assertEquals("Check the postcode, for example E8 4DG.", m.localErrors["postcode"])
        m.phone = "0803 123"
        assertEquals("Enter a United Kingdom number, for example 07700 900123.", m.localErrors["phone"])
    }

    @Test fun quotesLoadWithQueryAndTotals() = runTest(dispatcher) {
        val m = ready()
        val req = synchronized(requests) { requests.last { it.first.path.orEmpty().startsWith("/api/cart") }.first }
        assertEquals("NGN", req.requestUrl?.queryParameter("currency"))
        assertEquals("NG", req.requestUrl?.queryParameter("to"))
        assertEquals(2_280_000, m.cart?.subtotalMinor)
        assertEquals(450_000, m.shippingMinor)
        // Items + delivery + 2% service fee (₦456). No VAT: the server sends no rate.
        assertEquals(45_600L, m.charges?.serviceFeeMinor)
        assertEquals(0L, m.charges?.vatMinor)
        assertEquals(2_280_000 + 450_000 + 45_600, m.totalMinor)
        m.choose("brd_acme", "express")
        assertEquals(2_280_000 + 900_000 + 45_600, m.totalMinor)
        assertNull(m.shippingBlock)
        assertEquals(listOf(BagPaymentMethod.Card, BagPaymentMethod.BankTransfer, BagPaymentMethod.Ussd), m.methods)
    }

    @Test fun unavailableBrandBlocksPay() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_NG)
        val m = ready()
        // A brand's own gap inside Yard's delivery area (Nigeria alone): "doesn't ship to Nigeria".
        assertEquals("Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue.", m.shippingBlock)
        m.pay()
        waitFor { m.placeError != null }
        assertEquals(m.shippingBlock, m.placeError)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun currencyNotice() = runTest(dispatcher) {
        val m = newModel()
        m.loadOptions()
        m.displayCurrency = "USD"
        assertEquals("NGN", m.chargeCurrency)
        assertEquals("Payments here are taken in NGN for now, so you'll be charged in NGN. Every price in this checkout is shown in NGN.", m.currencyNotice)
        m.displayCurrency = "EUR"
        assertEquals("Paystack can't charge in EUR, so you'll be charged in NGN. Every price in this checkout is shown in NGN.", m.currencyNotice)
        m.displayCurrency = "NGN"
        assertNull(m.currencyNotice)
    }

    @Test fun payOpensHostedPageThenVerifiesToConfirmation() = runTest(dispatcher) {
        val m = ready()
        m.method = BagPaymentMethod.BankTransfer
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        assertEquals("https://checkout.paystack.com/abc123", m.paymentPage?.url)
        assertEquals("chk_01", m.paymentPage?.checkoutId)

        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"currency\":\"NGN\""))
        assertTrue(body, body.contains("\"line1\":\"12 Allen Avenue, Flat 3\""))
        assertTrue(body, body.contains("\"city\":\"Ikeja, Lagos\""))
        assertTrue(body, body.contains("\"phone\":\"+234 8031234567\""))
        assertTrue(body, body.contains("\"shipping\":[{\"brandId\":\"brd_acme\",\"service\":\"standard\"}]"))
        assertTrue(body, body.contains("\"expectedTotalMinor\":2775600"))
        assertTrue(body, body.contains("\"paymentMethod\":\"bank_transfer\""))
        assertFalse(body, body.contains("postalCode"))

        // Shopper comes back: verify right away → paid.
        verify = MockResponse().setBody(BagFixtures.checkout("paid", null))
        m.paymentPageLaunched(m.paymentPage!!.id)
        m.paymentPageClosed()
        assertEquals(CheckoutModel.Phase.Confirming, m.phase)
        waitFor { m.completedCheckoutId != null }
        assertEquals("chk_01", m.completedCheckoutId)
        assertEquals(CheckoutModel.Phase.Done, m.phase)
        assertNull(m.paymentPage)
        assertTrue(bodiesFor("/api/checkout/chk_01/verify").isNotEmpty())
    }

    @Test fun pollWhilePageOpenSettles() = runTest(dispatcher) {
        val m = ready()
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        get = MockResponse().setBody(BagFixtures.checkout("paid", null))
        waitFor { m.completedCheckoutId == "chk_01" }
        assertNull(m.paymentPage)
    }

    @Test fun leavingWithoutPayingSaysSo() = runTest(dispatcher) {
        val m = ready()
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        verify = MockResponse().setBody(BagFixtures.checkout("pending_payment", null, providerStatus = "abandoned"))
        m.paymentPageClosed()
        waitFor { m.phase == CheckoutModel.Phase.Idle }
        assertEquals("You left the payment page before paying. Nothing was charged. Slide to pay to go back to it.", m.notice)
        assertNull(m.completedCheckoutId)
    }

    @Test fun stillPendingAfterPollOffersStatus() = runTest(dispatcher) {
        val m = ready()
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        m.paymentPageClosed()
        waitFor(timeoutMs = 10_000) { m.phase == CheckoutModel.Phase.Idle }
        assertEquals("chk_01", m.pendingCheckoutId)
        assertEquals("We're still waiting for Paystack to confirm your payment. If you paid, your order updates shortly.", m.notice)
    }

    @Test fun stubCheckoutGoesStraightToConfirmation() = runTest(dispatcher) {
        options = MockResponse().setBody("""{"mode":"stub","provider":"stub","currencies":["NGN"]}""")
        start = MockResponse().setResponseCode(201).setBody(BagFixtures.checkout("pending_payment", null, stub = true, message = "Payments aren't connected. Nothing was charged."))
        val m = ready()
        assertTrue(m.isStub)
        m.pay()
        waitFor { m.completedCheckoutId != null }
        assertEquals("Payments aren't connected. Nothing was charged.", m.notice)
        assertNull(m.paymentPage)
    }

    @Test fun failedStartShowsReason() = runTest(dispatcher) {
        start = MockResponse().setBody(BagFixtures.checkout("failed", null, failureReason = "Card declined. Nothing was charged."))
        val m = ready()
        m.pay()
        waitFor { m.placeError != null }
        assertEquals("Card declined. Nothing was charged.", m.placeError)
        assertEquals(CheckoutModel.Phase.Idle, m.phase)
    }

    @Test fun conflictShowsServerMessageAndRequotes() = runTest(dispatcher) {
        start = MockResponse().setResponseCode(409).setBody("""{"error":{"code":"conflict","message":"Prices changed. Check your bag.","fields":{}}}""")
        val m = ready()
        val cartReads = bodiesFor("/api/cart").size
        m.pay()
        // Wait for the re-quote to finish too, so nothing of this test resumes after it ends.
        waitFor { m.placeError != null && bodiesFor("/api/cart").size > cartReads && !m.quotes.isLoading }
        assertEquals("Prices changed. Check your bag.", m.placeError)
    }

    @Test fun deliveryOptionChangedRequotesAndTheShopperChoosesAgain() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        start = MockResponse().setResponseCode(409).setBody("""{"error":{"code":"conflict","message":"A delivery option changed. Choose again.","fields":{"shipping.brd_acme":"This delivery option isn't available to your address."}}}""")
        val m = ready()
        m.loadCourierQuotes()
        m.choose("brd_acme", "c:dhl:express")
        assertEquals("c:dhl:express", m.option("brd_acme")?.optionKey)
        shippingQuote = MockResponse().setBody(BagFixtures.COURIER_QUOTE_NO_EXPRESS)
        val quoteReads = bodiesFor("/api/shipping/quote").size
        m.pay()
        waitFor { m.placeError != null && bodiesFor("/api/shipping/quote").size > quoteReads && m.courierState("brd_acme") == BagCourierState.Ready && m.quote("brd_acme")?.options?.size == 2 }
        assertEquals("A delivery option changed. Choose again.", m.placeError)
        // The checkout sent the key; the re-quote no longer offers it, so the choice falls back to Standard.
        assertTrue(bodiesFor("/api/checkout").single().contains("\"option\":\"c:dhl:express\""))
        assertEquals("c:gig:standard", m.option("brd_acme")?.optionKey)
        assertEquals(listOf("c:gig:standard", "pickup"), m.quote("brd_acme")!!.options.map { it.optionKey })
    }

    @Test fun fieldErrorsMapToFormKeys() = runTest(dispatcher) {
        start = MockResponse().setResponseCode(400).setBody("""{"error":{"code":"validation","message":"Check the delivery details.","fields":{"shipTo.postalCode":"That postcode isn't valid.","shipTo.city":"Too long."}}}""")
        val m = ready()
        m.pay()
        waitFor { m.placeError != null }
        assertEquals("Check the delivery details. Nothing was placed.", m.placeError)
        assertEquals("That postcode isn't valid.", m.error("postcode"))
        assertEquals("Too long.", m.error("city"))
    }

    @Test fun unauthorizedAsksForSignIn() = runTest(dispatcher) {
        start = MockResponse().setResponseCode(401).setBody("""{"error":{"code":"unauthorized","message":"Sign in to continue.","fields":{}}}""")
        val m = ready()
        m.pay()
        waitFor { m.needsSignIn }
        assertEquals("Sign in again to continue with your order.", m.placeError)
    }

    @Test fun retryReusesIdempotencyKeyUntilDetailsChange() = runTest(dispatcher) {
        start = MockResponse().setResponseCode(503).setBody("""{"error":{"code":"unavailable","message":"${BagCheckoutOptions.OFF_MESSAGE}","fields":{}}}""")
        val m = ready()
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 1 && !m.isBusy }
        assertEquals(BagCheckoutOptions.OFF_MESSAGE, m.placeError)
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 2 && !m.isBusy }
        m.line1 = "14 Allen Avenue"
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 3 && !m.isBusy }
        val keys = bodiesFor("/api/checkout").map { Regex("\"idempotencyKey\":\"([^\"]+)\"").find(it)!!.groupValues[1] }
        assertEquals(keys[0], keys[1])
        assertNotEquals(keys[1], keys[2])
    }

    @Test fun paymentsOffNeverPosts() = runTest(dispatcher) {
        options = MockResponse().setBody("""{"mode":"off","provider":"off","currencies":[]}""")
        val m = ready()
        assertTrue(m.paymentsClosed)
        m.pay()
        waitFor { m.placeError != null }
        assertEquals(BagCheckoutOptions.OFF_MESSAGE, m.placeError)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun aServerWithVatStillChargesIt() = runTest(dispatcher) {
        options = MockResponse().setBody("""{"mode":"live","provider":"paystack","currencies":["NGN"],"charges":{"vatRateBps":750,"buyerFeeBps":200,"buyerFeeMinMinor":10000,"buyerFeeMaxMinor":250000}}""")
        val m = ready()
        assertEquals(174_420L, m.charges?.vatMinor) // 7.5% of the pieces and the fee
        assertEquals(2_280_000 + 450_000 + 45_600 + 174_420, m.totalMinor)
    }

    // region Promo codes

    private val unknownCode = "That code doesn't work for the shops in your cart."

    /** A server with codes that take [off] off Acme's pieces; any other word is refused. */
    private fun promoServer(vararg off: Pair<String, Int>, refusal: String = unknownCode) {
        promoThere = 405
        promoAnswer = { codes ->
            // One code per shop: the one that saves more.
            val best = codes.mapNotNull { c -> off.firstOrNull { it.first == c } }.maxByOrNull { it.second }
            val applied = best?.let { """{"brandId":"brd_acme","brandName":"Acme Studio","code":"${it.first}","label":"10% off","discountMinor":${it.second},"lines":[{"variantId":"var_tee_m","discountMinor":${it.second}}]}""" }.orEmpty()
            val refused = codes.filter { it != best?.first }.joinToString(",") { """{"code":"$it","message":"$refusal"}""" }
            MockResponse().setBody("""{"applied":[$applied],"refused":[$refused],"discountMinor":${best?.second ?: 0}}""")
        }
    }

    private fun promoAsks() = synchronized(requests) { requests.filter { it.first.path == "/api/checkout/promo" }.map { it.first.method to it.second } }

    private suspend fun CheckoutModel.type(code: String) {
        openPromo()
        typePromo(code)
        applyPromoNow()
    }

    @Test fun aServerWithoutPromoCodesShowsNoLine() = runTest(dispatcher) {
        val m = ready()
        m.refreshPromos()
        assertEquals(false, m.promoSupported)
        assertFalse(m.showsPromoEntry)
        m.refreshPromos()
        assertEquals(listOf("GET"), promoAsks().map { it.first }) // asked once
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        val body = bodiesFor("/api/checkout").single()
        assertFalse(body, body.contains("promoCodes")) // an older server doesn't know the field
    }

    @Test fun aFaultIsNoAnswerSoTheNextCheckoutAsksAgain() = runTest(dispatcher) {
        promoThere = 503
        val m = ready()
        m.refreshPromos()
        assertNull(m.promoSupported)
        assertFalse(m.showsPromoEntry)
        promoServer("WELCOME10" to 228_000)
        m.refreshPromos()
        assertTrue(m.showsPromoEntry)
        assertEquals(true, newModel().promoSupported) // known from now on: the line is there at once
    }

    @Test fun aCodeComesOffThePiecesBeforeTheServiceFee() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        assertTrue(m.showsPromoEntry)
        m.type("welcome 10")
        assertEquals("""{"currency":"NGN","codes":["WELCOME10"]}""", promoAsks().last().second)
        assertEquals(listOf("WELCOME10"), m.promos.map { it.code })
        assertEquals(228_000, m.discountMinor)
        assertFalse(m.promoOpen)
        assertFalse(m.showsPromoEntry) // the only shop in the bag has its code
        // 2% of ₦20,520, not of ₦22,800; delivery is never discounted.
        assertEquals(41_040L, m.charges?.serviceFeeMinor)
        assertEquals(2_052_000 + 450_000 + 41_040, m.totalMinor)
        assertEquals("Slide to pay · " + Formatters.price(2_543_040, "NGN"), m.payBarState.title)

        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"promoCodes\":[\"WELCOME10\"]"))
        assertTrue(body, body.contains("\"expectedTotalMinor\":2543040"))
        // Looked for, applied, and asked about once more right before paying.
        assertEquals(listOf("GET", "POST", "POST"), promoAsks().map { it.first })
    }

    @Test fun aRefusedCodeSaysWhyAndChangesNothing() = runTest(dispatcher) {
        promoServer(refusal = "This code has ended.")
        val m = ready()
        m.refreshPromos()
        val total = m.totalMinor
        m.type("SUMMER")
        assertEquals("This code has ended.", m.promoError)
        assertTrue(m.promoOpen)
        assertEquals("SUMMER", m.promoInput)
        assertEquals(0, m.discountMinor)
        assertEquals(total, m.totalMinor)
        // Typing again clears the reason; what can't be a code gets the server's words without asking.
        m.typePromo("AB")
        assertNull(m.promoError)
        val asked = promoAsks().size
        m.applyPromoNow()
        assertEquals(unknownCode, m.promoError)
        assertEquals(asked, promoAsks().size)
    }

    @Test fun aBetterCodeTakesThePlaceOfTheOneInUse() = runTest(dispatcher) {
        promoServer("TEN" to 228_000, "TWENTY" to 456_000)
        val m = ready()
        m.refreshPromos()
        m.type("TEN")
        // One shop, so the line is gone; a second code still goes through the same request.
        m.type("TWENTY")
        assertEquals("""{"currency":"NGN","codes":["TEN","TWENTY"]}""", promoAsks().last().second)
        assertEquals(listOf("TWENTY"), m.promos.map { it.code })
        assertNull(m.promoError)
        assertFalse(m.promoOpen)
        m.removePromo("TWENTY")
        assertEquals(0, m.discountMinor)
        assertEquals(2_775_600, m.totalMinor)
        assertTrue(m.showsPromoEntry)
    }

    @Test fun aCodeIsAskedAboutAgainWhenTheBagChanges() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        val asked = promoAsks().size
        m.refreshPromos()
        assertEquals(asked, promoAsks().size) // the same bag: nothing to ask

        cart = MockResponse().setBody(BagFixtures.CART_OK.replace("\"qty\":2", "\"qty\":1").replace("2280000", "1140000"))
        m.loadQuotes()
        promoServer("WELCOME10" to 114_000)
        m.refreshPromos()
        assertEquals(asked + 1, promoAsks().size)
        assertEquals(1_140_000, m.cart?.subtotalMinor)
        assertEquals(114_000, m.discountMinor)
        assertEquals(20_520L, m.charges?.serviceFeeMinor)
    }

    @Test fun payStopsWhenTheCodeNoLongerWorks() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        promoServer(refusal = "This code has been used up.")
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertEquals("This code has been used up.", m.placeError)
        assertEquals("This code has been used up.", m.promoError)
        assertTrue(m.promoOpen)
        assertEquals("WELCOME10", m.promoInput)
        assertEquals(2_775_600, m.totalMinor) // the full total shows; sliding again pays it
        assertTrue(bodiesFor("/api/checkout").isEmpty())
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        assertFalse(bodiesFor("/api/checkout").single().contains("promoCodes"))
    }

    @Test fun payStopsWhenTheCodeSavesSomethingElse() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        promoServer("WELCOME10" to 100_000)
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertEquals("The total changed. Check it and slide to pay again.", m.placeError)
        assertEquals(100_000, m.discountMinor)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun aCodeTypedButNotAppliedIsTriedBeforePaying() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        m.openPromo()
        m.typePromo("WELCOME10")
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertEquals("The total changed. Check it and slide to pay again.", m.placeError)
        assertEquals(228_000, m.discountMinor)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun aRetryOfTheSameCheckoutKeepsItsCodeAndKey() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        start = MockResponse().setResponseCode(503).setBody("""{"error":{"code":"unavailable","message":"Try again.","fields":{}}}""")
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 1 && !m.isBusy }
        // The code's only use may be taken by that checkout by now: asking again would refuse it.
        promoServer(refusal = "This code has been used up.")
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 2 && !m.isBusy }
        val bodies = bodiesFor("/api/checkout")
        assertEquals(bodies[0], bodies[1])
        // Without the code it is another checkout.
        m.removePromo("WELCOME10")
        m.pay(); waitFor { bodiesFor("/api/checkout").size == 3 && !m.isBusy }
        val keys = bodiesFor("/api/checkout").map { Regex("\"idempotencyKey\":\"([^\"]+)\"").find(it)!!.groupValues[1] }
        assertNotEquals(keys[1], keys[2])
    }

    @Test fun aConflictShowsTheServersWordsAndAsksAgain() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val message = "This code has been used up."
        start = MockResponse().setResponseCode(409).setBody("""{"error":{"code":"conflict","message":"$message","fields":{"promoCodes":"$message"}}}""")
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        val asked = promoAsks().size
        m.pay()
        // Once before paying (still fine), once after the refusal.
        waitFor { m.placeError != null && promoAsks().size == asked + 2 && !m.quotes.isLoading }
        assertEquals(message, m.placeError)
    }

    @Test fun codesStayWhileTheShopperGoesBackToTheBag() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val first = ready()
        first.refreshPromos()
        first.type("WELCOME10")

        val second = ready()
        second.refreshPromos()
        assertEquals(228_000, second.discountMinor)

        // An order placed lets them go.
        start = MockResponse().setResponseCode(201).setBody(BagFixtures.checkout("paid", null))
        second.pay()
        waitFor { second.completedCheckoutId != null }
        assertTrue(BagPromoCheck.kept.isEmpty())
    }

    private val uncheckedCode = "Your promo code couldn't be checked. Try again, or remove it."
    private val tooMany = MockResponse().setResponseCode(429).setBody("""{"error":{"code":"rate_limited","message":"Too many tries. Wait a moment and try again."}}""")

    @Test fun aKeptCodeThatCannotBeCheckedStopsTheOrder() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val first = ready()
        first.refreshPromos()
        first.type("WELCOME10")

        // Back from the bag: a new checkout, and the server can't answer about the code.
        promoAnswer = { tooMany }
        val m = ready()
        m.refreshPromos()
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertEquals(uncheckedCode, m.placeError)
        assertTrue("never placed at the full price without a word", bodiesFor("/api/checkout").isEmpty())
        assertTrue(m.promosUnchecked)
        assertEquals(listOf(BagPromoCheck.Row("WELCOME10", null)), m.promoRows) // there to be seen, and to be taken off
        assertFalse(m.showsPromoEntry) // the only shop in the bag has its code

        // It answers again: the lower total shows before anything is paid.
        promoServer("WELCOME10" to 228_000)
        m.pay()
        waitFor { m.placeError != uncheckedCode && !m.isBusy }
        assertEquals("The total changed. Check it and slide to pay again.", m.placeError)
        assertEquals(228_000, m.discountMinor)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"promoCodes\":[\"WELCOME10\"]"))
        assertTrue(body, body.contains("\"expectedTotalMinor\":2543040"))
    }

    @Test fun aCodeThatCannotBeCheckedCanBeTakenOff() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        BagPromoCheck.kept = listOf("WELCOME10")
        promoAnswer = { tooMany }
        val m = ready()
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertEquals(uncheckedCode, m.placeError)
        m.removePromo("WELCOME10")
        assertFalse(m.promosUnchecked)
        assertTrue(BagPromoCheck.kept.isEmpty())
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        val body = bodiesFor("/api/checkout").single()
        assertFalse(body, body.contains("promoCodes"))
        assertTrue(body, body.contains("\"expectedTotalMinor\":2775600"))
    }

    @Test fun aKeptCodeThatNoLongerWorksIsSaidBeforePaying() = runTest(dispatcher) {
        promoServer(refusal = "This code has ended.")
        BagPromoCheck.kept = listOf("WELCOME10")
        val m = ready()
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        // The total is the same, but they count on the code.
        assertEquals("This code has ended.", m.placeError)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying } // said once
        assertEquals(1, bodiesFor("/api/checkout").size)
    }

    @Test fun aPricedCodeIsNotHeldUpByAFailedCheck() = runTest(dispatcher) {
        promoServer("WELCOME10" to 228_000)
        val m = ready()
        m.refreshPromos()
        m.type("WELCOME10")
        promoAnswer = { tooMany }
        m.pay()
        waitFor { m.phase == CheckoutModel.Phase.Paying }
        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"promoCodes\":[\"WELCOME10\"]")) // the server checks it and the total itself
    }

    @Test fun signedOutWithAKeptCodeAsksToSignIn() = runTest(dispatcher) {
        promoServer()
        BagPromoCheck.kept = listOf("WELCOME10")
        promoAnswer = { MockResponse().setResponseCode(401).setBody("""{"error":{"code":"unauthorized","message":"Sign in to continue."}}""") }
        val m = ready()
        m.refreshPromos()
        assertFalse(m.needsSignIn) // asked in the background it says nothing
        assertFalse(m.promosUnchecked)
        m.pay()
        waitFor { m.placeError != null && !m.isBusy }
        assertTrue(m.needsSignIn)
        assertEquals("Sign in again to continue with your order.", m.placeError)
        assertTrue(bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun aWordTwoShopsBothUseIsOneRow() {
        fun at(brand: String, code: String, minor: Int) = BagPromoCheck.Applied(brandId = brand, code = code, discountMinor = minor)
        val applied = listOf(at("b1", "SAVE10", 350_000), at("b2", "SAVE10", 100_000), at("b3", "TEE", 50_000))
        assertEquals(listOf(BagPromoCheck.Row("SAVE10", 450_000), BagPromoCheck.Row("TEE", 50_000)), BagPromoCheck.rows(listOf("SAVE10", "TEE"), applied))
        assertEquals(listOf(BagPromoCheck.Row("SAVE10", null)), BagPromoCheck.rows(listOf("SAVE10"), null))
    }

    /** "View order status" stays while a retry can't reach the server, and goes once it answers. */
    @Test fun anEarlierCheckoutStaysOnOfferUntilTheServerAnswers() = runTest(dispatcher) {
        val m = ready()
        m.pay(); waitFor { m.phase == CheckoutModel.Phase.Paying }
        m.paymentPageClosed()
        waitFor(20_000) { m.pendingCheckoutId != null && !m.isBusy }
        val pending = m.pendingCheckoutId
        start = MockResponse().setResponseCode(503).setBody("""{"error":{"code":"unavailable","message":"Try again.","fields":{}}}""")
        m.pay(); waitFor { m.placeError != null && !m.isBusy }
        assertEquals(pending, m.pendingCheckoutId)
        start = MockResponse().setResponseCode(201).setBody(BagFixtures.checkout("paid", null))
        m.pay(); waitFor { m.completedCheckoutId != null }
        assertNull(m.pendingCheckoutId)
    }

    @Test fun aDiscountNeverTakesMoreThanThePieces() = runTest(dispatcher) {
        promoServer("HUGE" to 9_000_000)
        val m = ready()
        m.refreshPromos()
        m.type("HUGE")
        assertEquals(2_280_000, m.discountMinor)
        assertEquals(450_000, m.totalMinor) // nothing left to charge a fee on
    }

    // endregion

    // region Live courier delivery

    @Test fun courierBrandWaitsForTheAddressThenOffersCouriers() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        assertEquals(listOf("brd_acme"), m.courierBrandIds)
        assertEquals(BagCourierState.WaitingForAddress, m.courierState("brd_acme"))
        assertNull(m.shippingMinor)
        assertNull(m.totalMinor)
        assertTrue(m.shippingAfterAddress)
        assertEquals("Acme Studio ships by courier, priced once your address is in.", m.shippingBlock)
        assertNull(m.courierRequest)
        // The fee is known before delivery is.
        assertEquals(45_600L, m.charges?.serviceFeeMinor)

        m.fillNigeria()
        assertEquals(BagCourierState.Loading, m.courierState("brd_acme"))
        m.loadCourierQuotes()
        val quoteBody = bodiesFor("/api/shipping/quote").single()
        // The address goes exactly as Pay sends shipTo, so the price held is the one charged.
        assertTrue(quoteBody, quoteBody.contains("\"address\":{\"name\":\"Ada Obi\",\"phone\":\"+234 8031234567\",\"line1\":\"12 Allen Avenue, Flat 3\",\"city\":\"Ikeja, Lagos\"}"))
        assertTrue(quoteBody, quoteBody.contains("\"groups\":[{\"brandId\":\"brd_acme\",\"lines\":[{\"productId\":\"prd_tee\",\"variantId\":\"var_tee_m\",\"qty\":2}]}]"))
        assertTrue(quoteBody, quoteBody.contains("\"to\":\"NG\""))
        assertFalse(quoteBody, quoteBody.contains("postcode"))

        assertEquals(BagCourierState.Ready, m.courierState("brd_acme"))
        val q = m.quote("brd_acme")!!
        assertEquals(listOf("c:gig:standard", "c:dhl:express", "pickup"), q.options.map { it.optionKey })
        assertEquals(310_000, q.options[0].priceMinor)
        assertEquals("Acme Studio", q.brandName)
        assertEquals(listOf("Standard", "Express", "Acme store, Yaba"), q.options.map { it.title })
        assertEquals("Within 2 days", q.options[0].detailNote)
        assertEquals("1 business day in transit", q.options[1].detailNote)
        assertEquals(listOf("via GIG Logistics", "via DHL", null), q.options.map { it.viaText })
        assertEquals("c:gig:standard", m.option("brd_acme")?.optionKey)
        assertEquals(310_000, m.shippingMinor)
        assertEquals(2_280_000 + 310_000 + 45_600, m.totalMinor)
        assertNull(m.shippingBlock)

        m.choose("brd_acme", "c:dhl:express")
        assertEquals(2_280_000 + 520_000 + 45_600, m.totalMinor)
        m.pay()
        waitFor { bodiesFor("/api/checkout").size == 1 }
        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"shipping\":[{\"brandId\":\"brd_acme\",\"service\":\"express\",\"option\":\"c:dhl:express\"}]"))
        assertTrue(body, body.contains("\"expectedTotalMinor\":${2_280_000 + 520_000 + 45_600}"))
    }

    @Test fun addressChangeDropsTheOldCourierAnswer() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = ready()
        m.loadCourierQuotes()
        assertEquals(BagCourierState.Ready, m.courierState("brd_acme"))
        m.line1 = "1 Broad Street"
        assertEquals(BagCourierState.Loading, m.courierState("brd_acme"))
        assertNull(m.shippingMinor)
    }

    @Test fun courierWithoutAPriceLeavesStorePickup() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        shippingQuote = MockResponse().setBody(BagFixtures.COURIER_FAILED)
        val m = ready()
        m.loadCourierQuotes()
        assertEquals(BagCourierState.Ready, m.courierState("brd_acme"))
        assertEquals("pickup", m.option("brd_acme")?.service)
        assertEquals(BagFixtures.COURIER_UNPRICED, m.quote("brd_acme")?.reason)
        assertEquals(0, m.shippingMinor)
        assertEquals(2_280_000 + 45_600, m.totalMinor)
        assertNull(m.shippingBlock)
    }

    @Test fun courierBlockedWithReason() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        shippingQuote = MockResponse().setBody(BagFixtures.COURIER_FAILED.replace("\"unavailable\":false", "\"unavailable\":true").replace("\"available\":true", "\"available\":false"))
        val m = ready()
        m.loadCourierQuotes()
        assertNull(m.option("brd_acme"))
        assertEquals("Acme Studio ships by courier. ${BagFixtures.COURIER_UNPRICED}", m.shippingBlock)
    }

    @Test fun courierRequestFailureOffersRetry() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        shippingQuote = MockResponse().setResponseCode(500).setBody("""{"error":{"code":"internal","message":"Something went wrong.","fields":{}}}""")
        val m = ready()
        m.loadCourierQuotes()
        val state = m.courierState("brd_acme")
        assertTrue(state.toString(), state is BagCourierState.Failed)
        assertEquals("Couldn't get courier prices for Acme Studio. Retry to continue.", m.shippingBlock)
        shippingQuote = MockResponse().setBody(BagFixtures.COURIER_QUOTE)
        m.loadCourierQuotes()
        assertEquals(BagCourierState.Ready, m.courierState("brd_acme"))
    }

    @Test fun paymentNoteNamesTheProviderInTheRightPossessive() = runTest(dispatcher) {
        val paystack = newModel()
        paystack.loadOptions()
        assertEquals("You pay on Paystack's secure page. Card details are typed there, never in Yard.", paystack.paymentPageNote)
        BagCheckoutOptions.cached = null
        options = MockResponse().setBody("""{"mode":"live","provider":"bachs","currencies":["NGN"]}""")
        val bachs = newModel()
        bachs.loadOptions()
        assertEquals("You pay on Bachs' secure page. Card details are typed there, never in Yard.", bachs.paymentPageNote)
    }

    @Test fun noCourierBrandNeverAsks() = runTest(dispatcher) {
        val m = ready()
        m.loadCourierQuotes()
        assertEquals(BagCourierState.NotCourier, m.courierState("brd_acme"))
        assertTrue(bodiesFor("/api/shipping/quote").isEmpty())
    }

    @Test fun locationFillSendsCoordinatesUntilThePlaceChanges() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        val fix = GeoFix(6.4969, 3.3537, GeoAddress("12 Bode Thomas Street, Surulere", "Lagos", "Lagos", "101283", "NG", approximate = false))
        val r = m.fillFromLocation(fix) as LocateFill.Filled
        assertEquals("Filled from your location — check it.", r.message)
        assertEquals("12 Bode Thomas Street, Surulere", m.line1)
        assertEquals("Lagos", m.city)
        assertEquals("Lagos", m.region)
        assertEquals("101283", m.postcode)
        assertEquals(6.4969, m.lat!!, 0.0)
        m.loadCourierQuotes()
        val quoteBody = bodiesFor("/api/shipping/quote").single()
        assertTrue(quoteBody, quoteBody.contains("\"lat\":6.4969,\"lng\":3.3537"))
        m.pay()
        waitFor { bodiesFor("/api/checkout").size == 1 }
        val body = bodiesFor("/api/checkout").single()
        assertTrue(body, body.contains("\"lat\":6.4969,\"lng\":3.3537"))

        // Another street in the same city keeps them; another city drops them for good.
        m.line1 = "14 Bode Thomas Street"
        assertEquals(3.3537, m.lng!!, 0.0)
        m.city = "Ibadan"
        assertNull(m.lat)
        m.city = "Lagos"
        assertNull(m.lat)
        assertFalse(m.courierKey.orEmpty().contains("lat"))
    }

    @Test fun locationInAnotherCountryFillsNothing() {
        val m = newModel()
        val fix = GeoFix(5.6, -0.19, GeoAddress("Oxford Street", "Accra", "Greater Accra", null, "GH"))
        val r = m.fillFromLocation(fix)
        assertEquals(LocateFill.Refused("Your location is in Ghana, not Nigeria. Yard delivers within Nigeria only for now. Type the delivery address in Nigeria instead."), r)
        assertEquals("", m.line1)
        assertNull(m.lat)
    }

    // endregion

    // region The pay bar (PayBarState) and the locked slider's reveal

    @Test fun payBarCarriesTheTotalOnceKnown() = runTest(dispatcher) {
        val m = ready()
        val total = m.totalMinor!!
        val amount = Formatters.price(total, "NGN")
        assertEquals(PayBarState.Ready(amount), m.payBarState)
        assertEquals("Slide to pay · $amount", m.payBarState.title)
        assertEquals("Pay $amount", m.payBarState.accessibilityLabel)
    }

    @Test fun payBarLocksUntilTheCourierCanPrice() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        assertNull(m.totalMinor)
        assertEquals(CheckoutShippingBlock.CourierNeedsAddress("Acme Studio"), m.shippingBlockReason)
        assertEquals("Acme Studio ships by courier, priced once your address is in.", m.shippingBlock)
        assertEquals(PayBarState.Locked("Add your delivery address to see the total", canReveal = true), m.payBarState)
    }

    @Test fun payBarWaitsForOptionsAndSaysWhenPaymentsArePaused() = runTest(dispatcher) {
        val m = newModel()
        m.loadQuotes()
        assertEquals(PayBarState.Locked(PayBarState.OPTIONS_LOADING_MESSAGE, canReveal = true), m.payBarState)
        options = MockResponse().setBody("""{"mode":"off","provider":"off","currencies":[]}""")
        m.loadOptions()
        assertEquals(PayBarState.Locked(PayBarState.PAUSED_MESSAGE, canReveal = false), m.payBarState)
    }

    @Test fun revealShowsTheProblemsWithoutPaying() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        assertNull("no errors before a try", m.error("name"))
        m.revealPayProblems()
        assertTrue(m.attempted)
        assertEquals("the message Pay would show", "Check the highlighted details.", m.placeError)
        assertEquals("Enter your full name.", m.error("name"))
        assertEquals("no payment started", CheckoutModel.Phase.Idle, m.phase)
        assertEquals(CheckoutPart.Contact, m.firstPayProblemPart)
        m.name = "Ada Obi"
        m.phone = "0803 123 4567"
        assertEquals(CheckoutPart.Address, m.firstPayProblemPart)
        m.fillNigeria()
        m.revealPayProblems()
        assertEquals("the shipping block, as Pay says it", m.shippingBlock, m.placeError)
        assertEquals(CheckoutPart.Shipping, m.firstPayProblemPart)
        advanceUntilIdle()
        assertTrue("nothing was posted", bodiesFor("/api/checkout").isEmpty())
    }

    @Test fun anEmptyPhoneWithACompleteAddressIsNotAnAddressProblem() = runTest(dispatcher) {
        cart = MockResponse().setBody(BagFixtures.CART_COURIER)
        val m = newModel()
        m.loadOptions()
        m.loadQuotes()
        m.name = "Ada Obi"
        m.fillNigeria()
        m.phone = ""
        assertEquals(setOf("phone"), m.localErrors.keys)
        assertEquals("no phone, no courier request", CheckoutShippingBlock.CourierNeedsAddress("Acme Studio"), m.shippingBlockReason)
        assertEquals(PayBarState.Locked(PayBarState.CONTACT_MISSING_MESSAGE, canReveal = true), m.payBarState)
        assertEquals(CheckoutPart.Contact, m.firstPayProblemPart)

        m.phone = "0803 123 4567"
        m.line1 = ""
        assertEquals(PayBarState.Locked("Add your delivery address to see the total", canReveal = true), m.payBarState)
    }

    // endregion
}
