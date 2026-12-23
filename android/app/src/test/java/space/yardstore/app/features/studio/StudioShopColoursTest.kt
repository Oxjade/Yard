package space.yardstore.app.features.studio

import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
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
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.core.ShopColoursFixtures
import space.yardstore.app.core.models.ShopColours
import space.yardstore.app.core.models.ShopHex
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import java.util.concurrent.CopyOnWriteArrayList

/** The picker's own arithmetic: hue, strength and light to and from "#rrggbb". */
class ShopHueTest {
    @Test fun everyColourComesBackTheSame() {
        val steps = listOf(0, 8, 51, 109, 128, 200, 254, 255)
        for (r in steps) for (g in steps) for (b in steps) {
            val hex = ShopHex.of(r shl 16 or (g shl 8) or b)
            assertEquals(hex, ShopHue.of(hex)!!.hex)
        }
        for (look in ShopColoursFixtures.data.looks) assertEquals(look.palette!!.main, ShopHue.of(look.palette!!.main)!!.hex)
        assertNull(ShopHue.of("#12345"))
    }

    @Test fun greyAndBlackRememberTheHue() {
        val purple = ShopHue.of("#6d19d9")!!
        assertEquals(purple.hue, ShopHue.of("#808080", before = purple)!!.hue)
        val black = ShopHue.of("#000000", before = purple)!!
        assertEquals(purple.hue, black.hue)
        assertEquals(purple.strength, black.strength)
        assertEquals(0f, ShopHue.of("#ffffff")!!.strength)
    }

    @Test fun namesAreSpoken() {
        assertEquals("Yellow", ShopHue.of("#f5ff00")!!.name)
        assertEquals("Purple", ShopHue.of("#6d19d9")!!.name)
        assertEquals("Red", ShopHue.of("#ff0000")!!.name)
        assertEquals("Red", ShopHue(359f, 1f, 1f).name)
        assertEquals("Blue", ShopHue.of("#1a3cff")!!.name)
    }

    @Test fun theCodeBoxTakesAPasteWithOrWithoutTheHash() {
        assertEquals("#F5FF00", cleanHexInput(" #F5FF00 "))
        assertEquals("f5ff00", cleanHexInput("f5ff00"))
        assertEquals("#6d19d9", cleanHexInput("#6d19d9;"))
        assertEquals("#", cleanHexInput("#"))
        assertEquals("", cleanHexInput(""))
    }
}

/** The Shop colours screen against a fake server. */
class StudioShopColoursModelTest {
    private lateinit var server: MockWebServer
    private lateinit var api: APIClient
    private val requests = CopyOnWriteArrayList<String>()
    private val puts = CopyOnWriteArrayList<String>()

    @Volatile private var coloursStatus = 200
    @Volatile private var coloursJson = ShopColoursFixtures.json
    @Volatile private var putAnswer: () -> MockResponse = { ok("""{"live":true,"version":4}""") }
    @Volatile private var previewStatus = 200
    @Volatile private var storefront = """{"draft":{"config":{"coverMediaId":"draft1"}},"live":{"version":3,"config":{"coverMediaId":"cover1","sections":[]}},"versions":[],"underReview":false}"""

    private fun ok(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
    private fun error(code: Int, message: String) = ok("""{"error":{"code":"nope","message":"$message"}}""", code)

    @Before fun setUp() {
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val url = request.requestUrl!!
                requests += "${request.method} ${request.path}"
                return when (url.encodedPath) {
                    "/api/session" -> ok("""{ "shopper": { "id": "u_1", "name": "Ada", "brands": [ { "id": "b_1", "handle": "kachi", "name": "Kachi", "role": "owner", "status": "approved", "canOpenStudio": true } ] } }""")
                    "/api/studio/session/switch" -> ok("""{"actor":"brand","profile":{"brand":{"id":"b_1","name":"Kachi"},"role":"owner","permissions":["content.publish"]}}""")
                    "/api/studio/storefront/colours" -> if (request.method == "PUT") {
                        puts += request.body.readUtf8()
                        putAnswer()
                    } else if (coloursStatus == 200) {
                        ok(coloursJson)
                    } else {
                        error(coloursStatus, "Something broke.")
                    }
                    "/api/studio/storefront/colours/preview" -> {
                        val body = ShopColoursFixtures.previewJson(ShopColours(url.queryParameter("page").orEmpty(), url.queryParameter("main").orEmpty()))
                        if (previewStatus == 200 && body != null) ok(body) else error(400, "Use a colour like #6d19d9.")
                    }
                    "/api/studio/storefront" -> ok(storefront)
                    "/api/studio/catalog/products" -> ok(
                        """{"products":[{"id":"p0","title":"No photo","status":"published"},{"id":"p1","title":"Draft tee","status":"draft","images":[{"src":"/api/media/a"}]},
                           {"id":"p2","title":"Live tee","status":"published","images":[{"src":"/api/media/b"}]}],"total":3}""",
                    )
                    else -> error(404, "Not found.")
                }
            }
        }
        server.start()
        val base = server.url("/")
        val http = APIClient.buildHttpClient(CookieJar.NO_COOKIES).newBuilder()
            .addInterceptor { chain ->
                val original = chain.request()
                chain.proceed(original.newBuilder().url(original.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()).build())
            }
            .build()
        api = APIClient(http)
    }

    @After fun tearDown() = server.shutdown()

    private suspend fun loaded(): StudioShopColoursModel {
        val session = SessionStore(api)
        session.refresh()
        val store = StudioStore(api, session, StudioPrefs { null }).also { it.sessionChanged() }
        return StudioShopColoursModel(store).also { it.load() }
    }

    private fun current(accent: String, colours: ShopColours?, live: Boolean = true) {
        val pair = colours?.let { """{"page":"${it.page}","main":"${it.main}"}""" }
        val palette = colours?.let { c -> ShopColoursFixtures.previewJson(c)?.let { YardJson.parseToJsonElement(it).let { e -> (e as kotlinx.serialization.json.JsonObject)["palette"].toString() } } }
        coloursJson = ShopColoursFixtures.json
            .replaceFirst(Regex("\"current\": .*"), """"current": {"accent":"$accent","colours":$pair,"palette":$palette},""")
            .replaceFirst("\"live\": true", "\"live\": $live")
    }

    @Test fun opensOnWhatTheShopWears() = runBlocking {
        val m = loaded()
        assertEquals(18, m.looks.size)
        assertEquals("violet", m.look?.id)
        assertNull(m.own)
        assertFalse(m.dirty)
        assertNull(m.waiting)
        // A classic look's wells show the black page and its accent.
        assertEquals(ShopColours("#080808", "#9452ff"), m.pair)
        // The live cover, and pieces with a photo, live ones first.
        assertTrue(m.cover!!.endsWith("/api/media/cover1?as=brand"))
        assertEquals(listOf("p2", "p1"), m.pieces.map { it.id })
    }

    @Test fun aShopThatIsntLiveShowsItsDraftCover() = runBlocking {
        storefront = """{"draft":{"config":{"coverPath":"/media/covers/one.jpg"}},"live":null}"""
        assertTrue(loaded().cover!!.endsWith("/media/covers/one.jpg"))
    }

    /** An uploaded cover is private until the shop is listed: only the brand may read it, so the address says so. */
    @Test fun anUploadedCoverIsReadAsTheBrand() = runBlocking {
        storefront = """{"draft":{"config":{"coverMediaId":"draft1","coverPath":"/media/covers/one.jpg"}},"live":null}"""
        assertTrue(loaded().cover!!.endsWith("/api/media/draft1?as=brand"))
    }

    @Test fun aShopWithoutACoverHasNone() = runBlocking {
        storefront = """{"draft":{"config":{}},"live":null}"""
        assertNull(loaded().cover)
    }

    @Test fun picturesFailingLeavesTheColours() = runBlocking {
        storefront = "[]"
        val m = loaded()
        assertNull(m.cover)
        assertNull(m.loadError)
        assertEquals("violet", m.look?.id)
    }

    @Test fun pickingALookAndBack() = runBlocking {
        val m = loaded()
        m.pick(ShopColoursFixtures.look("loud"))
        assertTrue(m.dirty)
        assertEquals("loud", m.look?.id)
        assertEquals(ShopColoursFixtures.palette("loud"), m.palette)
        assertEquals(ShopColours("#f5ff00", "#6d19d9"), m.pair)
        assertNull("a look needs no asking", m.waiting)
        // Another classic look is told apart by its accent.
        m.pick(ShopColoursFixtures.look("acid"))
        assertEquals("acid", m.look?.id)
        assertTrue(m.dirty)
        m.pick(ShopColoursFixtures.look("violet"))
        assertFalse(m.dirty)
    }

    @Test fun mixingStartsFromTheLookAndAsksTheServer() = runBlocking {
        val m = loaded()
        m.pick(ShopColoursFixtures.look("loud"))
        m.mix(ShopColourPart.Page, "#FFD1E8")
        assertEquals(ShopColours("#ffd1e8", "#6d19d9"), m.choice?.colours)
        m.mix(ShopColourPart.Buttons, "#0a6847")
        assertEquals(ShopColoursFixtures.own, m.own)
        assertTrue(m.ownPicked)
        assertNull(m.look)
        // Drawn at once from a guess, then in the server's colours.
        assertEquals(ShopPalette.guess(ShopColoursFixtures.own), m.palette)
        assertEquals(ShopColoursFixtures.own, m.waiting)
        m.workOut(ShopColoursFixtures.own)
        assertEquals(ShopColoursFixtures.preview(ShopColoursFixtures.own), m.palette)
        assertNull(m.waiting)
        assertTrue(requests.any { it == "GET /api/studio/storefront/colours/preview?page=%23ffd1e8&main=%230a6847" })
        // Their mix stays as a dot while they try a look, and comes back without asking again.
        m.pick(ShopColoursFixtures.look("paper"))
        assertFalse(m.ownPicked)
        assertEquals(ShopColoursFixtures.own, m.own)
        m.pickOwn()
        assertTrue(m.ownPicked)
        assertNull(m.waiting)
        // Nothing that isn't a colour gets in.
        m.mix(ShopColourPart.Page, "#12")
        assertEquals(ShopColoursFixtures.own, m.choice?.colours)
    }

    @Test fun mixingALookByHandIsThatLook() = runBlocking {
        val m = loaded()
        m.pick(ShopColoursFixtures.look("paper"))
        m.mix(ShopColourPart.Buttons, "#9452ff")
        assertEquals("grape", m.look?.id)
        assertNull(m.own)
        // Back to the classic look by hand: it is that look again, with no pair of its own.
        m.mix(ShopColourPart.Page, "#080808")
        assertEquals("violet", m.look?.id)
        assertNull(m.choice?.colours)
        assertFalse(m.dirty)
        assertNull(m.own)
    }

    @Test fun aFastFingerAsksOnce() = runBlocking {
        val m = loaded()
        val early = launch { m.workOut(ShopColours("#ffd1e8", "#0a6846")) }
        delay(StudioShopColoursModel.PREVIEW_DELAY_MS / 5)
        early.cancel()
        m.workOut(ShopColoursFixtures.own)
        assertEquals(1, requests.count { "/colours/preview" in it })
    }

    @Test fun theGuessStaysWhenTheServerCantAnswer() = runBlocking {
        previewStatus = 500
        val m = loaded()
        m.pick(ShopColoursFixtures.look("paper"))
        m.mix(ShopColourPart.Page, "#ffd1e8")
        val pair = m.choice!!.colours!!
        m.workOut(pair)
        assertEquals(ShopPalette.guess(pair), m.palette)
        assertNull(m.loadError)
    }

    @Test fun aShopsOwnMixHasADotOfItsOwn() = runBlocking {
        current("ember", ShopColoursFixtures.own)
        val m = loaded()
        assertEquals(ShopColoursFixtures.own, m.own)
        assertTrue(m.ownPicked)
        assertFalse(m.dirty)
        assertNull(m.waiting)
        assertEquals(ShopColoursFixtures.preview(ShopColoursFixtures.own), m.palette)
    }

    @Test fun savingALookSendsItsPairAndSaysSo() = runBlocking {
        val m = loaded()
        assertNull("nothing to save", m.save())
        m.pick(ShopColoursFixtures.look("loud"))
        assertEquals("Your shop has its new colours." to true, m.save())
        assertEquals("""{"accent":"violet","colours":{"page":"#f5ff00","main":"#6d19d9"}}""", puts.single())
        assertFalse(m.dirty)
        assertEquals("loud", m.look?.id)
        assertEquals(ShopColoursFixtures.palette("loud"), m.palette)
        assertFalse(m.saving)
    }

    @Test fun savingAClassicLookSendsNullColours() = runBlocking {
        current("violet", ShopColoursFixtures.own)
        val m = loaded()
        m.pick(ShopColoursFixtures.look("rose"))
        assertEquals(true, m.save()?.second)
        assertEquals("""{"accent":"rose","colours":null}""", puts.single())
        assertFalse(m.dirty)
    }

    @Test fun aShopThatIsntLiveHearsWhenTheyShow() = runBlocking {
        current("violet", null, live = false)
        putAnswer = { ok("""{"live":false,"version":null,"current":{"accent":"acid","colours":null}}""") }
        val m = loaded()
        m.pick(ShopColoursFixtures.look("acid"))
        assertEquals("Saved. They show when you publish your shop." to true, m.save())
        assertFalse(m.live)
        assertFalse(m.dirty)
        assertNotNull("drawn from the look when the answer has no palette", m.palette)
    }

    @Test fun anErrorKeepsTheChoice() = runBlocking {
        putAnswer = { error(409, "Your shop is under review. Try again when it's done.") }
        val m = loaded()
        m.pick(ShopColoursFixtures.look("cobalt"))
        assertEquals("Your shop is under review. Try again when it's done." to false, m.save())
        assertEquals("cobalt", m.look?.id)
        assertTrue(m.dirty)
        assertFalse(m.saving)
    }

    @Test fun loadingAgainAfterAnError() = runBlocking {
        coloursStatus = 500
        val m = loaded()
        assertEquals("Something broke.", m.loadError)
        assertNull(m.palette)
        coloursStatus = 200
        m.load()
        assertNull(m.loadError)
        assertNotNull(m.palette)
    }

    @Test fun aLookThatCantBeDrawnIsLeftOut() = runBlocking {
        coloursJson = """{"current":{"accent":"acid","colours":null,"palette":null},"live":true,"looks":[{"id":"x","name":"Broken","accent":"acid","colours":null,"palette":{"tone":"dark"}},
            ${YardJson.parseToJsonElement(ShopColoursFixtures.json).let { ((it as kotlinx.serialization.json.JsonObject)["looks"] as kotlinx.serialization.json.JsonArray)[1] }}]}"""
        val m = loaded()
        assertEquals(listOf("acid"), m.looks.map { it.id })
        assertNotNull(m.palette)
    }
}
