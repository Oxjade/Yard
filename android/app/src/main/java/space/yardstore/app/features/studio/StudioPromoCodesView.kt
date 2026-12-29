package space.yardstore.app.features.studio

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.GlassIconButton
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.coroutines.cancellation.CancellationException

/** The shop's codes: the list and the form ([StudioPromoCodeEditor]) share one per brand. */
class StudioPromoCodesModel(
    private val store: StudioStore?,
    preview: List<StudioPromoCode>? = null,
    previewCanEdit: Boolean = true,
    previewRole: String? = "owner",
    previewCollections: List<StudioCollection>? = null,
) : ViewModel() {
    var codes by mutableStateOf(preview)
        private set
    /** The shop's owner and admins; everyone else reads. */
    var canEdit by mutableStateOf(preview != null && previewCanEdit)
        private set
    var role by mutableStateOf(previewRole)
        private set
    /** The shop's currency and time zone, once read (writing needs them). */
    var shop by mutableStateOf(if (preview != null) StudioPromoShop("NGN", "Africa/Lagos") else null)
        private set
    /** Null until they were read (a code for a collection, or the form). */
    var collections by mutableStateOf(previewCollections)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        val store = store ?: return
        try {
            val page = store.promoCodes()
            val mayEdit = StudioPromoCodeRules.canEdit(page.canEdit, store.memberRole)
            // Amounts and days belong to the shop: without them nothing can be written.
            if (mayEdit && shop == null) shop = store.dashboard(7).brand.let { StudioPromoShop(it.currency, it.timeZone) }
            canEdit = mayEdit
            role = store.memberRole
            codes = page.promotions.filter { it.isReadable }
            loadError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            loadError = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        }
        if (codes.orEmpty().any { it.scope == StudioPromoCode.Scope.Collection }) loadCollections()
    }

    suspend fun loadCollections() {
        val store = store ?: return
        try {
            collections = store.collections().filter { it.id.isNotEmpty() && it.name.isNotEmpty() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /** Makes the code, or changes what the form changed. Throws what the server says. */
    suspend fun save(form: StudioPromoCodeForm, changing: StudioPromoCode?, currency: String) {
        val store = store ?: return
        val body = StudioPromoCodeRules.body(form, changing, currency)
        when {
            changing == null -> keep(store.createPromoCode(body))
            body.isNotEmpty() -> keep(store.updatePromoCode(changing.id, body))
        }
    }

    /** What went wrong, or null: the status changes in place, so there is nothing more to say. */
    suspend fun setPaused(code: StudioPromoCode, paused: Boolean): String? = attempt {
        store?.let { keep(it.updatePromoCode(code.id, StudioPromoCodeRules.pauseBody(paused))) }
    }

    /** What went wrong, or null. A code someone else deleted first is gone too. */
    suspend fun delete(code: StudioPromoCode): String? = attempt {
        try {
            store?.deletePromoCode(code.id)
        } catch (e: APIError) {
            if (!e.isNotFound) throw e
        }
        codes = codes?.filter { it.id != code.id }
    }

    private suspend fun attempt(block: suspend () -> Unit): String? = try {
        block()
        null
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        APIError.messageFor(if (e is APIError) e else APIError.network(e))
    }

    private fun keep(code: StudioPromoCode) {
        val list = codes.orEmpty()
        codes = if (list.any { it.id == code.id }) list.map { if (it.id == code.id) code else it } else listOf(code) + list
    }
}

@Composable
internal fun studioPromoCodesModel(): StudioPromoCodesModel {
    val studio = LocalStudioStore.current
    return viewModel(key = "studio-promo-codes-${studio.generation}") { StudioPromoCodesModel(studio) }
}

/**
 * Studio › Me › Promo codes (website: Studio › Promotions): the shop's codes for checkout. Tap one to
 * change it, hold it to copy, pause or delete. The owner and admins write; everyone else reads.
 */
@Composable
fun StudioPromoCodesView() {
    val model = studioPromoCodesModel()
    LaunchedEffect(model) { model.load() }
    StudioPromoCodesScreen(model)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StudioPromoCodesScreen(model: StudioPromoCodesModel) {
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    var refreshing by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<StudioPromoCode?>(null) }
    val codes = model.codes
    fun open(id: String?) {
        haptics.click()
        nav.push(StudioRoute.PromoCode(id))
    }

    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar("Promo codes", back = back) {
            if (model.canEdit && !codes.isNullOrEmpty()) GlassIconButton(YardIcons.PlusBold, "Create promo code", size = 38.dp) { open(null) }
        }
        val error = model.loadError
        when {
            codes == null && error != null -> EmptyState.Error(error, Modifier.weight(1f)) { model.load() }
            codes == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                repeat(4) { Skeleton(Modifier.fillMaxWidth().height(112.dp)) }
            }
            codes.isEmpty() && model.canEdit -> EmptyState(
                "Create your first promo code",
                Modifier.weight(1f),
                message = "A discount code for your followers. You fund the discount; it comes off the item price.",
                icon = YardIcons.Tag,
                actionTitle = "Create promo code",
            ) { open(null) }
            codes.isEmpty() -> EmptyState("No promo codes yet", Modifier.weight(1f), message = "The shop's owner and admins can make them.", icon = YardIcons.Tag)
            else -> PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = {
                    refreshing = true
                    haptics.tick()
                    scope.launch { model.load(); refreshing = false }
                },
                modifier = Modifier.weight(1f),
            ) {
                AdaptiveContent {
                    LazyColumn(
                        Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = Spacing.gutter, end = Spacing.gutter, top = Spacing.s, bottom = Spacing.xxl),
                        verticalArrangement = Arrangement.spacedBy(Spacing.s),
                    ) {
                        item(key = "intro") {
                            Column(Modifier.padding(bottom = Spacing.s), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                                Text("Discount codes shoppers type at checkout. You fund the discount; it comes off the item price.", style = YardFonts.callout, color = Color.yard.ink2)
                                if (!model.canEdit) ReadOnlyNote(StudioShippingRules.roleCantSentence(model.role, "promo codes") + " You can read them.")
                            }
                        }
                        items(StudioPromoCodeRules.sorted(codes), key = { it.id }) { code ->
                            StudioPromoCodeButton(
                                code,
                                model.collections.orEmpty(),
                                canEdit = model.canEdit,
                                onOpen = { open(code.id) },
                                onPause = { paused ->
                                    haptics.tick()
                                    scope.launch { model.setPaused(code, paused)?.let { haptics.reject(); toast.show(it, Toast.Style.Error) } }
                                },
                                onDelete = { deleting = code },
                            )
                        }
                    }
                }
            }
        }
    }

    deleting?.let { code ->
        StudioPromoDeleteSheet(code, onDismiss = { deleting = null }) {
            studio.saveScope.launch {
                val wrong = model.delete(code)
                if (wrong == null) haptics.success() else haptics.reject()
                toast.show(wrong ?: "Promo code deleted", if (wrong == null) Toast.Style.Success else Toast.Style.Error)
            }
        }
    }
}

// region Parts

/** The row as a button: tap opens the form (writers), a long press the menu (iOS context menu). */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun StudioPromoCodeButton(
    code: StudioPromoCode,
    collections: List<StudioCollection>,
    canEdit: Boolean,
    onOpen: () -> Unit,
    onPause: (Boolean) -> Unit,
    onDelete: () -> Unit,
) {
    val haptics = rememberYardHaptics()
    val toast = LocalToastCenter.current
    val clipboard = LocalClipboardManager.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val reduce = rememberReducedMotion()
    val scale by animateFloatAsState(if (pressed) 0.98f else 1f, Motion.or(reduce) { Motion.press() }, label = "promo-press")
    var menuOpen by remember { mutableStateOf(false) }
    Box {
        StudioPromoCodeRow(
            code,
            collections,
            Modifier
                .graphicsLayer { scaleX = scale; scaleY = scale }
                .combinedClickable(
                    interactionSource = interaction,
                    indication = null,
                    role = if (canEdit) Role.Button else null,
                    onClickLabel = if (canEdit) "Edit" else null,
                    onLongClickLabel = "More actions",
                    onLongClick = {
                        haptics.impact()
                        menuOpen = true
                    },
                    onClick = { if (canEdit) onOpen() },
                ),
        )
        DropdownMenu(
            expanded = menuOpen,
            onDismissRequest = { menuOpen = false },
            shape = YardShapes.small,
            containerColor = Color.yard.surface,
            border = BorderStroke(1.dp, Color.yard.line),
        ) {
            PromoMenuItem("Copy code", YardIcons.Copy) {
                menuOpen = false
                clipboard.setText(AnnotatedString(code.code))
                haptics.success()
                toast.show("Code copied", Toast.Style.Success)
            }
            if (canEdit) {
                if (StudioPromoCodeRules.canPause(code)) {
                    PromoMenuItem("Pause", YardIcons.PauseCircleFill) { menuOpen = false; onPause(true) }
                } else if (code.status == StudioPromoCode.Status.Paused) {
                    PromoMenuItem("Resume", YardIcons.CheckCircleFill) { menuOpen = false; onPause(false) }
                }
                PromoMenuItem("Delete", YardIcons.Trash, Color.yard.danger) { menuOpen = false; onDelete() }
            }
        }
    }
}

@Composable
private fun PromoMenuItem(title: String, icon: ImageVector, tint: Color = Color.yard.ink, onClick: () -> Unit) {
    DropdownMenuItem(
        text = { Text(title, style = YardFonts.callout, color = tint) },
        leadingIcon = { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp)) },
        onClick = onClick,
    )
}

/** One code: what it takes off and from what, its days, how often it was used, and its status. */
@Composable
internal fun StudioPromoCodeRow(code: StudioPromoCode, collections: List<StudioCollection>, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l),
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(code.code, style = YardFonts.headline, color = Color.yard.ink)
            Text("${StudioPromoCodeRules.discountText(code)} · ${StudioPromoCodeRules.scopeText(code, collections)}", style = YardFonts.callout, color = Color.yard.ink2)
            Text(StudioPromoCodeRules.datesText(code), style = YardFonts.caption, color = Color.yard.ink3)
            Text(StudioPromoCodeRules.usesText(code), style = YardFonts.caption, color = Color.yard.ink3)
            if (code.note.isNotEmpty()) Text(code.note, style = YardFonts.caption, color = Color.yard.ink2)
        }
        StudioPill(
            code.status.title,
            when (code.status) {
                StudioPromoCode.Status.Active -> StudioPillStyle.Success
                StudioPromoCode.Status.Scheduled -> StudioPillStyle.Violet
                else -> StudioPillStyle.Neutral
            },
        )
    }
}

/** Deleting a code asks first, from the list and from the form. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun StudioPromoDeleteSheet(code: StudioPromoCode, onDismiss: () -> Unit, onDelete: () -> Unit) {
    YardSheet(onDismissRequest = onDismiss, skipPartiallyExpanded = true) {
        Column(
            Modifier
                .adaptiveContentWidth()
                .navigationBarsPadding()
                .padding(horizontal = Spacing.gutter, vertical = Spacing.l),
            verticalArrangement = Arrangement.spacedBy(Spacing.s),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("Delete ${code.code}?", style = YardFonts.title, color = Color.yard.ink, textAlign = TextAlign.Center)
            Text(
                "It's removed from Studio. Orders that already used it keep their discount. This can't be undone; pause it instead if you might bring it back.",
                style = YardFonts.callout,
                color = Color.yard.ink2,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(Spacing.s))
            YardButton("Delete promo code", style = YardButtonStyle.Destructive) {
                onDismiss()
                onDelete()
            }
            YardButton("Keep", style = YardButtonStyle.Secondary) { onDismiss() }
        }
    }
}

// endregion

// region Previews

internal object StudioPromoPreview {
    val collections = listOf(StudioCollection("col_1", "Night bus"), StudioCollection("col_2", "Rainy season"))

    val codes = listOf(
        StudioPromoCode("pc_1", "NIGHTBUS15", note = "For the newsletter", discountType = "percentage", value = 15, scopeName = "collection", collectionIds = listOf("col_1"), startsOn = "2026-12-01", used = 12, savedMinor = 1_800_000, salesMinor = 12_000_000, currency = "NGN", statusName = "active"),
        StudioPromoCode("pc_2", "JANUARY", discountType = "fixed", value = 500_000, scopeName = "all", startsOn = "2027-01-04", endsOn = "2027-01-31", usageLimit = 100, currency = "NGN", statusName = "scheduled"),
        StudioPromoCode("pc_3", "WELCOME10", discountType = "percentage", value = 10, scopeName = "products", productIds = listOf("p_1", "p_2"), startsOn = "2026-10-20", endsOn = "2026-12-31", oncePerCustomer = true, paused = true, currency = "NGN", statusName = "paused"),
        StudioPromoCode("pc_4", "OPENING", discountType = "percentage", value = 20, scopeName = "all", startsOn = "2026-09-01", endsOn = "2026-12-15", usageLimit = 50, used = 50, salesMinor = 41_000_000, currency = "NGN", statusName = "used_up"),
    )

    fun model(canEdit: Boolean = true, role: String = "owner", codes: List<StudioPromoCode> = StudioPromoPreview.codes) =
        StudioPromoCodesModel(null, codes, previewCanEdit = canEdit, previewRole = role, previewCollections = collections)
}

@Preview(name = "Promo code rows — dark", heightDp = 620)
@Composable
private fun PromoRowsDarkPreview() = YardPreview(darkTheme = true) {
    Column(Modifier.background(Color.yard.bg).padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        StudioPromoPreview.codes.forEach { StudioPromoCodeRow(it, StudioPromoPreview.collections) }
    }
}

@Preview(name = "Promo code rows — light", heightDp = 620)
@Composable
private fun PromoRowsLightPreview() = YardPreview(darkTheme = false) {
    Column(Modifier.background(Color.yard.bg).padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        StudioPromoPreview.codes.forEach { StudioPromoCodeRow(it, StudioPromoPreview.collections) }
    }
}

// endregion
