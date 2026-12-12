package space.yardstore.app.core.stores

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import space.yardstore.app.core.models.Session
import space.yardstore.app.core.models.Shopper
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod
import kotlin.coroutines.cancellation.CancellationException

/**
 * What [SessionStore.refresh] does after a read of GET /api/session that got no 2xx answer
 * (timeout, offline, 5xx, a proxy's 502, an unreadable body). Pure, unit-tested. Mirrors
 * `SessionRetry` in SessionStore.swift.
 *
 * Only a 2xx answer says who is signed in. A failure keeps an earlier answer; with no answer yet
 * (a cold launch while the server restarts) the app stays "connecting", never "signed out", and
 * tries again after 1, 2, 4, 8 and 15 s. After the last try it shows what it has, as before.
 */
object SessionRetry {
    /** Milliseconds before each try while the first answer is missing. */
    val DELAYS_MS: List<Long> = listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L)

    sealed interface Step {
        /** An earlier answer stands: keep showing it. */
        data object KeepState : Step
        /** A try is already waiting: nothing more to schedule. */
        data object WaitForRetry : Step
        /** Still no answer: stay "connecting" and try again after [afterMs]. */
        data class Retry(val afterMs: Long) : Step
        /** Out of tries: stop waiting and show what there is (signed out, as before). */
        data object GiveUp : Step
    }

    /**
     * [hasAnswer]: a 2xx answer (or a sign-out) came in before. [retryPending]: a try is already
     * scheduled. [triesSoFar]: tries already scheduled since the last answer.
     */
    fun afterFailure(hasAnswer: Boolean, retryPending: Boolean, triesSoFar: Int, delays: List<Long> = DELAYS_MS): Step {
        if (hasAnswer) return Step.KeepState
        if (retryPending) return Step.WaitForRetry
        if (triesSoFar < 0 || triesSoFar >= delays.size) return Step.GiveUp
        return Step.Retry(delays[triesSoFar])
    }

    /**
     * A 2xx body of GET /api/session as an answer about who is signed in, or null when it isn't
     * one: not a JSON object, or no `shopper` key (an empty body, a proxy or captive-portal page).
     * The server always sends `shopper` (an account or null).
     */
    fun answer(raw: String): Session? = try {
        val obj = YardJson.parseToJsonElement(raw) as? JsonObject
        if (obj == null || "shopper" !in obj) null else YardJson.decodeFromJsonElement(Session.serializer(), obj)
    } catch (e: Exception) {
        null
    }
}

/**
 * Who is signed in. Mirrors `Core/Stores/SessionStore.swift`. App-scoped; read it in composables
 * with `LocalSessionStore.current` (Compose state: reads recompose automatically).
 *
 * - [refresh] reads GET /api/session (the root calls it on launch and whenever the app resumes).
 *   A failed read never means "signed out": see [SessionRetry] and [isConfirmedSignedOut].
 * - [signOut] posts /api/auth/sign-out?actor=shopper and clears local state.
 * - Gate shopper-only actions with [isSignedIn], else `router.present(Route.SignIn)`.
 *
 * Call the suspend functions from the main thread (LaunchedEffect, rememberCoroutineScope, viewModelScope).
 */
class SessionStore(
    private val api: APIClient = APIClient.shared,
    private val retryDelaysMs: List<Long> = SessionRetry.DELAYS_MS,
    /**
     * Where the "connecting" retries wait: the app's main-thread scope ([space.yardstore.app.app.AppContainer]).
     * null: no retries, a failed first read shows what there is at once, as before (previews, and
     * tests that don't exercise the retries, so no timer outlives them).
     */
    private val retryScope: CoroutineScope? = null,
) {
    /** The signed-in shopper, or null. */
    var shopper: Shopper? by mutableStateOf(null)
        private set
    /** The last 2xx answer (brand membership etc.), null until the server has answered. */
    var session: Session? by mutableStateOf(null)
        private set
    /** True while a [refresh] runs. */
    var isLoading: Boolean by mutableStateOf(false)
        private set
    /**
     * True once the server answered (2xx), or once the retries after a failed first read ran out.
     * While false, show neutral "connecting" UI (skeletons), never "signed out".
     */
    var hasLoaded: Boolean by mutableStateOf(false)
        private set
    /** Last error from [refresh] (network); the previous session is kept. */
    var lastError: APIError? by mutableStateOf(null)
        private set

    private val signOutListeners = mutableListOf<suspend () -> Unit>()
    private val beforeSignOutListeners = mutableListOf<suspend () -> Unit>()
    /** The next try while the first answer is missing (see [SessionRetry]). */
    private var retryJob: Job? = null
    private var retriesSoFar: Int = 0
    /**
     * Bumped by a sign-in or sign-out: a read that started before it (a "connecting" retry, a
     * resume) carries the old cookie, so its late answer or failure is dropped.
     */
    private var generation: Int = 0

    /** A shopper is signed in. */
    val isSignedIn: Boolean get() = shopper != null

    /**
     * The server answered and nobody is signed in (not just "couldn't reach Yard"). Open sign-in
     * by itself only on this, never on a failed read.
     */
    val isConfirmedSignedOut: Boolean get() = session != null && shopper == null

    /** A try is scheduled because the first read failed (the app shows "connecting"). */
    val isRetrying: Boolean get() = retryJob != null

    /**
     * Re-reads GET /api/session. Only a 2xx answer that carries `shopper` changes who is signed in
     * (`shopper: null` = signed out). A failure keeps the previous answer; with none yet, the store
     * stays "connecting" ([hasLoaded] false) and tries again ([SessionRetry]).
     */
    suspend fun refresh() {
        val started = generation
        isLoading = true
        try {
            val raw = api.data(HTTPMethod.GET, "/api/session")
            // A sign-in or sign-out happened while this read was out: its answer is about the old cookie.
            if (started != generation) return
            val s = SessionRetry.answer(raw) ?: throw APIError.decoding(IllegalStateException("GET /api/session: no shopper key"))
            session = s
            shopper = s.shopper
            lastError = null
            hasLoaded = true
            stopRetrying()
        } catch (e: CancellationException) {
            throw e
        } catch (e: APIError) {
            // The caller went away (not a failed read): nothing to retry.
            currentCoroutineContext().ensureActive()
            if (started != generation) return
            if (!e.isCancelled) lastError = e
            readFailed()
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            if (started != generation) return
            lastError = APIError.network(e)
            readFailed()
        } finally {
            isLoading = false
        }
    }

    /** No answer from this read: keep what there is, or stay "connecting" and try again. */
    private fun readFailed() {
        when (val step = SessionRetry.afterFailure(session != null, retryJob != null, retriesSoFar, retryDelaysMs)) {
            SessionRetry.Step.KeepState -> hasLoaded = true
            SessionRetry.Step.WaitForRetry -> Unit
            is SessionRetry.Step.Retry -> {
                val scope = retryScope ?: run {
                    hasLoaded = true
                    return
                }
                retriesSoFar += 1
                retryJob = scope.launch {
                    delay(step.afterMs)
                    retryJob = null
                    refresh()
                }
            }
            SessionRetry.Step.GiveUp -> hasLoaded = true
        }
    }

    /** Ends the "connecting" retries (an answer came, or the shopper signed in or out). */
    private fun stopRetrying() {
        retryJob?.cancel()
        retryJob = null
        retriesSoFar = 0
    }

    /**
     * Call after a successful sign-in/sign-up response (the cookie is already stored): re-reads the
     * session. Ends any "connecting" retries: if this read fails too, the app shows what it has.
     */
    suspend fun didSignIn() {
        generation += 1
        stopRetrying()
        retriesSoFar = retryDelaysMs.size
        refresh()
    }

    /** Signs the shopper out on the server and locally. Never throws: the user always ends signed out. */
    suspend fun signOut() {
        // While the session cookie still works (e.g. unregistering this device's push token).
        // Best effort and time-boxed: never blocks or fails the sign-out.
        for (listener in beforeSignOutListeners.toList()) {
            try {
                withTimeoutOrNull(BEFORE_SIGN_OUT_TIMEOUT_MS) { listener() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
        try {
            api.send(HTTPMethod.POST, "/api/auth/sign-out", query = listOf("actor" to "shopper"))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The server always succeeds; a network failure still signs out locally.
        }
        generation += 1
        stopRetrying()
        shopper = null
        session = Session.signedOut
        hasLoaded = true
        for (listener in signOutListeners.toList()) {
            runCatching { listener() }
        }
        refresh()
    }

    /**
     * Runs [listener] after every sign-out (the iOS app ends Live Activities here). Features
     * register from their own code, e.g. notifications unregistering a push token.
     */
    fun addSignOutListener(listener: suspend () -> Unit) {
        signOutListeners += listener
    }

    /**
     * Runs [listener] at the start of every [signOut], before the server call, while the shopper
     * is still signed in (push: DELETE /api/devices). Each gets at most 3 s; failures are ignored.
     */
    fun addBeforeSignOutListener(listener: suspend () -> Unit) {
        beforeSignOutListeners += listener
    }

    companion object {
        const val BEFORE_SIGN_OUT_TIMEOUT_MS: Long = 3_000

        /** Previews only: a store that looks signed in (or out) without the network. */
        fun preview(signedIn: Boolean = true, photoSrc: String? = null): SessionStore {
            val store = SessionStore(APIClient.shared)
            if (signedIn) store.shopper = Shopper(id = "preview", name = "Ada Obi", email = "ada@example.com", photoSrc = photoSrc)
            store.session = Session(shopper = store.shopper)
            store.hasLoaded = true
            return store
        }
    }
}
