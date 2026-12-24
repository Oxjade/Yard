package space.yardstore.app.app

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import kotlinx.coroutines.launch
import okio.Path.Companion.toOkioPath
import space.yardstore.app.core.Config
import space.yardstore.app.core.quality.QualityCrashes
import space.yardstore.app.features.liveactivity.LiveTrackingManager
import space.yardstore.app.features.notifications.YardNotificationChannels
import space.yardstore.app.features.notifications.YardPushCenter

/**
 * App entry: creates the shared stores once (iOS `YardApp`'s `@State` stores) and configures the
 * image pipeline (iOS `ImagePipeline`): Coil over the same OkHttp client (cookies +
 * `X-Yard-Client`), 25% memory cache, 300 MB disk cache.
 */
class YardApp : Application(), SingletonImageLoader.Factory {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        // First, so that a crash in what follows is heard too.
        val crashes = QualityCrashes.install(this)
        Config.init(this)
        container = AppContainer(this, crashes)
        container.quality.start()
        // Notification channels (drops, orders, messages…) and the ongoing order-tracking
        // notification (needs `container` for its sign-out listener, so after it).
        YardNotificationChannels.create(this)
        // Push: restores the FCM token and unregisters it before every sign-out.
        YardPushCenter.install(this, container.session)
        // Signing out of the app: DELETE /api/devices (above), then the brand session, then the
        // shopper's (docs/APP.md › Sessions).
        container.session.addBeforeSignOutListener { container.studio.signOutBrand() }
        // What was looked at and searched for is dropped, before and after: nothing is sent for the
        // account that is leaving, or for the next one.
        container.session.addBeforeSignOutListener { container.activity.forget() }
        container.session.addSignOutListener { container.activity.forget() }
        // Visits so far go as whoever made them (a demo account's aren't counted).
        container.session.addBeforeSignOutListener { container.quality.flush() }
        LiveTrackingManager.install(this)
        // App attestation warm-up: read the server's config and prepare Play Integrity's token
        // provider now, so sign-up and friends don't wait for it (failures are silent).
        container.appScope.launch { container.api.attestor?.warmUp() }
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { container.api.http })) }
            .memoryCache { MemoryCache.Builder().maxSizePercent(context, 0.25).build() }
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve("images").toOkioPath())
                    .maxSizeBytes(300L * 1024 * 1024)
                    .build()
            }
            .crossfade(true)
            .eventListenerFactory(container.quality.photos)
            .build()
}
