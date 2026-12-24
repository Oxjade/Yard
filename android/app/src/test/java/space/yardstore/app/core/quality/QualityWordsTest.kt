package space.yardstore.app.core.quality

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import space.yardstore.app.core.networking.APIError

/** A crash says what broke and where, and never whose. */
class QualityWordsTest {
    private fun clean(message: String?) = QualityWords.message(IllegalStateException(message))

    @Test fun theProgramsOwnWordsStay() {
        assertEquals("Cannot run on the main thread", clean("Cannot run on the main thread"))
        assertEquals("Index 12 out of bounds for length 3", clean("Index 12 out of bounds for length 3"))
        assertEquals("LazyColumn can't be measured", clean("LazyColumn can't be measured\nwith: Ada"))
    }

    @Test fun nothingOfAnyoneStays() {
        val typed = mapOf(
            "No shopper ada.obi+yard@example.com" to "No shopper …",
            "Call +234 803 123 4567 now" to "Call … now",
            "Call 0803-123-4567 now" to "Call … now",
            "Order 48213 is gone" to "Order … is gone",
            "Key \"Ada's red dress\" was already used" to "Key … was already used",
            "Unknown value 'Ada O'Brien' here" to "Unknown value … here",
            "Unknown value ‘Ada’s bag’ here" to "Unknown value … here",
            "Unfinished \"12 Bode Thomas Street" to "Unfinished …",
            "GET https://yard.example/api/search?q=red dress lagos failed" to "GET https://yard.example/api/search…",
            "Bad token eyJhbGciOiJIUzI1NiJ9abc" to "Bad token …",
            "Address(line1=12 Bode Thomas, city=Lagos) is wrong" to "Address(line1=…, city=…) is wrong",
            "Unexpected JSON token at offset 9: JSON input: {\"name\":\"Ada\"}" to "Unexpected JSON token at offset 9:",
            "Got {name: Ada}" to "Got …",
            "Cannot open /data/user/0/space.yardstore.app/files/ada.jpg" to "Cannot open …",
            "Cannot open content://media/external/images/42" to "Cannot open …",
        )
        for ((said, kept) in typed) assertEquals(kept, clean(said))
    }

    @Test fun atMostTwoHundredCharactersAndNothingWhenNothingIsLeft() {
        assertEquals(200, clean("wrong ".repeat(100).trim())!!.length)
        assertNull(clean(null))
        assertNull(clean("  "))
        assertNull(clean("\"Ada\""))
        // The server's sentence can hold a name.
        assertNull(QualityWords.message(APIError(500, "internal", "Ada's order failed")))
    }

    @Test fun theTypeInSnakeCase() {
        assertEquals("null_pointer_exception", QualityWords.code(NullPointerException()))
        assertEquals("io_exception", QualityWords.code(IOException()))
        assertEquals("api_error", QualityWords.code(APIError(500, "x", "y")))
        assertEquals("out_of_memory_error", QualityWords.code(OutOfMemoryError()))
        assertEquals("inner_error", QualityWords.code(InnerError()))
        assertEquals(40, QualityWords.snake("A".repeat(20) + "b".repeat(60))!!.length)
    }

    private class InnerError : RuntimeException()

    @Test fun theRootOfItEvenWhenItGoesInCircles() {
        val root = NullPointerException()
        assertEquals(root, QualityWords.root(RuntimeException(IllegalStateException(root))))
        val a = RuntimeException("a")
        a.initCause(RuntimeException("b", a))
        QualityWords.root(a)
        assertTrue(QualityWords.where(a)!!.isNotEmpty())
    }

    private fun frame(type: String, method: String) = StackTraceElement(type, method, "Some.kt", 12)

    @Test fun onlyYardsOwnCodeAndThreeAtMost() {
        val where = QualityWords.where(
            listOf(
                frame("java.util.ArrayList", "get"),
                frame("space.yardstore.app.features.bag.BagViewKt\$BagLines\$1\$2", "invoke"),
                frame("space.yardstore.app.features.bag.BagViewKt\$BagLines\$1", "invoke"),
                frame("androidx.compose.runtime.ComposerImpl", "doCompose"),
                frame("space.yardstore.app.core.stores.CartStore\$load\$1", "invokeSuspend"),
                frame("space.yardstore.app.core.stores.CartStore", "access\$setCart"),
                frame("space.yardstore.app.app.RootViewKt", "RootView"),
            ),
        )
        assertEquals("BagViewKt.BagLines, CartStore.load, CartStore.setCart", where)
        assertNull(QualityWords.where(listOf(frame("java.util.ArrayList", "get"))))
    }

    @Test fun aRequestSaysNothingAboutWhose() {
        assertEquals("GET /api/cart", QualityWords.api("GET", "/api/cart"))
        assertEquals("POST /api/admin/users/[id]/password-reset", QualityWords.api("POST", "/api/admin/users/9b1deb4d-3b7d-4bad/password-reset"))
        assertEquals("DELETE /api/cart/lines/[id]", QualityWords.api("DELETE", "/api/cart/lines/var_9x2"))
        assertEquals("GET /api/checkout/options", QualityWords.api("GET", "/api/checkout/options"))
    }

    @Test fun namesAReleaseBuildMadeUpAreLeftOut() {
        val where = QualityWords.where(
            listOf(
                frame("space.yardstore.app.app.a", "invoke"),
                frame("space.yardstore.app.app.b", "<init>"),
                frame("space.yardstore.app.app.RootViewKt", "c"),
                frame("space.yardstore.app.features.bag.CheckoutModel", "access\$payNow"),
                frame("space.yardstore.app.features.bag.CheckoutModel\$pay\$1", "invokeSuspend"),
            ),
        )
        assertEquals("CheckoutModel.payNow, CheckoutModel.pay", where)
    }

    @Test fun theErrorAroundALibrarysOwnNamesOurCode() {
        val inside = IOException().apply { stackTrace = arrayOf(frame("okio.Buffer", "readByte")) }
        val around = RuntimeException(inside).apply { stackTrace = arrayOf(frame("space.yardstore.app.core.Config", "init")) }
        assertEquals("Config.init", QualityWords.where(around))
    }

    @Test fun aFreezeSaysWhatTheMainThreadWasDoing() {
        val trace = """
            ----- pid 4242 at 2026-12-24 10:00:00 -----
            "Signal Catcher" daemon prio=10 tid=6 Runnable
              at space.yardstore.app.core.Other.thing(Other.kt:1)

            "main" prio=5 tid=1 Native
              | group="main" sCount=1 ucsCount=0 flags=1 obj=0x72e5a4a8 self=0xb400007b1c810be0
              native: #00 pc 000000000009ca68  /apex/com.android.runtime/lib64/bionic/libc.so (__epoll_pwait+8)
              at android.os.MessageQueue.nativePollOnce(Native method)
              at space.yardstore.app.features.home.HomeModel.sort(HomeModel.kt:120)
              - waiting to lock <0x0f2a1b3c>
              at space.yardstore.app.features.home.HomeViewKt${'$'}HomeFeed${'$'}1.invoke(HomeView.kt:88)

            "OkHttp" prio=5 tid=20 Native
              at space.yardstore.app.core.networking.APIClient.execute(APIClient.kt:203)
        """.trimIndent()
        assertEquals("HomeModel.sort, HomeViewKt.HomeFeed", QualityWords.whereInTrace(trace.lineSequence()))
        assertNull(QualityWords.whereInTrace(sequenceOf("nothing here")))
    }

    @Test fun theVersion() {
        assertEquals("1.4.0 (12)", QualityWords.app("1.4.0", 12))
        assertEquals("1.4.0-beta (12)", QualityWords.app("1.4.0-beta+é", 12))
        assertFalse(QualityWords.app("1".repeat(40), 1).length > 24)
    }
}
