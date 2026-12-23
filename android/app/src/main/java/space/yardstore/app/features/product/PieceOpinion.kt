package space.yardstore.app.features.product

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.app.Route
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.activity.ActivityKind
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.admin.LocalAdminStore

/**
 * "More like this" and "Not for me" about one piece (the website's piece-opinion.tsx). Sent at once
 * (`POST /api/activity`), never with the batch. A shopper who switched Personal picks off is told
 * so instead, and nothing is sent.
 */
class PieceOpinionModel(
    private val activity: ActivityCenter,
    /** Says that an opinion wasn't saved once its own line is gone. */
    private val onLateFailure: (String) -> Unit = {},
) : ViewModel() {
    enum class Said { More, Less, PicksOff }

    private var answered: Said? by mutableStateOf(null)
    /** What the line answers; null: the two buttons, also once Personal picks is on again. */
    val said: Said? get() = answered.takeUnless { it == Said.PicksOff && activity.picks != false }
    var isSending: Boolean by mutableStateOf(false)
        private set
    var error: String? by mutableStateOf(null)
        private set
    /** An older server doesn't take opinions: no line at all, on any piece. */
    val isHidden: Boolean get() = !activity.isSupported
    private var isLeft = false

    override fun onCleared() {
        isLeft = true
    }

    fun moreLikeThis(productId: String, signedIn: Boolean) = say(ActivityKind.MoreLikeThis, productId, signedIn, Said.More)

    fun notForMe(productId: String, signedIn: Boolean) = say(ActivityKind.NotForMe, productId, signedIn, Said.Less)

    fun undo(productId: String) = say(ActivityKind.UndoNotForMe, productId, asksSetting = false, then = null)

    private fun say(kind: ActivityKind, productId: String, asksSetting: Boolean, then: Said?): Job? {
        if (isSending) return null
        isSending = true
        error = null
        // Not this screen's scope: going back straight after the tap doesn't stop it.
        return activity.saveScope.launch {
            try {
                answered = if (activity.say(kind, productId, asksSetting)) then else Said.PicksOff
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (isHidden) return@launch
                val why = APIError.messageFor(e)
                error = why
                if (isLeft) onLateFailure("That wasn't saved. $why")
            } finally {
                isSending = false
            }
        }
    }

    companion object {
        /** Previews and pictures only. */
        internal fun preview(said: Said? = null, error: String? = null): PieceOpinionModel =
            PieceOpinionModel(CoroutineScope(Job()).let { ActivityCenter(APIClient.shared, it, it) }).apply {
                activity.know(said != Said.PicksOff)
                this.answered = said
                this.error = error
            }
    }
}

/** The piece belongs to a brand this person works for, or Yard's own team is looking: nothing would be kept, so they aren't asked. */
@Composable
internal fun isTheirOwnPiece(brandId: String): Boolean {
    val session = LocalSessionStore.current.session
    return LocalAdminStore.current.profile != null || session?.admin != null ||
        session?.brand?.brand?.id == brandId || session?.shopper?.brands.orEmpty().any { it.id == brandId }
}

/** The quiet line under a piece's details: two buttons, then the answer in their place. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PieceOpinionLine(productId: String, model: PieceOpinionModel, modifier: Modifier = Modifier) {
    val signedIn = LocalSessionStore.current.isSignedIn
    val router = LocalRouter.current
    Column(modifier.fillMaxWidth()) {
        FlowRow(
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            horizontalArrangement = Arrangement.spacedBy(if (model.said == null) Spacing.xl else Spacing.s),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            when (model.said) {
                null -> {
                    OpinionButton("More like this", Icons.Outlined.ThumbUp, enabled = !model.isSending) { model.moreLikeThis(productId, signedIn) }
                    OpinionButton("Not for me", Icons.Outlined.ThumbDown, enabled = !model.isSending) { model.notForMe(productId, signedIn) }
                }
                PieceOpinionModel.Said.More -> OpinionAnswer("Thanks. We'll show you more like this.")
                PieceOpinionModel.Said.Less -> {
                    OpinionAnswer("Thanks. We'll show you less like this.")
                    OpinionLink("Undo", enabled = !model.isSending) { model.undo(productId) }
                }
                PieceOpinionModel.Said.PicksOff -> {
                    OpinionAnswer("Personal picks is off.")
                    OpinionLink("Turn it on in Settings") { router.push(Route.Settings) }
                }
            }
        }
        model.error?.let {
            Text(it, style = YardFonts.caption, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
    }
}

@Composable
private fun OpinionButton(title: String, icon: ImageVector, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.minimumInteractiveComponentSize().pressableClick(enabled = enabled, onClick = onClick),
        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(18.dp))
        Text(title, style = YardFonts.callout, color = Color.yard.ink2)
    }
}

@Composable
private fun OpinionAnswer(text: String) {
    // As tall as the buttons it took the place of, so nothing below moves.
    Row(Modifier.minimumInteractiveComponentSize(), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = YardFonts.callout, color = Color.yard.ink2)
    }
}

@Composable
private fun OpinionLink(text: String, enabled: Boolean = true, onClick: () -> Unit) {
    Text(
        text,
        style = YardFonts.callout.copy(fontWeight = FontWeight.SemiBold),
        color = Color.yard.violet,
        modifier = Modifier.minimumInteractiveComponentSize().pressableClick(enabled = enabled, onClick = onClick),
    )
}

@Composable
private fun OpinionPreviews() {
    Column {
        listOf(null, PieceOpinionModel.Said.More, PieceOpinionModel.Said.Less, PieceOpinionModel.Said.PicksOff).forEach {
            PieceOpinionLine("p_1", PieceOpinionModel.preview(it))
        }
        PieceOpinionLine("p_1", PieceOpinionModel.preview(error = "You're offline. Check your connection and try again."))
    }
}

@Preview(name = "Piece opinion: dark")
@Composable
private fun PieceOpinionDarkPreview() = YardPreview(darkTheme = true) { OpinionPreviews() }

@Preview(name = "Piece opinion: light")
@Composable
private fun PieceOpinionLightPreview() = YardPreview(darkTheme = false) { OpinionPreviews() }
