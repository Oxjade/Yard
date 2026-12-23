package space.yardstore.app.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import space.yardstore.app.core.models.ShopColours
import space.yardstore.app.core.models.ShopPalette
import space.yardstore.app.core.models.YardJson
import space.yardstore.app.features.studio.StudioShopColours
import space.yardstore.app.features.studio.StudioShopLook

/**
 * `shop-colours.json`: GET /api/studio/storefront/colours with every look, worked out by the
 * website's own `src/lib/storefront/colours.ts` (never by hand), plus three pairs as
 * …/colours/preview answers them, under "previews".
 */
object ShopColoursFixtures {
    val json: String by lazy { checkNotNull(javaClass.getResourceAsStream("/shop-colours.json")).bufferedReader().use { it.readText() } }
    val data: StudioShopColours by lazy { YardJson.decodeFromString(StudioShopColours.serializer(), json) }

    /** A pair of a seller's own that is nobody's look. */
    val own = ShopColours("#ffd1e8", "#0a6847")
    /** Buttons that would vanish into the page: they get an outline. */
    val close = ShopColours("#fff200", "#f5ff00")

    private val root: JsonObject by lazy { YardJson.parseToJsonElement(json).jsonObject }

    fun look(id: String): StudioShopLook = data.looks.first { it.id == id }
    fun palette(id: String): ShopPalette = checkNotNull(look(id).palette)

    /** The body of …/colours/preview for [colours], or null for a pair the file doesn't have. */
    fun previewJson(colours: ShopColours): String? = root.getValue("previews").jsonArray.firstOrNull {
        val pair = it.jsonObject.getValue("colours").jsonObject
        pair.getValue("page").jsonPrimitive.content == colours.page && pair.getValue("main").jsonPrimitive.content == colours.main
    }?.toString()

    fun preview(colours: ShopColours): ShopPalette =
        YardJson.decodeFromString(ShopPalette.serializer(), YardJson.parseToJsonElement(checkNotNull(previewJson(colours))).jsonObject.getValue("palette").toString())

    /** `"colours": …, "palette": …` of a look, as a public storefront's config carries them. */
    fun configJson(id: String): String {
        val look = root.getValue("looks").jsonArray.first { it.jsonObject.getValue("id").jsonPrimitive.content == id }.jsonObject
        return """"colours": ${look["colours"]}, "palette": ${look["palette"]}"""
    }
}
