package space.yardstore.app.features.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard
import java.time.Instant

/**
 * The offer Home shows now, or null: what [HomeOfferRules.visible] allows for this person right now
 * (not dismissed here, not past its end, not a non-sellers offer for someone who already sells).
 * Follows the store, the session and dismissals.
 */
@Composable
fun visibleHomeOffer(store: HomeOfferStore?): HomeAnnouncement? {
    if (store == null) return null
    val session = LocalSessionStore.current
    val changes = HomeOfferDismissal.changes
    val dismissedId = remember(changes) { HomeOfferDismissal.dismissedId }
    return HomeOfferRules.visible(
        store.announcement,
        dismissedId = dismissedId,
        isSeller = HomeOfferRules.isSeller(sessionLoaded = session.hasLoaded, shopper = session.shopper),
        now = Instant.now(),
    )
}

/**
 * The offer strip at the top of Home's feed (iOS `HomeOfferStrip`): [offer] from [visibleHomeOffer].
 * × hides it on this device until an admin edits it (a new id). The link is handled by `HomeView`
 * ([onOpen]), which opens the seller application or the page.
 */
@Composable
fun HomeOfferStrip(offer: HomeAnnouncement, onOpen: (HomeAnnouncement.Link) -> Unit, modifier: Modifier = Modifier) {
    val haptics = LocalHapticFeedback.current
    OfferStripView(
        message = offer.message,
        linkLabel = offer.link?.label,
        onOpen = { offer.link?.let(onOpen) },
        onDismiss = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            HomeOfferDismissal.dismiss(offer.id)
        },
        modifier = modifier,
    )
}

/**
 * The strip's look, without the store (previews): one acid line, edge to edge, with the words, the
 * link (underlined, with an arrow) and ×. On a phone it stays on one line and the words truncate
 * first, so the link stays whole; at large font sizes (1.5× and up) the words wrap and the link goes
 * under them.
 */
@Composable
fun OfferStripView(
    message: String,
    /** Null: the words alone, nothing to tap but ×. */
    linkLabel: String?,
    onOpen: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val large = LocalDensity.current.fontScale >= 1.5f
    // 32dp tall on one line, set by the 32dp × (YardSupport's small ×; iOS: 36pt with a 32pt button).
    // Compose still gives the × and the link a 48dp touch area (minimum touch target).
    Row(
        modifier
            .fillMaxWidth()
            .background(Color.yard.acid)
            .padding(start = Spacing.gutter, end = Spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        val wordsModifier = Modifier.weight(1f).let {
            // The whole words area opens the link (one TalkBack stop: the words, then the link).
            if (linkLabel != null) it.pressableClick(onClickLabel = linkLabel, haptic = true, onClick = onOpen) else it
        }
        if (large) {
            Column(wordsModifier.padding(vertical = Spacing.xs), verticalArrangement = Arrangement.spacedBy(Spacing.xxs)) {
                OfferStripMessage(message, maxLines = 3)
                if (linkLabel != null) OfferStripLink(linkLabel, maxLines = 2)
            }
        } else {
            Row(wordsModifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                // Measured after the link (weight), so the words truncate and the link stays whole.
                OfferStripMessage(message, maxLines = 1, modifier = Modifier.weight(1f, fill = false))
                if (linkLabel != null) OfferStripLink(linkLabel, maxLines = 1)
            }
        }
        Box(
            Modifier
                .size(32.dp)
                .minimumInteractiveComponentSize()
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onDismiss)
                .semantics { contentDescription = "Dismiss offer" },
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Close, contentDescription = null, tint = Color.yard.onAcid, modifier = Modifier.size(14.dp))
        }
    }
}

@Composable
private fun OfferStripMessage(message: String, maxLines: Int, modifier: Modifier = Modifier) {
    Text(
        message,
        style = YardFonts.captionEmphasis,
        color = Color.yard.onAcid,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier,
    )
}

@Composable
private fun OfferStripLink(label: String, maxLines: Int) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.xxs)) {
        Text(
            label,
            style = YardFonts.captionEmphasis.copy(textDecoration = TextDecoration.Underline),
            color = Color.yard.onAcid,
            maxLines = maxLines,
            overflow = TextOverflow.Ellipsis,
        )
        Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = Color.yard.onAcid, modifier = Modifier.size(14.dp))
    }
}

// region Previews

@Composable
private fun OfferStripPreviewContent() {
    Column(Modifier.fillMaxSize().background(Color.yard.bg), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
        OfferStripView("Your first 3 months on us.", "Start selling now", onOpen = {}, onDismiss = {})
        OfferStripView(
            "Free delivery on every order from independent Lagos brands this weekend only.",
            "Shop the brands",
            onOpen = {},
            onDismiss = {},
        )
        OfferStripView("Yard is closed for repairs on Sunday morning.", null, onOpen = {}, onDismiss = {})
    }
}

@Preview(name = "Offer strip — dark", widthDp = 390, heightDp = 260)
@Composable
private fun OfferStripDarkPreview() = YardPreview(darkTheme = true) { OfferStripPreviewContent() }

@Preview(name = "Offer strip — light", widthDp = 390, heightDp = 260)
@Composable
private fun OfferStripLightPreview() = YardPreview(darkTheme = false) { OfferStripPreviewContent() }

@Preview(name = "Offer strip — large text", widthDp = 390, heightDp = 420)
@Composable
private fun OfferStripLargeTextPreview() = YardPreview(darkTheme = true) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale = 2f)) { OfferStripPreviewContent() }
}

// endregion
