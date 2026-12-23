package space.yardstore.app.features.studio

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import space.yardstore.app.core.models.ShopColours
import space.yardstore.app.core.models.ShopColoursLenient
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.core.models.ShopPaletteLenient
import space.yardstore.app.core.models.StorefrontConfig
import space.yardstore.app.core.networking.APIError

// Studio › Me › Shop colours: the wire (GET/PUT /api/studio/storefront/colours) and the screen's
// state. The server owns the looks and works out every colour; the app only picks.
// Mirrors StudioShopColoursModel.swift.

// region Wire

/** What a shop wears: an accent for the classic black page, or two colours of its own. */
@Serializable
data class StudioShopColoursNow(
    val accent: String = "violet",
    @Serializable(with = ShopColoursLenient::class) val colours: ShopColours? = null,
    @Serializable(with = ShopPaletteLenient::class) val palette: ShopPalette? = null,
)

/** One of Yard's looks: a dot in the row. */
@Serializable
data class StudioShopLook(
    val id: String = "",
    val name: String = "",
    val accent: String = "violet",
    @Serializable(with = ShopColoursLenient::class) val colours: ShopColours? = null,
    @Serializable(with = ShopPaletteLenient::class) val palette: ShopPalette? = null,
)

@Serializable
data class StudioShopColours(
    val current: StudioShopColoursNow = StudioShopColoursNow(),
    val live: Boolean = false,
    val looks: List<StudioShopLook> = emptyList(),
)

@Serializable
data class StudioShopColoursSaved(val live: Boolean = false, val version: Int? = null, val current: StudioShopColoursNow? = null)

@Serializable
data class StudioShopColoursPreview(@Serializable(with = ShopPaletteLenient::class) val palette: ShopPalette? = null)

/** The part of GET /api/studio/storefront the preview needs. */
@Serializable
data class StudioStorefrontCover(val live: Version? = null, val draft: Version? = null) {
    @Serializable
    data class Version(val config: StorefrontConfig? = null)
}

// endregion

/** What the seller picked. With [colours] the pair decides; without, the accent of the classic black shop. */
data class ShopColoursChoice(val accent: String, val colours: ShopColours?) {
    /** The same shop to look at (a pair saved next to another accent is still that pair). */
    fun matches(accent: String, colours: ShopColours?): Boolean =
        if (this.colours == null && colours == null) this.accent == accent else this.colours == colours

    /** The PUT body: `colours` is always there, null included. */
    fun body(): JsonObject = buildJsonObject {
        put("accent", JsonPrimitive(accent))
        put("colours", colours?.let { c -> buildJsonObject { put("page", JsonPrimitive(c.page)); put("main", JsonPrimitive(c.main)) } } ?: JsonNull)
    }
}

/** The two colours a seller can pick themselves. */
enum class ShopColourPart(val title: String, val hint: String) {
    Page("Page", "The colour behind everything in your shop."),
    Buttons("Buttons", "Shop, Follow and everything shoppers tap."),
}

/**
 * The Shop colours screen. It lives as long as the screen: leaving with an unsaved choice drops it.
 */
class StudioShopColoursModel(
    private val store: StudioStore?,
    preview: StudioShopColours? = null,
    previewCover: String? = null,
    previewPieces: List<StudioProduct> = emptyList(),
) {
    /** The shop as saved, and the looks to pick from (only those that can be drawn). */
    var saved by mutableStateOf<StudioShopColoursNow?>(null)
        private set
    var looks by mutableStateOf<List<StudioShopLook>>(emptyList())
        private set
    var choice by mutableStateOf<ShopColoursChoice?>(null)
        private set

    /** The seller's own mix, kept as a dot of its own while they try the looks. */
    var own by mutableStateOf<ShopColours?>(null)
        private set
    var live by mutableStateOf(false)
        private set
    var saving by mutableStateOf(false)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set

    /** For the picture of the shop: its cover and two pieces. Missing ones are drawn as plain blocks. */
    var cover by mutableStateOf(previewCover)
        private set
    var pieces by mutableStateOf(previewPieces)
        private set

    /** What the server worked out for each pair asked about this visit. */
    private val worked = mutableStateMapOf<ShopColours, ShopPalette>()

    init {
        if (preview != null) show(preview)
    }

    val look: StudioShopLook? get() = choice?.let { c -> looks.firstOrNull { c.matches(it.accent, it.colours) } }
    val ownPicked: Boolean get() = own != null && choice?.colours == own && look == null
    val dirty: Boolean get() = choice?.let { c -> saved?.let { s -> !c.matches(s.accent, s.colours) } } == true

    /** The palette to draw [colours] in: the server's, or a black-or-white guess until it answers. */
    fun paletteFor(colours: ShopColours): ShopPalette? =
        looks.firstOrNull { it.colours == colours }?.palette
            ?: saved?.takeIf { it.colours == colours }?.palette
            ?: worked[colours]
            ?: ShopPalette.guess(colours)

    /** Everything on the screen is drawn from this. */
    val palette: ShopPalette?
        get() {
            val c = choice ?: return null
            return c.colours?.let(::paletteFor) ?: look?.palette ?: saved?.takeIf { it.accent == c.accent }?.palette
        }

    /** The two wells: the seller's colours, or what the picked look is made of. */
    val pair: ShopColours? get() = choice?.colours ?: palette?.let { ShopColours(it.page, it.main) }

    /** The pair still drawn from a guess, or null: ask the server ([workOut]) after a moment. */
    val waiting: ShopColours?
        get() = choice?.colours?.takeIf { c -> c !in worked && saved?.takeIf { it.colours == c }?.palette == null && looks.none { it.colours == c } }

    suspend fun load() {
        val store = store ?: return
        try {
            show(store.shopColours())
            loadError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (saved == null) loadError = APIError.messageFor(if (e is APIError) e else APIError.network(e))
            return
        }
        // The picture is a bonus: the colours work without it.
        coroutineScope {
            launch { quietly { cover = store.shopCover() } }
            launch { quietly { pieces = store.products(limit = 12).products.filter { it.imageUrl != null }.sortedByDescending { it.isLive } } }
        }
    }

    private suspend fun quietly(work: suspend () -> Unit) {
        try {
            work()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    private fun show(data: StudioShopColours) {
        looks = data.looks.filter { it.palette != null }
        live = data.live
        wear(data.current)
    }

    /** [now] is what the shop has: picked, with a dot of its own when it is nobody's look. */
    private fun wear(now: StudioShopColoursNow) {
        saved = now
        choice = ShopColoursChoice(now.accent, now.colours)
        if (now.colours != null && look == null) own = now.colours
    }

    fun pick(look: StudioShopLook) {
        if (!saving) choice = ShopColoursChoice(look.accent, look.colours)
    }

    fun pickOwn() {
        val own = own ?: return
        if (!saving) choice = ShopColoursChoice(choice?.accent ?: "violet", own)
    }

    /** A colour of their own, starting from whatever is picked now. */
    fun mix(part: ShopColourPart, hex: String) {
        val now = pair ?: return
        if (saving) return
        val next = (if (part == ShopColourPart.Page) now.copy(page = hex) else now.copy(main = hex)).normalised ?: return
        if (next == now) return
        val accent = choice?.accent ?: "violet"
        // A mix that is one of the looks, the classic ones included, is that look (as on the website).
        val same = looks.filter { l -> (l.colours ?: l.palette?.let { ShopColours(it.page, it.main) }) == next }
        val look = same.firstOrNull { it.accent == accent } ?: same.firstOrNull()
        choice = if (look != null) ShopColoursChoice(look.accent, look.colours) else ShopColoursChoice(accent, next)
        if (look == null) own = next
    }

    /** Asks for [colours]' palette once the seller stops moving (cancel to skip it). The guess stays when it can't be read. */
    suspend fun workOut(colours: ShopColours) {
        val store = store ?: return
        delay(PREVIEW_DELAY_MS)
        quietly { store.previewShopColours(colours)?.let { worked[colours] = it } }
    }

    /** Saves the choice: the line to show and whether it worked, or null when there was nothing to save. An error keeps the choice. */
    suspend fun save(): Pair<String, Boolean>? {
        val store = store ?: return null
        val sent = choice ?: return null
        if (!dirty || saving) return null
        saving = true
        return try {
            val r = store.saveShopColours(sent)
            live = r.live
            wear(r.current ?: StudioShopColoursNow(sent.accent, sent.colours, palette))
            (if (r.live) "Your shop has its new colours." else "Saved. They show when you publish your shop.") to true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            APIError.messageFor(if (e is APIError) e else APIError.network(e)) to false
        } finally {
            saving = false
        }
    }

    companion object {
        const val PREVIEW_DELAY_MS = 300L
    }
}
