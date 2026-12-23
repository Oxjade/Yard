package space.yardstore.app.core.activity

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.registerOnLayoutRectChanged
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.requireLayoutCoordinates
import androidx.compose.ui.platform.InspectorInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.app.Route
import space.yardstore.app.designsystem.LocalScreenShown

/**
 * One visit to one screen of the shopping side: what kind of screen it is ([source]), whether it is
 * in front, and which pieces were seen on it. In front means: its tab is selected, nothing covers it
 * (Studio, a route sheet), the way in has finished, and the app is on screen. Main thread only.
 */
class ActivityPlace internal constructor(private val activity: ActivityCenter, source: ActivitySource?) {
    /** Home changes it with its tabs. */
    var source: ActivitySource? = source
        set(value) {
            if (field == value) return
            field = value
            if (front) activity.trail.entered(value)
        }

    var front: Boolean = false
        private set
    private var shown: Boolean? = null
    private var covered = false
    private var resumed = false
    private val listeners = ArrayList<(Boolean) -> Unit>()

    private val visit = SeenVisit(activity.elapsed) { id -> activity.record(ActivityEvent.seen(id, this.source)) }
    private val wake = Channel<Unit>(Channel.CONFLATED)

    internal fun shown(value: Boolean, covered: Boolean) {
        // Back to a tab (or from Studio): a new visit. Under a sheet, or the app put away for a while: the same one.
        if (value && shown == false) visit.startAgain()
        shown = value
        this.covered = covered
        update()
    }

    internal fun resumed(value: Boolean) {
        resumed = value
        update()
    }

    private fun update() {
        val now = shown == true && !covered && resumed
        if (now == front) return
        front = now
        if (now) activity.trail.entered(source)
        visit.front = now
        listeners.toList().forEach { it(now) }
        if (now) wake.trySend(Unit)
    }

    /** Calls [listener] now and whenever the screen comes to the front or stops being there. Returns how to stop. */
    fun whileInFront(listener: (Boolean) -> Unit): () -> Unit {
        listeners += listener
        listener(front)
        return { listeners.removeAll { it === listener } }
    }

    internal fun card(card: Any, productId: String, halfShown: Boolean) {
        visit.card(card, productId, halfShown)
        if (halfShown) wake.trySend(Unit)
    }

    internal fun cardGone(card: Any) = visit.gone(card)

    /** The one coroutine of a visit: asleep unless a card is waiting for its second. */
    internal suspend fun watch() {
        for (unused in wake) {
            while (true) delay(visit.due() ?: break)
        }
    }
}

/** The screen a card or button is on; null where nothing is recorded. */
val LocalActivityPlace = staticCompositionLocalOf<ActivityPlace?> { null }

/** Wraps one screen of the shopping side (`RootView`). Without a [LocalActivityCenter] it only shows [content]. */
@Composable
fun ActivityPlaceHost(source: ActivitySource?, content: @Composable () -> Unit) {
    val activity = LocalActivityCenter.current
    if (activity == null) {
        content()
        return
    }
    val place = remember(activity) { ActivityPlace(activity, source) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val shown = LocalScreenShown.current
    val covered = LocalRouter.current.sheet != null
    SideEffect { place.shown(shown, covered) }
    // Straight from the lifecycle, not through a recomposition: the last look must be recorded
    // before the app sends what it has on its way out.
    DisposableEffect(place, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) place.resumed(true)
            if (event == Lifecycle.Event.ON_PAUSE) place.resumed(false)
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            place.resumed(false)
        }
    }
    LaunchedEffect(place) { place.watch() }
    CompositionLocalProvider(LocalActivityPlace provides place, content = content)
}

/** The kind of screen a route is; null for screens that aren't a place to find pieces. */
val Route.activitySource: ActivitySource?
    get() = when (this) {
        is Route.Brand -> ActivitySource.Brand
        is Route.Collection -> ActivitySource.Collection
        is Route.Product -> ActivitySource.Product
        is Route.Category -> ActivitySource.Category
        is Route.Shop -> ActivitySource.Shop
        is Route.Search -> ActivitySource.Search
        is Route.Drops, is Route.Drop -> ActivitySource.Drop
        is Route.Saved -> ActivitySource.Saved
        else -> null
    }

/**
 * A product's card: half of it on screen for a second counts the piece as seen. Compose tells it
 * about its place at most four times a second while scrolling and once when it stops, so it costs
 * nothing per frame.
 */
@Composable
fun Modifier.seenCard(productId: String): Modifier {
    val place = LocalActivityPlace.current ?: return this
    return this then SeenCardElement(place, productId)
}

private data class SeenCardElement(val place: ActivityPlace, val productId: String) : ModifierNodeElement<SeenCardNode>() {
    override fun create() = SeenCardNode(place, productId)

    override fun update(node: SeenCardNode) = node.show(place, productId)

    override fun InspectorInfo.inspectableProperties() {
        name = "seenCard"
    }
}

private class SeenCardNode(private var place: ActivityPlace, private var productId: String) : Modifier.Node() {
    private var handle: DelegatableNode.RegistrationHandle? = null

    override fun onAttach() {
        handle = registerOnLayoutRectChanged(throttleMillis = 250, debounceMillis = 64) { check() }
    }

    override fun onDetach() {
        handle?.unregister()
        handle = null
        place.cardGone(this)
    }

    fun show(place: ActivityPlace, productId: String) {
        this.place.cardGone(this)
        this.place = place
        this.productId = productId
        check()
    }

    private fun check() {
        if (!isAttached) return
        val card = requireLayoutCoordinates()
        if (!card.isAttached) return
        // Clipped by the window and by the lists it scrolls in.
        val onScreen = card.boundsInWindow()
        val whole = card.size.width.toFloat() * card.size.height
        place.card(this, productId, whole > 0 && onScreen.width * onScreen.height >= whole / 2)
    }
}
