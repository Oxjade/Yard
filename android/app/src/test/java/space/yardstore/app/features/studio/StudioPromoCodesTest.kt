package space.yardstore.app.features.studio

import kotlinx.coroutines.runBlocking
import okhttp3.CookieJar
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.stores.SessionStore
import java.time.Instant
import java.time.ZoneId

private const val PROMOTION = """{"id":"pc_1","code":"NIGHTBUS15","note":"For the newsletter","discountType":"percentage","value":15,"scope":"collection","collectionIds":["col_1"],"productIds":[],
 "startsOn":"2026-12-01","endsOn":null,"usageLimit":200,"oncePerCustomer":true,"paused":false,"used":0,"savedMinor":0,"salesMinor":0,"currency":"NGN","status":"active","createdAt":"2026-11-28T10:00:00.000Z"}"""

private val fixed = StudioPromoCode("pc_2", "JANUARY", discountType = "fixed", value = 250_050, scopeName = "all", startsOn = "2027-01-04", endsOn = "2027-01-31", currency = "NGN", statusName = "scheduled")

/** The rules of Studio's promo codes: reading them, the form, what is sent, days and words. */
class StudioPromoCodeRulesTest {
    private val today = "2026-12-29"
    private val new = StudioPromoCodeRules.newForm(today).copy(code = "NIGHTBUS15")
    private val saved = YardJson.decodeFromString(StudioPromoCode.serializer(), PROMOTION)

    private fun errors(f: StudioPromoCodeForm, changing: StudioPromoCode? = null, others: List<StudioPromoCode> = emptyList()) =
        StudioPromoCodeRules.validate(f, changing, others, today, "NGN")

    // region Reading

    @Test fun readsTheServersShape() {
        assertEquals("NIGHTBUS15", saved.code)
        assertEquals(StudioPromoCode.Discount.Percentage, saved.discount)
        assertEquals(StudioPromoCode.Scope.Collection, saved.scope)
        assertEquals(StudioPromoCode.Status.Active, saved.status)
        assertNull(saved.endsOn)
        assertEquals(200, saved.usageLimit)
        assertTrue(saved.isReadable)
    }

    @Test fun readsLenientlyAndLeavesOutWhatItDoesntKnow() {
        val page = YardJson.decodeFromString(
            StudioPromoCodesPage.serializer(),
            """{"promotions":[
              {"id":"a","code":"BARE10","discountType":"percentage","value":10,"scope":"all","startsOn":"2026-12-01","paused":true,"surprise":{"x":1}},
              {"id":"b","code":"BOGO","discountType":"buy_one_get_one","value":1,"scope":"all","startsOn":"2026-12-01"},
              {"id":"c","code":"VIP","discountType":"fixed","value":1000,"scope":"followers","startsOn":"2026-12-01"},
              {"id":"d","code":"LATER","discountType":"fixed","value":1000,"scope":"all","startsOn":"2026-12-01","status":"something_new"}
            ]}""",
        )
        assertNull(page.canEdit)
        assertEquals(listOf("BARE10", "LATER"), page.promotions.filter { it.isReadable }.map { it.code })
        // No status, or one this app doesn't know: the pause says it.
        assertEquals(StudioPromoCode.Status.Paused, page.promotions[0].status)
        assertEquals(StudioPromoCode.Status.Active, page.promotions[3].status)
        assertEquals(0, YardJson.decodeFromString(StudioPromoCodesPage.serializer(), "{}").promotions.size)
    }

    @Test fun ownersAndAdminsWriteWhenTheServerDoesntSay() {
        assertTrue(StudioPromoCodeRules.canEdit(null, "owner"))
        assertTrue(StudioPromoCodeRules.canEdit(null, "admin"))
        for (role in listOf("editor", "finance", "viewer", null)) assertFalse(StudioPromoCodeRules.canEdit(null, role))
        assertFalse(StudioPromoCodeRules.canEdit(false, "owner"))
        assertTrue(StudioPromoCodeRules.canEdit(true, "viewer"))
        assertEquals("Your role (Viewer) can't change promo codes. Ask an owner or admin.", StudioShippingRules.roleCantSentence("viewer", "promo codes"))
        assertEquals("Your role (Viewer) can't change shipping settings. Ask an owner or admin.", StudioShippingRules.roleCantSentence("viewer"))
    }

    // endregion

    // region The form

    @Test fun aNewFormStartsTodayWithTenPercentOffEverything() {
        val f = StudioPromoCodeRules.newForm(today)
        assertEquals("10", f.value)
        assertEquals(today, f.startsOn)
        assertTrue(f.noEnd && f.oncePerCustomer && !f.isLimited && !f.paused)
        assertEquals(setOf("code"), errors(f).keys)
        assertTrue(errors(new).isEmpty())
    }

    @Test fun codeRules() {
        assertEquals("Enter a code shoppers will type at checkout.", errors(new.copy(code = " "))["code"])
        assertEquals("Use 3 to 20 letters or numbers, no spaces.", errors(new.copy(code = "AB"))["code"])
        assertNull(errors(new.copy(code = "ABC"))["code"])
        assertEquals("You already have a promotion with this code.", errors(new, others = listOf(saved))["code"])
        assertNull("its own code is no clash", errors(StudioPromoCodeRules.form(saved, "NGN"), saved, listOf(saved))["code"])
    }

    @Test fun discountRules() {
        for (bad in listOf("", "0", "91", "12.5", "-5", "ten")) {
            assertEquals(bad, "Enter a whole percentage from 1 to 90.", errors(new.copy(value = bad))["value"])
        }
        for (good in listOf("1", "90", " 15 ")) assertNull(good, errors(new.copy(value = good))["value"])
        val money = StudioPromoCodeRules.withDiscount(new, StudioPromoCode.Discount.Fixed)
        assertEquals("a new kind of discount starts empty", "", money.value)
        for (bad in listOf("", "0", "1.234", "abc")) assertEquals(bad, "Enter an amount in NGN, more than 0.", errors(money.copy(value = bad))["value"])
        assertEquals("That's too much for one code.", errors(money.copy(value = "20,000,001"))["value"])
        assertEquals(500_000L, StudioPromoCodeRules.value(money.copy(value = "5,000"), "NGN"))
        assertEquals(500_050L, StudioPromoCodeRules.value(money.copy(value = "5000.50"), "NGN"))
        assertEquals("10", StudioPromoCodeRules.withDiscount(money, StudioPromoCode.Discount.Percentage).value)
    }

    @Test fun whatItAppliesTo() {
        assertEquals("Choose a collection.", errors(new.copy(scope = StudioPromoCode.Scope.Collection))["collectionIds"])
        assertEquals("Choose at least one product.", errors(new.copy(scope = StudioPromoCode.Scope.Products))["productIds"])
        assertEquals("Choose at most 500 products.", errors(new.copy(scope = StudioPromoCode.Scope.Products, productIds = List(501) { "p_$it" }))["productIds"])
        assertTrue(errors(new.copy(scope = StudioPromoCode.Scope.Collection, collectionId = "col_1")).isEmpty())
    }

    @Test fun days() {
        assertEquals("Start today or later.", errors(new.copy(startsOn = "2026-12-28", endsOn = "2026-12-28"))["startsOn"])
        assertNull("a code that began earlier stays", errors(StudioPromoCodeRules.form(saved, "NGN"), saved)["startsOn"])
        assertEquals("The end date can't be before the start date.", errors(new.copy(noEnd = false, endsOn = "2026-12-28"))["endsOn"])
        assertNull("one day is fine", errors(new.copy(noEnd = false, endsOn = today))["endsOn"])
        // Moving the first day past the last takes it along.
        assertEquals("2027-01-10", StudioPromoCodeRules.settled(new.copy(noEnd = false, startsOn = "2027-01-10", endsOn = "2027-01-05")).endsOn)
        assertEquals("2027-01-05", StudioPromoCodeRules.settled(new.copy(startsOn = "2027-01-01", endsOn = "2027-01-05")).endsOn)
    }

    @Test fun limitsAndNote() {
        assertTrue("off: whatever was typed is ignored", errors(new.copy(usageLimit = "")).isEmpty())
        assertEquals("Allow at least 1 use.", errors(new.copy(isLimited = true, usageLimit = ""))["usageLimit"])
        assertEquals("Allow at least 1 use.", errors(new.copy(isLimited = true, usageLimit = "0"))["usageLimit"])
        assertEquals("Allow at most 1,000,000 uses, or leave it with no limit.", errors(new.copy(isLimited = true, usageLimit = "1000001"))["usageLimit"])
        val used = saved.copy(used = 12)
        val f = StudioPromoCodeRules.form(used, "NGN")
        assertEquals("It's been used 12 times already, so the limit can't go below that.", errors(f.copy(usageLimit = "11"), used)["usageLimit"])
        assertNull(errors(f.copy(usageLimit = "12"), used)["usageLimit"])
        assertEquals("Keep the note to 80 characters or fewer.", errors(new.copy(note = "x".repeat(81)))["note"])
    }

    @Test fun onceUsedOnlyTheRestIsChecked() {
        val used = saved.copy(used = 3)
        assertTrue(StudioPromoCodeRules.isLocked(used))
        assertFalse(StudioPromoCodeRules.isLocked(saved))
        assertFalse(StudioPromoCodeRules.isLocked(null))
        assertTrue(errors(StudioPromoCodeRules.form(used, "NGN").copy(code = "", value = "", collectionId = null), used).isEmpty())
    }

    // endregion

    // region What is sent

    @Test fun aNewCodeSendsEverythingWithExplicitNulls() {
        assertEquals(
            """{"code":"NIGHTBUS15","note":"","discountType":"percentage","value":10,"scope":"all","collectionIds":[],"productIds":[],"startsOn":"2026-12-29","endsOn":null,"usageLimit":null,"oncePerCustomer":true,"paused":false}""",
            StudioPromoCodeRules.body(new, null, "NGN").toString(),
        )
        val full = new.copy(
            code = "january", note = "  Radio  ", discount = StudioPromoCode.Discount.Fixed, value = "2,500", scope = StudioPromoCode.Scope.Products, collectionId = "col_1",
            productIds = listOf("p_1", "p_2"), noEnd = false, endsOn = "2027-01-31", isLimited = true, usageLimit = "50", oncePerCustomer = false,
        )
        assertEquals(
            """{"code":"JANUARY","note":"Radio","discountType":"fixed","value":250000,"scope":"products","collectionIds":[],"productIds":["p_1","p_2"],"startsOn":"2026-12-29","endsOn":"2027-01-31","usageLimit":50,"oncePerCustomer":false,"paused":false}""",
            StudioPromoCodeRules.body(full, null, "NGN").toString(),
        )
    }

    @Test fun aChangeSendsOnlyWhatChanged() {
        val f = StudioPromoCodeRules.form(saved, "NGN")
        fun sent(next: StudioPromoCodeForm, code: StudioPromoCode = saved) = StudioPromoCodeRules.body(next, code, "NGN").toString()
        assertEquals("{}", sent(f))
        assertEquals("""{"note":"Radio"}""", sent(f.copy(note = "Radio")))
        assertEquals("""{"endsOn":"2027-01-31"}""", sent(f.copy(noEnd = false, endsOn = "2027-01-31")))
        assertEquals("""{"usageLimit":null}""", sent(f.copy(isLimited = false)))
        assertEquals("""{"paused":true}""", sent(f.copy(paused = true)))
        assertEquals("""{"paused":true}""", StudioPromoCodeRules.pauseBody(true).toString())
        // One choice on the screen travels together.
        assertEquals("""{"discountType":"percentage","value":20}""", sent(f.copy(value = "20")))
        assertEquals("""{"scope":"all","collectionIds":[],"productIds":[]}""", sent(f.copy(scope = StudioPromoCode.Scope.All)))
        assertEquals("""{"code":"NIGHTBUS20","oncePerCustomer":false}""", sent(f.copy(code = "NIGHTBUS20", oncePerCustomer = false)))
        // An end date taken away is sent as null.
        assertEquals("""{"endsOn":null}""", sent(StudioPromoCodeRules.form(fixed, "NGN").copy(noEnd = true), fixed))
    }

    @Test fun aUsedCodeNeverSendsWhatIsFixed() {
        val used = saved.copy(used = 3)
        val f = StudioPromoCodeRules.form(used, "NGN").copy(code = "OTHER", value = "50", scope = StudioPromoCode.Scope.All, note = "Radio", usageLimit = "10")
        assertEquals("""{"note":"Radio","usageLimit":10}""", StudioPromoCodeRules.body(f, used, "NGN").toString())
    }

    @Test fun amountsGoThereAndBackUnchanged() {
        val f = StudioPromoCodeRules.form(fixed, "NGN")
        assertEquals("2500.50", f.value)
        assertEquals("{}", StudioPromoCodeRules.body(f, fixed, "NGN").toString())
    }

    @Test fun serverErrorsFindTheirField() {
        val (fields, other) = StudioPromoCodeRules.fieldErrors(mapOf("productIds.3" to "Not a product.", "code" to "Taken.", "discountType" to "Pick one.", "form" to "Pick one."))
        assertEquals(mapOf("productIds" to "Not a product.", "code" to "Taken."), fields)
        assertEquals(listOf("Pick one."), other)
    }

    // endregion

    // region Days and words

    @Test fun todayIsWhereTheShopIs() {
        val late = Instant.parse("2026-12-31T23:30:00Z")
        assertEquals("2027-01-01", StudioPromoDay.today(StudioPromoShop("NGN", "Africa/Lagos").zone, late))
        assertEquals("2026-12-31", StudioPromoDay.today(StudioPromoShop("USD", "America/New_York").zone, late))
        assertEquals(ZoneId.systemDefault(), StudioPromoShop("USD", "Not/AZone").zone)
    }

    @Test fun daysKeepThroughTheCalendar() {
        for (day in listOf("2026-02-28", "2026-12-31", "2027-01-01", "2028-02-29")) assertEquals(day, StudioPromoDay.iso(StudioPromoDay.millis(day)!!))
        assertNull(StudioPromoDay.millis("soon"))
        assertEquals("soon", StudioPromoDay.text("soon"))
    }

    @Test fun datesInWords() {
        assertEquals("From 1 Dec 2026", StudioPromoCodeRules.datesText(saved))
        assertEquals("4 Jan to 31 Jan 2027", StudioPromoCodeRules.datesText(fixed))
        assertEquals("20 Dec 2026 to 4 Jan 2027", StudioPromoCodeRules.datesText(fixed.copy(startsOn = "2026-12-20", endsOn = "2027-01-04")))
        assertEquals("4 Jan 2027", StudioPromoCodeRules.datesText(fixed.copy(endsOn = "2027-01-04")))
    }

    @Test fun discountScopeAndUsesInWords() {
        val collections = listOf(StudioCollection("col_1", "Night bus"))
        assertEquals("15% off", StudioPromoCodeRules.discountText(saved))
        assertEquals("₦2,500.50 off", StudioPromoCodeRules.discountText(fixed))
        assertEquals("Night bus", StudioPromoCodeRules.scopeText(saved, collections))
        assertEquals("A collection", StudioPromoCodeRules.scopeText(saved, emptyList()))
        assertEquals("All products", StudioPromoCodeRules.scopeText(fixed, collections))
        assertEquals("1 product", StudioPromoCodeRules.scopeText(fixed.copy(scopeName = "products", productIds = listOf("p")), collections))
        assertEquals("Used 0 of 200", StudioPromoCodeRules.usesText(saved))
        assertEquals("Not used yet", StudioPromoCodeRules.usesText(fixed))
        assertEquals("Used 1 time", StudioPromoCodeRules.usesText(fixed.copy(used = 1)))
        assertEquals("Used 12 times · ₦120,000 in sales", StudioPromoCodeRules.usesText(fixed.copy(used = 12, salesMinor = 12_000_000)))
    }

    @Test fun whatWorksNowComesFirst() {
        fun c(id: String, status: String, starts: String = "2026-12-01") = StudioPromoCode(id, id, discountType = "percentage", value = 10, scopeName = "all", startsOn = starts, statusName = status)
        val list = listOf(c("ended", "ended"), c("old", "active", "2026-01-01"), c("paused", "paused"), c("new", "active"), c("next", "scheduled"), c("full", "used_up", "2026-12-20"))
        assertEquals(listOf("new", "old", "next", "paused", "full", "ended"), StudioPromoCodeRules.sorted(list).map { it.id })
        assertEquals(listOf("old", "new", "next"), list.filter { StudioPromoCodeRules.canPause(it) }.map { it.id })
    }

    // endregion
}

/** The list and the form against a fake server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = android.app.Application::class)
class StudioPromoCodesModelTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    /** "METHOD path" → bodies, in order. */
    private val bodies = mutableMapOf<String, MutableList<String>>()
    private val answers = mutableMapOf<String, Pair<Int, String>>()
    private val now = Instant.parse("2026-12-29T09:00:00Z")

    @Before fun setUp() {
        answers["GET /api/studio/promotions"] = 200 to """{"promotions":[$PROMOTION],"canEdit":true}"""
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                bodies.getOrPut(key) { mutableListOf() } += request.body.readUtf8()
                return when (key) {
                    "GET /api/session" -> json("""{"shopper":{"id":"u_1","name":"Ada","email":"ada@example.com","status":"active","brands":[{"id":"b_1","handle":"kachi-studio","name":"Kachi Studio","initials":"KS","role":"owner","status":"approved","canOpenStudio":true}]}}""")
                    "POST /api/studio/session/switch" -> json("""{"actor":"brand","profile":{"userId":"u_1","name":"Ada","brand":{"id":"b_1","handle":"kachi-studio","name":"Kachi Studio"},"role":"owner","permissions":[]}}""")
                    "GET /api/studio/dashboard" -> json("""{"brand":{"id":"b_1","handle":"kachi-studio","name":"Kachi Studio","currency":"NGN","timeZone":"Africa/Lagos"}}""")
                    "GET /api/studio/catalog/collections" -> json("""{"collections":[{"id":"col_1","name":"Night bus","productIds":["p_1"]},{"id":"col_2","name":""}]}""")
                    else -> answers[key]?.let { json(it.second, it.first) } ?: json("""{"error":{"code":"not_found","message":"Not found."}}""", 404)
                }
            }
        }
        server.start()
        val base = server.url("/")
        val http = APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
            .addInterceptor { chain ->
                val r = chain.request()
                chain.proceed(r.newBuilder().url(r.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()).build())
            }
            .build()
        api = APIClient(http)
    }

    @After fun tearDown() = server.shutdown()

    private fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun store(): StudioStore = runBlocking {
        val session = SessionStore(api)
        session.refresh()
        StudioStore(api, session, StudioPrefs { null }).also { it.sessionChanged() }
    }

    private fun promotion(vararg changes: Pair<String, String>): String =
        changes.fold(PROMOTION) { s, (from, to) -> s.replace(from, to).also { assertTrue(from, it != s) } }

    @Test fun loadsCodesTheShopAndTheCollectionsTheyName() = runBlocking {
        val m = StudioPromoCodesModel(store())
        m.load()
        assertEquals(listOf("NIGHTBUS15"), m.codes!!.map { it.code })
        assertTrue(m.canEdit)
        assertEquals(StudioPromoShop("NGN", "Africa/Lagos"), m.shop)
        assertEquals(listOf(StudioCollection("col_1", "Night bus")), m.collections)
        assertNull(m.loadError)
    }

    @Test fun aReaderNeedsNoDashboard() = runBlocking {
        answers["GET /api/studio/promotions"] = 200 to """{"promotions":[],"canEdit":false}"""
        val m = StudioPromoCodesModel(store())
        m.load()
        assertFalse(m.canEdit)
        assertEquals(0, m.codes!!.size)
        assertNull(bodies["GET /api/studio/dashboard"])
    }

    @Test fun createsPutsItFirstAndSaysSo() = runBlocking {
        answers["POST /api/studio/promotions"] = 201 to """{"promotion":${promotion("pc_1" to "pc_9", "NIGHTBUS15" to "HARMATTAN")}}"""
        val m = StudioPromoCodesModel(store())
        m.load()
        val e = StudioPromoCodeEditor(m, null, m.shop!!, now)
        assertEquals("One field needs attention." to false, e.save())
        assertNull("nothing was sent", bodies["POST /api/studio/promotions"])
        assertEquals("Enter a code shoppers will type at checkout.", e.errors["code"])
        e.edit { it.copy(code = "HARMATTAN") }
        assertTrue(e.errors.isEmpty())
        assertEquals("Promo code created" to true, e.save())
        assertEquals("""{"code":"HARMATTAN","note":"","discountType":"percentage","value":10,"scope":"all","collectionIds":[],"productIds":[],"startsOn":"2026-12-29","endsOn":null,"usageLimit":null,"oncePerCustomer":true,"paused":false}""", bodies["POST /api/studio/promotions"]!!.single())
        assertEquals(listOf("HARMATTAN", "NIGHTBUS15"), m.codes!!.map { it.code })
    }

    @Test fun aServerErrorSitsOnItsFieldUntilSomethingChanges() = runBlocking {
        answers["POST /api/studio/promotions"] = 409 to """{"error":{"code":"conflict","message":"You already have a promotion with this code.","fields":{"code":"You already have a promotion with this code."}}}"""
        val m = StudioPromoCodesModel(store())
        m.load()
        val e = StudioPromoCodeEditor(m, null, m.shop!!, now)
        e.edit { it.copy(code = "SPRING") }
        assertEquals("You already have a promotion with this code." to false, e.save())
        assertEquals("You already have a promotion with this code.", e.errors["code"])
        e.edit { it.copy(code = "SPRING2") }
        assertTrue(e.errors.isEmpty())
    }

    @Test fun changesPauseAndDelete() = runBlocking {
        val path = "/api/studio/promotions/pc_1"
        answers["PATCH $path"] = 200 to """{"promotion":${promotion("\"paused\":false" to "\"paused\":true", "\"active\"" to "\"paused\"")}}"""
        answers["DELETE $path"] = 200 to """{"ok":true}"""
        val m = StudioPromoCodesModel(store())
        m.load()
        assertNull(m.setPaused(m.codes!!.first(), true))
        assertEquals("""{"paused":true}""", bodies["PATCH $path"]!!.single())
        assertEquals(StudioPromoCode.Status.Paused, m.codes!!.single().status)

        val e = StudioPromoCodeEditor(m, m.codes!!.single(), m.shop!!, now)
        assertNull("nothing changed, nothing sent", e.save())
        e.edit { it.copy(paused = false) }
        assertEquals("Promo code saved" to true, e.save())
        assertEquals("""{"paused":false}""", bodies["PATCH $path"]!!.last())

        assertEquals("Promo code deleted" to true, e.delete())
        assertEquals(0, m.codes!!.size)
        // Someone else deleted it first: gone is gone.
        m.load()
        answers.remove("DELETE $path")
        assertNull(m.delete(m.codes!!.single()))
        assertEquals(0, m.codes!!.size)
    }

    @Test fun aCodeUsedMeanwhileLocksInTheForm() = runBlocking {
        val m = StudioPromoCodesModel(store())
        m.load()
        val e = StudioPromoCodeEditor(m, m.codes!!.single(), m.shop!!, now)
        e.edit { it.copy(value = "30", note = "Radio") }
        val line = "This code has been used, so its code, discount and products can't change. Delete it and make a new one."
        answers["PATCH /api/studio/promotions/pc_1"] = 409 to """{"error":{"code":"conflict","message":"$line"}}"""
        answers["GET /api/studio/promotions"] = 200 to """{"promotions":[${promotion("\"used\":0" to "\"used\":2")}],"canEdit":true}"""
        assertEquals(line to false, e.save())
        assertTrue(e.isLocked)
        assertEquals("15", e.form.value)
        assertEquals("the rest stays as typed", "Radio", e.form.note)
        assertTrue(e.dirty)
        assertEquals("""{"note":"Radio"}""", StudioPromoCodeRules.body(e.form, e.code, "NGN").toString())
    }

    @Test fun meAsksOnceWhetherTheServerHasThem() = runBlocking {
        val older = StudioMeModel(store())
        answers.remove("GET /api/studio/promotions")
        older.load()
        assertEquals(false, older.hasPromoCodes)
        older.load()
        assertEquals(1, bodies["GET /api/studio/promotions"]!!.size)

        // An error that says nothing about it: hidden for now, asked again next time.
        val busy = StudioMeModel(store())
        answers["GET /api/studio/promotions"] = 503 to """{"error":{"code":"unavailable","message":"Yard is busy. Try again."}}"""
        busy.load()
        assertNull(busy.hasPromoCodes)
        answers["GET /api/studio/promotions"] = 200 to """{"promotions":[],"canEdit":true}"""
        busy.load()
        assertEquals(true, busy.hasPromoCodes)
    }
}
