package space.yardstore.app.app

import android.content.Context
import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import space.yardstore.app.core.AppearanceStore
import space.yardstore.app.core.Config
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.AppAttestChallenge
import space.yardstore.app.core.networking.AppAttestConfig
import space.yardstore.app.core.networking.AppAttestor
import space.yardstore.app.core.networking.PlayIntegrityTokenSource
import space.yardstore.app.core.networking.PersistentCookieJar
import space.yardstore.app.core.quality.QualityCenter
import space.yardstore.app.core.quality.QualityCrashes
import space.yardstore.app.core.stores.CartStore
import space.yardstore.app.core.stores.FollowStore
import space.yardstore.app.core.stores.SavedStore
import space.yardstore.app.core.stores.SessionStore
import space.yardstore.app.designsystem.components.ToastCenter
import space.yardstore.app.features.home.HomeSeenStore
import space.yardstore.app.features.studio.StudioStore
import space.yardstore.app.features.admin.AdminStore
import space.yardstore.app.features.you.YouRegion

/**
 * The app-scoped objects, created once in `YardApp` (iOS: the `@State` stores in `YardApp`).
 * No DI framework: screens read the stores through CompositionLocals (`LocalSessionStore` …)
 * and the API through `APIClient.shared`.
 */
class AppContainer(context: Context, crashes: QualityCrashes? = null) {
    val cookieJar = PersistentCookieJar(Config.preferences)
    val api: APIClient = APIClient(APIClient.buildHttpClient(cookieJar)).also { APIClient.install(it) }
    /**
     * Where the app works well and where people run into trouble (core/quality, Docs/quality.md).
     * Early here, so that it hears about every request. Its work is done one thing at a time on a background thread.
     */
    val quality = QualityCenter.create(
        context,
        api,
        CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1)),
        crashes,
    ).also { api.watcher = it }

    init {
        // App attestation (docs/APP.md "App attestation"): Play Integrity on the protected calls.
        // Without Play services the source just yields no token and requests go without the header.
        runCatching { PlayIntegrityTokenSource(context) }.getOrNull()?.let { source ->
            api.attestor = AppAttestor(
                source = source,
                fetchConfig = { api.get<AppAttestConfig>("/api/app/attest/config") },
                fetchChallenge = { api.post<AppAttestChallenge>("/api/app/attest/challenge", body = mapOf("purpose" to "request")) },
            )
        }
    }

    /** App-lifetime work that must not die with the activity (e.g. consuming a one-time sign-in link). */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** Retries a failed first session read on [appScope] ("connecting", never a false "signed out"). */
    val session = SessionStore(api, retryScope = appScope)
    /** Studio mode: the brand session, the active brand, the remembered mode (features/studio). */
    val studio = StudioStore(api, session)
    /** Admin mode inside Studio: the admin session (cookie yard_a) and its permissions (features/admin). */
    val admin = AdminStore(api, session)
    /** Restores the stored ship-to country before the first cart load (iOS `YouRegion.restore`). */
    val cart = CartStore(api).also { YouRegion.restore(it) }
    val follows = FollowStore(api)
    val saved = SavedStore(api)
    val router = Router()
    val toast = ToastCenter()
    val appearance = AppearanceStore(context)
    /**
     * What Yard learns about what the shopper likes, and the funnel steps (core/activity,
     * Docs/activity.md). Batches are made and sent one at a time on a background thread.
     */
    val activity = ActivityCenter(
        api,
        CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1)),
        saveScope = appScope,
        onCleared = { HomeSeenStore.shared.clear() },
        onPicks = { HomeSeenStore.shared.personalPicks(it) },
    )
    /** The route on top of each tab's stack, kept by `RootView` (for app-level link handling). */
    val tabTops = TabTopRoutes()
}

/**
 * What each tab's stack shows on top, as far as the app shell needs to know: the
 * [Route.OrderConfirmation] (with its checkout id), [Route.Checkout] or [Route.Welcome]; any other
 * screen or the tab root is null. `RootView` keeps it current, and asks sellers nothing over these;
 * `MainActivity` reads it to de-duplicate links.
 */
class TabTopRoutes {
    private val tops = mutableStateMapOf<AppTab, Route?>()

    operator fun get(tab: AppTab): Route? = tops[tab]

    /** The top route of every tab whose stack exists. */
    val all: Collection<Route?> get() = tops.values.toList()

    internal fun set(tab: AppTab, route: Route?) {
        tops[tab] = route
    }

    internal fun remove(tab: AppTab) {
        tops.remove(tab)
    }
}
