package space.yardstore.app.core.networking

import android.content.SharedPreferences
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import space.yardstore.app.core.models.YardJson

/** Cookie names the app treats specially (unit-tested). Mirrors YardCookies.swift. */
object CookieNames {
    /** The admin session: kept in memory only, never written to disk. */
    val ADMIN_COOKIES: Set<String> = setOf("yard_a", "__Host-yard_a")

    /** The brand (Studio) session. */
    val BRAND_COOKIES: Set<String> = setOf("yard_b", "__Host-yard_b")

    fun isAdmin(name: String): Boolean = name in ADMIN_COOKIES

    /**
     * True when [cookie] may be written to disk: a persistent cookie (it has Expires / Max-Age) that
     * isn't the admin session. Session-only cookies and the admin cookie stay in memory.
     */
    fun persists(cookie: Cookie): Boolean = cookie.persistent && !isAdmin(cookie.name)
}

/**
 * A cookie jar that persists the shopper's cookies (the session `yard_s`, the brand session, the
 * anonymous `yard_cart`) in SharedPreferences, so sign-in and the anonymous bag survive restarts.
 * The iOS app gets this from `HTTPCookieStorage.shared`.
 *
 * Only [CookieNames.persists] cookies are written: session-only cookies and the admin session
 * (`yard_a`) live in memory only, so Admin asks for sign-in again after the app restarts. The prefs
 * file is also excluded from backups and device transfers (res/xml/data_extraction_rules.xml).
 *
 * Pass `prefs = null` for an in-memory jar (unit tests, previews).
 */
class PersistentCookieJar(private val prefs: SharedPreferences?) : CookieJar {
    private val lock = Any()
    private val cookies: MutableList<Cookie> = load().toMutableList()

    init {
        // Builds before this one wrote the admin cookie and session-only cookies to disk: rewrite
        // the file without them.
        synchronized(lock) { if (prefs?.contains(KEY) == true) persist() }
    }

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        synchronized(lock) {
            for (cookie in cookies) {
                this.cookies.removeAll { it.name == cookie.name && it.domain == cookie.domain && it.path == cookie.path }
                if (cookie.expiresAt > System.currentTimeMillis()) this.cookies.add(cookie)
            }
            persist()
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> = synchronized(lock) {
        val now = System.currentTimeMillis()
        val expired = cookies.removeAll { it.expiresAt <= now }
        if (expired) persist()
        cookies.filter { it.matches(url) }
    }

    /** All cookies currently stored (for debugging and sign-out checks). */
    fun all(): List<Cookie> = synchronized(lock) { cookies.toList() }

    /** True when a cookie called one of [names] is held. */
    fun has(names: Set<String>): Boolean = synchronized(lock) { cookies.any { it.name in names } }

    /** Deletes the cookies called [names] (every domain and path); every other cookie stays. Returns how many. */
    fun delete(names: Set<String>): Int = synchronized(lock) {
        val before = cookies.size
        cookies.removeAll { it.name in names }
        val removed = before - cookies.size
        if (removed > 0) persist()
        removed
    }

    /** Removes every cookie. */
    fun clear() {
        synchronized(lock) {
            cookies.clear()
            persist()
        }
    }

    private fun load(): List<Cookie> {
        val raw = prefs?.getString(KEY, null) ?: return emptyList()
        val stored = runCatching { YardJson.decodeFromString(ListSerializer(StoredCookie.serializer()), raw) }.getOrNull()
            ?: return emptyList()
        val now = System.currentTimeMillis()
        // Never the admin cookie, nor a session-only cookie an earlier build wrote (OkHttp gives
        // those the far-future MAX_DATE expiry).
        return stored.mapNotNull { it.toCookie() }
            .filter { it.expiresAt > now && it.expiresAt < SESSION_ONLY_EXPIRY && !CookieNames.isAdmin(it.name) }
    }

    private fun persist() {
        val p = prefs ?: return
        val stored = cookies.filter(CookieNames::persists).map { StoredCookie.from(it) }
        p.edit().putString(KEY, YardJson.encodeToString(ListSerializer(StoredCookie.serializer()), stored)).apply()
    }

    @Serializable
    private data class StoredCookie(
        val name: String,
        val value: String,
        val expiresAt: Long,
        val domain: String,
        val path: String,
        val secure: Boolean,
        val httpOnly: Boolean,
        val hostOnly: Boolean,
    ) {
        fun toCookie(): Cookie? = runCatching {
            Cookie.Builder()
                .name(name)
                .value(value)
                .expiresAt(expiresAt)
                .path(path)
                .apply { if (hostOnly) hostOnlyDomain(domain) else domain(domain) }
                .apply { if (secure) secure() }
                .apply { if (httpOnly) httpOnly() }
                .build()
        }.getOrNull()

        companion object {
            fun from(c: Cookie) = StoredCookie(c.name, c.value, c.expiresAt, c.domain, c.path, c.secure, c.httpOnly, c.hostOnly)
        }
    }

    internal companion object {
        const val KEY = "yard.cookies"
        /** OkHttp's expiry for a cookie without Expires / Max-Age (HttpDate.MAX_DATE). */
        const val SESSION_ONLY_EXPIRY = 253402300799999L
    }
}
