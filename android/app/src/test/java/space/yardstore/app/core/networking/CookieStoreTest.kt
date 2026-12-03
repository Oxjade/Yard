package space.yardstore.app.core.networking

import android.content.SharedPreferences
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CookieStoreTest {
    private val url = "https://yardstore.space/api/session".toHttpUrl()

    private fun cookie(header: String): Cookie = Cookie.parse(url, header)!!

    private fun names(jar: PersistentCookieJar) = jar.all().map { it.name }.toSet()

    @Test fun onlyPersistentNonAdminCookiesAreWritten() {
        val prefs = MemoryPrefs()
        val jar = PersistentCookieJar(prefs)
        jar.saveFromResponse(
            url,
            listOf(
                cookie("__Host-yard_s=shopper; Path=/; Secure; HttpOnly; Max-Age=2592000"),
                cookie("yard_b=brand; Path=/; HttpOnly; Max-Age=43200"),
                cookie("__Host-yard_a=admin; Path=/; Secure; HttpOnly; Max-Age=43200"),
                cookie("yard_a=admin; Path=/; HttpOnly; Max-Age=43200"),
                cookie("yard_oauth=binding; Path=/; HttpOnly"), // no expiry: session-only
            ),
        )
        // In memory, every cookie is sent.
        assertEquals(setOf("__Host-yard_s", "yard_b", "__Host-yard_a", "yard_a", "yard_oauth"), names(jar))
        val written = prefs.getString(PersistentCookieJar.KEY, null)!!
        assertTrue(written, written.contains("__Host-yard_s") && written.contains("yard_b"))
        assertFalse(written, written.contains("yard_a"))
        assertFalse(written, written.contains("yard_oauth"))
        // After a restart only the persistent shopper and brand cookies come back.
        assertEquals(setOf("__Host-yard_s", "yard_b"), names(PersistentCookieJar(prefs)))
    }

    @Test fun persistsRule() {
        assertTrue(CookieNames.persists(cookie("yard_s=v; Max-Age=60")))
        assertFalse(CookieNames.persists(cookie("yard_s=v")))
        assertFalse(CookieNames.persists(cookie("yard_a=v; Max-Age=60")))
        assertFalse(CookieNames.persists(cookie("__Host-yard_a=v; Path=/; Secure; Max-Age=60")))
        assertTrue(CookieNames.isAdmin("yard_a"))
        assertTrue(CookieNames.isAdmin("__Host-yard_a"))
        assertFalse(CookieNames.isAdmin("yard_ab"))
        assertFalse(CookieNames.isAdmin("yard_s"))
    }

    @Test fun anAdminCookieAnEarlierBuildWroteIsDroppedOnLoad() {
        val prefs = MemoryPrefs()
        // What builds before this one wrote: everything, the admin and a session-only cookie included.
        prefs.edit().putString(
            PersistentCookieJar.KEY,
            """[{"name":"yard_s","value":"s","expiresAt":${System.currentTimeMillis() + 60_000},"domain":"yardstore.space","path":"/","secure":true,"httpOnly":true,"hostOnly":true},""" +
                """{"name":"yard_a","value":"a","expiresAt":${System.currentTimeMillis() + 60_000},"domain":"yardstore.space","path":"/","secure":true,"httpOnly":true,"hostOnly":true},""" +
                """{"name":"yard_oauth","value":"o","expiresAt":253402300799999,"domain":"yardstore.space","path":"/","secure":true,"httpOnly":true,"hostOnly":true}]""",
        ).apply()
        val jar = PersistentCookieJar(prefs)
        assertEquals(setOf("yard_s"), names(jar))
        val rewritten = prefs.getString(PersistentCookieJar.KEY, null)!!
        assertFalse(rewritten, rewritten.contains("yard_a"))
        assertFalse(rewritten, rewritten.contains("yard_oauth"))
    }

    @Test fun deleteByNameLeavesTheRest() {
        val prefs = MemoryPrefs()
        val jar = PersistentCookieJar(prefs)
        jar.saveFromResponse(
            url,
            listOf(
                cookie("yard_s=shopper; Path=/; Max-Age=60"),
                cookie("yard_a=admin; Path=/; Max-Age=60"),
                cookie("__Host-yard_a=admin; Path=/; Secure; Max-Age=60"),
                cookie("yard_cart=c; Path=/; Max-Age=60"),
            ),
        )
        assertTrue(jar.has(CookieNames.ADMIN_COOKIES))
        assertEquals(2, jar.delete(CookieNames.ADMIN_COOKIES))
        assertFalse(jar.has(CookieNames.ADMIN_COOKIES))
        assertEquals(setOf("yard_s", "yard_cart"), names(jar))
        assertEquals(0, jar.delete(CookieNames.ADMIN_COOKIES))
        assertEquals(setOf("yard_s", "yard_cart"), names(PersistentCookieJar(prefs)))
    }
}

/** A SharedPreferences in memory (unit tests have no Android storage). */
private class MemoryPrefs : SharedPreferences {
    private val values = mutableMapOf<String, Any?>()

    override fun getAll(): MutableMap<String, *> = values.toMutableMap()
    override fun getString(key: String?, defValue: String?): String? = values[key] as? String ?: defValue
    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = values[key] as? MutableSet<String> ?: defValues
    override fun getInt(key: String?, defValue: Int): Int = values[key] as? Int ?: defValue
    override fun getLong(key: String?, defValue: Long): Long = values[key] as? Long ?: defValue
    override fun getFloat(key: String?, defValue: Float): Float = values[key] as? Float ?: defValue
    override fun getBoolean(key: String?, defValue: Boolean): Boolean = values[key] as? Boolean ?: defValue
    override fun contains(key: String?): Boolean = values.containsKey(key)
    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

    override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
        private val pending = mutableMapOf<String, Any?>()
        private val removed = mutableSetOf<String>()
        private var clear = false
        override fun putString(key: String, value: String?) = apply { pending[key] = value }
        override fun putStringSet(key: String, values: MutableSet<String>?) = apply { pending[key] = values }
        override fun putInt(key: String, value: Int) = apply { pending[key] = value }
        override fun putLong(key: String, value: Long) = apply { pending[key] = value }
        override fun putFloat(key: String, value: Float) = apply { pending[key] = value }
        override fun putBoolean(key: String, value: Boolean) = apply { pending[key] = value }
        override fun remove(key: String) = apply { removed += key }
        override fun clear() = apply { clear = true }
        override fun commit(): Boolean {
            apply()
            return true
        }
        override fun apply() {
            if (clear) values.clear()
            removed.forEach { values.remove(it) }
            values.putAll(pending)
        }
    }
}
