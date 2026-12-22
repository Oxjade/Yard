package space.yardstore.app.designsystem.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import space.yardstore.app.core.models.BrandCard
import space.yardstore.app.designsystem.YardColors
import space.yardstore.app.designsystem.YardCondensedFamily
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard
import androidx.compose.ui.graphics.Color

/**
 * Every brand logo in the app: one rounded-square tile (corner = 24% of [size]), the logo cropped
 * to fill it, a hairline border. No logo (or one that fails to load) → the brand's initials in
 * Yard acid on near-black (#080808, the same in light and dark: it is the brand's mark, not
 * chrome). Read as the brand's name unless [contentDescription] says otherwise (null: decorative).
 *
 *   BrandLogo(brand.name, brand.logoUrl, size = 44.dp)
 *   BrandLogo(studioBrand.name, studioBrand.logoSrc, initials = studioBrand.mark)   // server's mark
 */
@Composable
fun BrandLogo(
    name: String,
    logoUrl: String?,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    /** The brand's own 1–3 letter mark when the server has one; else [BrandCard.monogram]. */
    initials: String? = null,
    contentDescription: String? = name,
    /** A circle instead of the rounded square: only on Studio Home's hero. */
    round: Boolean = false,
) {
    val shape = if (round) CircleShape else logoTileShape(size)
    val semantics = if (contentDescription != null) Modifier.clearAndSetSemantics { this.contentDescription = contentDescription } else Modifier.clearAndSetSemantics { }
    val letters = initials?.trim()?.ifEmpty { null }?.take(3) ?: BrandCard.monogram(name)
    val px = with(LocalDensity.current) { (size * 3).roundToPx() }.coerceAtMost(512)
    Box(
        modifier
            .size(size)
            .then(semantics)
            .clip(shape)
            .background(BrandLogoDefaults.fill, shape),
        contentAlignment = Alignment.Center,
    ) {
        if (logoUrl.isNullOrBlank()) {
            BrandInitials(letters, size)
        } else {
            RemoteImage(logoUrl, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, maxPixelSize = px) { BrandInitials(letters, size) }
        }
        Box(Modifier.fillMaxSize().border(BorderStroke(Dp.Hairline, Color.yard.line), shape))
    }
}

/** The no-logo tile's colours: acid on #080808 in both appearances. */
object BrandLogoDefaults {
    val fill: Color get() = YardColors.Dark.bg
    val ink: Color get() = YardColors.Dark.acid
}

@Composable
private fun BrandInitials(letters: String, size: Dp) {
    val fontSize = with(LocalDensity.current) { (size * if (letters.length > 2) 0.3f else 0.38f).toSp() }
    Box(Modifier.fillMaxSize().background(BrandLogoDefaults.fill), contentAlignment = Alignment.Center) {
        Text(
            letters.uppercase(),
            style = TextStyle(fontFamily = YardCondensedFamily, fontWeight = FontWeight.Black, fontSize = fontSize, lineHeight = fontSize),
            color = BrandLogoDefaults.ink,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Preview(name = "BrandLogo — dark")
@Composable
private fun BrandLogoDarkPreview() = YardPreview(darkTheme = true) {
    Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        BrandLogo("Acme Studio", null, size = 56.dp)
        BrandLogo("Lagos Thread", null)
        BrandLogo("Ø", null, size = 28.dp)
    }
}

@Preview(name = "BrandLogo — light")
@Composable
private fun BrandLogoLightPreview() = YardPreview(darkTheme = false) {
    BrandLogo("Acme Studio", null, Modifier.padding(16.dp), size = 72.dp)
}
