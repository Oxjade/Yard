package space.yardstore.app.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp
import space.yardstore.app.core.models.ShopHex
import space.yardstore.app.core.models.ShopPalette

// A brand's own colours on its own pages (the brand page and its collections). Inside [ShopTheme]
// every `Color.yard.*` token takes the shop's value, so the shared parts (tiles, tabs, tags, empty
// states, skeletons) follow without knowing about shops. Outside it nothing changes.
// Mirrors DesignSystem/ShopTheme.swift.
//
//   ShopTheme(storefront.config.palette) { … }      // null → today's look, exactly
//   YardOwnColours { GlassIconButton(…) }           // back to Yard's own, for glass over photos and menus

/** The shop's palette on its pages; null everywhere else (and for shops that never picked colours). */
val LocalShopPalette = staticCompositionLocalOf<ShopPalette?> { null }

/** Whether the app itself is dark, on a page that wears a shop's colours; null elsewhere. */
private val LocalAppIsDark = staticCompositionLocalOf<Boolean?> { null }

/** The app's own appearance, whatever colours this page wears (web pages open in it). */
@Composable
@ReadOnlyComposable
fun appIsDark(): Boolean = LocalAppIsDark.current ?: Color.yard.isDark

/** "#rrggbb" → a colour (transparent when it isn't one; a complete [ShopPalette] never is). */
fun shopColor(hex: String?): Color = ShopHex.rgb(hex)?.let { Color(0xFF000000L or it.toLong()) } ?: Color.Transparent

/** The palette as Yard's tokens: acid is the shop's main colour, violet its readable text version. */
fun ShopPalette.yardColors(): YardColors = (if (isLight) YardColors.Light else YardColors.Dark).copy(
    bg = shopColor(page),
    surface = shopColor(card),
    surface2 = shopColor(elevated),
    line = shopColor(line),
    ink = shopColor(ink),
    ink2 = shopColor(ink2),
    // No third, fainter step: it would not read on every page a seller can pick.
    ink3 = shopColor(ink2),
    acid = shopColor(main),
    onAcid = shopColor(onMain),
    purple = shopColor(main),
    violet = shopColor(mainText),
    violetFill = shopColor(main),
    onVioletFill = shopColor(onMain),
    danger = shopColor(danger),
    success = shopColor(mainText),
)

/**
 * Draws [content] in [palette], and the status and navigation bar icons in its tone while the page
 * shows. [top]: the colour ("#rrggbb") under the status bar when that isn't the page. With no
 * palette nothing is changed.
 */
@Composable
fun ShopTheme(palette: ShopPalette?, top: String? = null, content: @Composable () -> Unit) {
    val app = LocalYardColors.current
    val appDark = appIsDark()
    val scheme = MaterialTheme.colorScheme
    val colors = remember(palette, app) { palette?.yardColors() ?: app }
    val shopScheme = remember(palette, colors, scheme) { if (palette == null) scheme else yardColorScheme(colors) }
    val bars = remember(palette, top) { palette?.let { p -> BarIcons(darkStatus = ShopHex.rgb(top)?.let { ShopHex.inkOn(it) == 0 } ?: p.isLight, darkNavigation = p.isLight) } }
    ShopSystemBars(bars, appDark)
    // The same tree with and without a palette: colours arriving with the storefront never reset the page.
    CompositionLocalProvider(LocalShopPalette provides palette, LocalAppIsDark provides appDark.takeIf { palette != null }, LocalYardColors provides colors) {
        MaterialTheme(colorScheme = shopScheme) { content() }
    }
}

/**
 * Yard's own colours again inside a [ShopTheme], in the page's tone: glass buttons and hearts over
 * photos and the menus they open keep their own readable pair whatever the seller picked. Does
 * nothing outside a shop's page.
 */
@Composable
fun YardOwnColours(content: @Composable () -> Unit) {
    val shop = LocalShopPalette.current
    if (shop == null) {
        content()
        return
    }
    val colors = if (shop.isLight) YardColors.Light else YardColors.Dark
    CompositionLocalProvider(LocalShopPalette provides null, LocalYardColors provides colors) {
        MaterialTheme(colorScheme = remember(colors) { yardColorScheme(colors) }) { content() }
    }
}

/** The outline a main-coloured fill needs when it would vanish into the shop's page; else nothing. */
@Composable
fun Modifier.shopMainEdge(shape: Shape): Modifier {
    val edge = LocalShopPalette.current?.mainEdge ?: return this
    return border(BorderStroke(1.dp, shopColor(edge)), shape)
}
