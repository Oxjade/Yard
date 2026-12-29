package space.yardstore.app.features.studio

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.models.PromoCodes
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardIcons
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.SegmentedPill
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.bag.BagOptionsMenu
import java.time.Instant
import kotlin.coroutines.cancellation.CancellationException

/** What the form holds: one per opening, so leaving drops what wasn't saved. */
class StudioPromoCodeEditor(private val list: StudioPromoCodesModel, code: StudioPromoCode?, shop: StudioPromoShop, now: Instant = Instant.now()) {
    /** Null: a new one. */
    var code by mutableStateOf(code)
        private set
    val currency: String = code?.currency?.ifEmpty { null } ?: shop.currency
    val today: String = StudioPromoDay.today(shop.zone, now)
    private var initial: StudioPromoCodeForm by mutableStateOf(start(code))
    var form: StudioPromoCodeForm by mutableStateOf(initial)
        private set
    private var submitted by mutableStateOf(false)
    private var serverErrors by mutableStateOf<Map<String, String>>(emptyMap())
    /** What the server refused that has no field here. */
    var otherErrors by mutableStateOf<List<String>>(emptyList())
        private set
    var saving by mutableStateOf(false)
        private set
    var removing by mutableStateOf(false)
        private set

    val dirty: Boolean get() = form != initial
    val isLocked: Boolean get() = StudioPromoCodeRules.isLocked(code)
    val busy: Boolean get() = saving || removing
    private val localErrors: Map<String, String>
        get() = StudioPromoCodeRules.validate(form, code, list.codes.orEmpty(), today, currency)
    val errors: Map<String, String> get() = StudioShippingRules.mergedErrors(localErrors, submitted, serverErrors)

    private fun start(c: StudioPromoCode?): StudioPromoCodeForm = if (c == null) StudioPromoCodeRules.newForm(today) else StudioPromoCodeRules.form(c, currency)

    /** The server's errors go as soon as something is changed. */
    fun edit(change: (StudioPromoCodeForm) -> StudioPromoCodeForm) {
        form = StudioPromoCodeRules.settled(change(form))
        serverErrors = emptyMap()
        otherErrors = emptyList()
    }

    /** The toast line and whether it worked; null when there was nothing to do. */
    suspend fun save(): Pair<String, Boolean>? {
        val code = code
        if (busy || (code != null && !dirty)) return null
        submitted = true
        StudioShippingRules.attentionLine(localErrors.size)?.let { return it to false }
        saving = true
        return try {
            list.save(form, code, currency)
            (if (code == null) "Promo code created" else "Promo code saved") to true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val api = if (e is APIError) e else APIError.network(e)
            val used = api.isConflict && code != null && usedMeanwhile(code)
            val (fields, other) = StudioPromoCodeRules.fieldErrors(if (used) StudioPromoCodeRules.withoutFixed(api.fields) else api.fields)
            serverErrors = fields
            otherErrors = other
            APIError.messageFor(api) to false
        } finally {
            saving = false
        }
    }

    /**
     * The server refused a change: did someone use the code while the form was open? Then its code,
     * discount and products go back to what they are, and the rest stays as typed.
     */
    private suspend fun usedMeanwhile(before: StudioPromoCode): Boolean {
        if (StudioPromoCodeRules.isLocked(before)) return false
        list.load()
        val fresh = list.codes?.firstOrNull { it.id == before.id } ?: return false
        if (!StudioPromoCodeRules.isLocked(fresh)) return false
        val now = start(fresh)
        code = fresh
        form = form.copy(code = now.code, discount = now.discount, value = now.value, scope = now.scope, collectionId = now.collectionId, productIds = now.productIds)
        initial = now
        return true
    }

    suspend fun delete(): Pair<String, Boolean>? {
        val code = code ?: return null
        if (busy) return null
        removing = true
        return try {
            val wrong = list.delete(code)
            (wrong ?: "Promo code deleted") to (wrong == null)
        } finally {
            removing = false
        }
    }
}

/** Studio › Me › Promo codes › a code, or a new one ([id] null). */
@Composable
fun StudioPromoCodeEditorView(id: String?) {
    val list = studioPromoCodesModel()
    LaunchedEffect(list) {
        if (list.codes == null) list.load()
        if (list.collections == null) list.loadCollections()
    }
    val shop = list.shop
    // The code as it was on opening: saving or deleting changes the list behind the form.
    val code = remember(list, list.codes == null) { list.codes?.firstOrNull { it.id == id } }
    val editor = remember(list, shop, code) { if (shop == null || (id != null && code == null)) null else StudioPromoCodeEditor(list, code, shop) }
    StudioPromoCodeEditorScreen(isNew = id == null, editor, list)
}

@Composable
internal fun StudioPromoCodeEditorScreen(isNew: Boolean, editor: StudioPromoCodeEditor?, list: StudioPromoCodesModel) {
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    val route = remember(nav) { nav.top }
    var deleting by remember { mutableStateOf(false) }

    // Not the screen's scope: Back before the answer neither stops it nor hides how it went.
    fun run(work: suspend () -> Pair<String, Boolean>?) {
        studio.saveScope.launch {
            val (line, worked) = work() ?: return@launch
            if (worked) haptics.success() else haptics.reject()
            toast.show(line, if (worked) Toast.Style.Success else Toast.Style.Error, durationMillis = if (worked) 2600 else 5000)
            if (worked && route != null && nav.top === route) nav.pop()
        }
    }

    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar(if (isNew) "Create promo code" else "Edit promo code", back = back)
        val error = list.loadError
        when {
            editor != null -> {
                AdaptiveContent(Modifier.weight(1f)) {
                    Column(
                        Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .imePadding()
                            .padding(horizontal = Spacing.gutter)
                            .padding(top = Spacing.s, bottom = Spacing.xxl),
                        verticalArrangement = Arrangement.spacedBy(Spacing.xl),
                    ) {
                        PromoFields(editor, list)
                        if (editor.code != null) {
                            YardButton("Delete promo code", icon = YardIcons.Trash, style = YardButtonStyle.Destructive, isLoading = editor.removing, enabled = !editor.saving) {
                                haptics.click()
                                deleting = true
                            }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().background(Color.yard.bg).navigationBarsPadding().padding(horizontal = Spacing.gutter, vertical = Spacing.m)) {
                    YardButton(
                        if (isNew) "Create promo code" else "Save promo code",
                        isLoading = editor.saving,
                        enabled = (isNew || editor.dirty) && !editor.removing,
                    ) { run { editor.save() } }
                }
            }
            error != null -> EmptyState.Error(error, Modifier.weight(1f)) { list.load() }
            list.codes != null && !isNew -> EmptyState("That promo code doesn't exist any more.", Modifier.weight(1f), icon = YardIcons.Tag)
            else -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                repeat(4) { Skeleton(Modifier.fillMaxWidth().height(80.dp)) }
            }
        }
    }

    val code = editor?.code
    if (deleting && code != null) {
        StudioPromoDeleteSheet(code, onDismiss = { deleting = false }) { run { editor.delete() } }
    }
}

// region The form

@Composable
private fun PromoFields(editor: StudioPromoCodeEditor, list: StudioPromoCodesModel) {
    val f = editor.form
    val e = editor.errors
    val ro = editor.busy
    val code = editor.code
    if (editor.otherErrors.isNotEmpty()) {
        Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            editor.otherErrors.forEach { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
        if (code != null && editor.isLocked) {
            StudioPromoCodeRow(code, list.collections.orEmpty())
            ReadOnlyNote("Shoppers have used this code, so the code, its discount and what it applies to stay as they are.")
        } else {
            ShippingFieldBlock("Code", hint = "Not case-sensitive for shoppers.", error = e["code"]) {
                StudioTextField(
                    f.code, { v -> editor.edit { it.copy(code = PromoCodes.clean(v)) } }, "NIGHTBUS15", label = "Code",
                    error = red(e["code"]), capitalization = KeyboardCapitalization.Characters, imeAction = ImeAction.Next, readOnly = ro,
                )
            }
        }
        ShippingFieldBlock("Internal note", optional = true, error = e["note"]) {
            StudioTextField(
                f.note, { v -> editor.edit { it.copy(note = v.take(StudioPromoCodeRules.NOTE_MAX)) } }, "For the newsletter", label = "Internal note",
                error = red(e["note"]), readOnly = ro,
            )
        }
    }
    if (!editor.isLocked) {
        DiscountFields(editor, ro)
        ScopeFields(editor, list, ro)
    }
    DatesGroup(editor, ro)
    LimitsGroup(editor, ro)
    if (code != null) {
        StudioGroup(null) {
            StudioSwitchRow("Paused", f.paused, detail = "Shoppers can't use the code while it's paused.", enabled = !ro) { on -> editor.edit { it.copy(paused = on) } }
        }
    }
}

/** A red edge without a second message: the block shows the words. */
private fun red(error: String?): String? = if (error != null) "" else null

@Composable
private fun DiscountFields(editor: StudioPromoCodeEditor, ro: Boolean) {
    val f = editor.form
    val error = editor.errors["value"]
    val percent = f.discount == StudioPromoCode.Discount.Percentage
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        ShippingFieldBlock("Discount") {
            SegmentedPill(f.discount, StudioPromoCode.Discount.entries, { next -> if (!ro) editor.edit { StudioPromoCodeRules.withDiscount(it, next) } }) { it.title }
        }
        val label = if (percent) "Percentage off" else "Amount off (${editor.currency})"
        ShippingFieldBlock(label, error = error, hint = if (percent) null else "Never more than 90% of the pieces it covers.") {
            StudioTextField(
                f.value, { v -> editor.edit { it.copy(value = v.take(14)) } }, if (percent) "10" else "5,000", label = label, error = red(error),
                keyboardType = if (percent) KeyboardType.Number else KeyboardType.Decimal, capitalization = KeyboardCapitalization.None, readOnly = ro,
            )
        }
    }
}

@Composable
private fun ScopeFields(editor: StudioPromoCodeEditor, list: StudioPromoCodesModel, ro: Boolean) {
    val f = editor.form
    var showsProducts by remember { mutableStateOf(false) }
    var showsCollections by remember { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        ShippingFieldBlock("Applies to") {
            SegmentedPill(f.scope, StudioPromoCode.Scope.entries, { next -> if (!ro) editor.edit { it.copy(scope = next) } }) { it.title }
        }
        when (f.scope) {
            StudioPromoCode.Scope.All -> Unit
            StudioPromoCode.Scope.Collection -> {
                val collections = list.collections
                val none = collections?.isEmpty() == true
                val error = editor.errors["collectionIds"]
                ShippingFieldBlock("Collection", error = error, hint = if (none) "You have no collections yet. Make one on yardstore.space." else null) {
                    Box {
                        PromoChoice(
                            "Collection",
                            if (f.collectionId == null) null else StudioPromoCodeRules.collectionName(f.collectionId, collections.orEmpty()) ?: "A collection",
                            "Choose a collection", YardIcons.CaretDownBold, error != null, enabled = !ro && !collections.isNullOrEmpty(),
                        ) { showsCollections = true }
                        BagOptionsMenu(
                            showsCollections, collections.orEmpty().map { it.id to it.name }, f.collectionId.orEmpty(), { showsCollections = false },
                        ) { id ->
                            showsCollections = false
                            editor.edit { it.copy(collectionId = id) }
                        }
                    }
                }
            }
            StudioPromoCode.Scope.Products -> {
                val error = editor.errors["productIds"]
                ShippingFieldBlock("Products", error = error) {
                    PromoChoice(
                        "Products", if (f.productIds.isEmpty()) null else StudioPromoCodeRules.productsText(f.productIds.size),
                        "Choose products", YardIcons.CaretRightBold, error != null, enabled = !ro,
                    ) { showsProducts = true }
                }
            }
        }
    }
    if (showsProducts) {
        val studio = LocalStudioStore.current
        val products = remember { StudioPromoProductsModel(studio) }
        StudioPromoProductsSheet(products, f.productIds, onDismiss = { showsProducts = false }) { ids -> editor.edit { it.copy(productIds = ids) } }
    }
}

/** Looks like a [StudioTextField]; opens a menu or a list. */
@Composable
private fun PromoChoice(label: String, value: String?, placeholder: String, icon: ImageVector, isWrong: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    val haptics = rememberYardHaptics()
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .background(Color.yard.surface2, shape)
            .border(if (isWrong) 2.dp else 1.dp, if (isWrong) Color.yard.danger else Color.yard.line, shape)
            .semantics(mergeDescendants = true) { contentDescription = "$label, ${value ?: placeholder}" }
            .pressableClick(enabled = enabled, onClickLabel = placeholder) { haptics.click(); onClick() }
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        Text(value ?: placeholder, style = YardFonts.body, color = if (value == null) Color.yard.ink3 else Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Icon(icon, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun DatesGroup(editor: StudioPromoCodeEditor, ro: Boolean) {
    val f = editor.form
    val isNew = editor.code == null
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        StudioGroup("Dates") {
            PromoDayRow("Starts", f.startsOn, from = if (isNew) editor.today else null, editor.errors["startsOn"], enabled = !ro) { day -> editor.edit { it.copy(startsOn = day) } }
            PromoDivider()
            StudioSwitchRow("No end date", f.noEnd, enabled = !ro) { on -> editor.edit { it.copy(noEnd = on) } }
            if (!f.noEnd) {
                PromoDivider()
                PromoDayRow("Ends", f.endsOn, from = f.startsOn, editor.errors["endsOn"], enabled = !ro) { day -> editor.edit { it.copy(endsOn = day) } }
            }
        }
        Text(
            "Dates follow your brand's time zone: a code starts at midnight on its first day and ends at 23:59 on its last.",
            style = YardFonts.caption,
            color = Color.yard.ink3,
        )
    }
}

@Composable
private fun LimitsGroup(editor: StudioPromoCodeEditor, ro: Boolean) {
    val f = editor.form
    val error = editor.errors["usageLimit"]
    StudioGroup("Limits") {
        StudioSwitchRow("Limit total uses", f.isLimited, enabled = !ro) { on -> editor.edit { it.copy(isLimited = on) } }
        if (f.isLimited) {
            ShippingFieldBlock("Total uses", Modifier.padding(horizontal = Spacing.l).padding(bottom = Spacing.m), error = error) {
                StudioTextField(
                    f.usageLimit, { v -> editor.edit { it.copy(usageLimit = v.filter { c -> c in '0'..'9' }.take(7)) } }, "100", label = "Total uses", error = red(error),
                    keyboardType = KeyboardType.Number, capitalization = KeyboardCapitalization.None, readOnly = ro,
                )
            }
        }
        PromoDivider()
        StudioSwitchRow("One use per customer", f.oncePerCustomer, enabled = !ro) { on -> editor.edit { it.copy(oncePerCustomer = on) } }
    }
}

@Composable
private fun PromoDivider() = HorizontalDivider(Modifier.padding(start = Spacing.l), color = Color.yard.line)

// endregion

// region Days

/** A day of the form; tapping it opens the calendar, from [from] on (null: any day). */
@Composable
private fun PromoDayRow(title: String, day: String, from: String?, error: String?, enabled: Boolean, onPick: (String) -> Unit) {
    val haptics = rememberYardHaptics()
    var picking by remember { mutableStateOf(false) }
    Column(
        Modifier
            .fillMaxWidth()
            .pressableClick(enabled = enabled, onClickLabel = "Choose a date") { haptics.click(); picking = true }
            .padding(horizontal = Spacing.l, vertical = Spacing.m),
        verticalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            Text(title, style = YardFonts.body, color = Color.yard.ink, modifier = Modifier.weight(1f))
            Text(StudioPromoDay.text(day), style = YardFonts.bodyEmphasis.monospacedDigits(), color = Color.yard.ink)
            Icon(YardIcons.CalendarBlank, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(20.dp))
        }
        if (error != null) Text(error, style = YardFonts.captionEmphasis, color = Color.yard.danger)
    }
    if (picking) PromoDayDialog(day, from, onDismiss = { picking = false }) { picking = false; onPick(it) }
}

/** The system calendar in Yard's colours. Days are midnight UTC, so no time zone moves them. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PromoDayDialog(day: String, from: String?, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val first = from?.let { StudioPromoDay.millis(it) }
    val state = rememberDatePickerState(
        initialSelectedDateMillis = StudioPromoDay.millis(day),
        selectableDates = remember(first) {
            object : SelectableDates {
                override fun isSelectableDate(utcTimeMillis: Long): Boolean = first == null || utcTimeMillis >= first
                override fun isSelectableYear(year: Int): Boolean = from == null || year >= (from.take(4).toIntOrNull() ?: 0)
            }
        },
    )
    val colors = DatePickerDefaults.colors(
        containerColor = Color.yard.surface,
        titleContentColor = Color.yard.ink2,
        headlineContentColor = Color.yard.ink,
        weekdayContentColor = Color.yard.ink3,
        subheadContentColor = Color.yard.ink2,
        navigationContentColor = Color.yard.ink,
        yearContentColor = Color.yard.ink,
        currentYearContentColor = Color.yard.ink,
        selectedYearContainerColor = Color.yard.ink,
        selectedYearContentColor = Color.yard.bg,
        dayContentColor = Color.yard.ink,
        disabledDayContentColor = Color.yard.ink3.copy(alpha = 0.5f),
        selectedDayContainerColor = Color.yard.ink,
        selectedDayContentColor = Color.yard.bg,
        todayContentColor = Color.yard.ink,
        todayDateBorderColor = Color.yard.ink3,
        dividerColor = Color.yard.line,
    )
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = { state.selectedDateMillis?.let { onPick(StudioPromoDay.iso(it)) } }, enabled = state.selectedDateMillis != null) {
                Text("Choose", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", style = YardFonts.body, color = Color.yard.ink) } },
        colors = colors,
    ) {
        DatePicker(state, showModeToggle = false, colors = colors)
    }
}

// endregion

// region Choosing products

/** The shop's products, searched and paged: what a code can be for. */
class StudioPromoProductsModel(private val store: StudioStore?, preview: List<StudioProduct>? = null) {
    var query by mutableStateOf("")
    var products by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private var nextOffset by mutableStateOf<Int?>(null)
    val hasMore: Boolean get() = nextOffset != null

    suspend fun load() {
        val store = store ?: return
        try {
            val page = store.products(q = query)
            products = page.products
            nextOffset = page.nextOffset
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            products = null
            error = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        }
    }

    suspend fun loadMore() {
        val store = store ?: return
        val offset = nextOffset ?: return
        val asked = query
        nextOffset = null
        try {
            val page = store.products(q = asked, offset = offset)
            if (asked != query) return
            products = (products.orEmpty() + page.products).distinctBy { it.id }
            nextOffset = page.nextOffset
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (asked == query) nextOffset = offset
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, FlowPreview::class)
@Composable
private fun StudioPromoProductsSheet(model: StudioPromoProductsModel, chosen: List<String>, onDismiss: () -> Unit, onChange: (List<String>) -> Unit) {
    LaunchedEffect(model) {
        model.load()
        snapshotFlow { model.query }.drop(1).debounce(350).distinctUntilChanged().collect { model.load() }
    }
    YardSheet(onDismissRequest = onDismiss, skipPartiallyExpanded = true) {
        StudioPromoProductsContent(model, chosen, onDismiss, onChange)
    }
}

@Composable
internal fun StudioPromoProductsContent(model: StudioPromoProductsModel, chosen: List<String>, onClose: () -> Unit, onChange: (List<String>) -> Unit) {
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().fillMaxHeight(0.94f)) {
        YardSheetHeader("Choose products", subtitle = if (chosen.isEmpty()) null else "${StudioPromoCodeRules.productsText(chosen.size)} chosen", onClose = onClose)
        StudioSearchField(model.query, { model.query = it }, Modifier.padding(horizontal = Spacing.gutter))
        val list = model.products
        val error = model.error
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(Spacing.gutter),
            verticalArrangement = Arrangement.spacedBy(Spacing.s),
        ) {
            when {
                list == null && error != null -> item { EmptyState.Error(error) { model.load() } }
                list == null -> items(4) { Skeleton(Modifier.fillMaxWidth().height(76.dp)) }
                list.isEmpty() -> item {
                    if (model.query.isNotBlank()) EmptyState("Nothing matches", message = "Try another word.", icon = YardIcons.Package)
                    else EmptyState("No products yet", message = "Add a product first, then choose it here.", icon = YardIcons.Package)
                }
                else -> {
                    items(list, key = { it.id }) { p ->
                        val picked = p.id in chosen
                        PromoProductRow(p, picked) {
                            haptics.tick()
                            onChange(if (picked) chosen - p.id else chosen + p.id)
                        }
                    }
                    if (model.hasMore) item { LaunchedEffect(list.size) { scope.launch { model.loadMore() } } }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = Spacing.gutter, vertical = Spacing.m),
            horizontalArrangement = Arrangement.spacedBy(Spacing.s),
        ) {
            if (chosen.isNotEmpty()) {
                YardButton("Clear", style = YardButtonStyle.Secondary, fullWidth = false) { haptics.tick(); onChange(emptyList()) }
            }
            YardButton("Done", Modifier.weight(1f)) { onClose() }
        }
    }
}

@Composable
private fun PromoProductRow(p: StudioProduct, picked: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .background(Color.yard.surface, YardShapes.card)
            .semantics { role = Role.Checkbox; selected = picked }
            .pressableClick(role = null, onClickLabel = "Select ${p.title}", onClick = onClick)
            .padding(Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        StudioTick(picked)
        RemoteImage(Config.url(p.imageUrl), Modifier.size(52.dp).clip(YardShapes.small), maxPixelSize = 200, contentDescription = null)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(p.title, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(studioMoney(p.priceMinor, p.currency), style = YardFonts.callout.monospacedDigits(), color = Color.yard.ink2)
        }
    }
}

// endregion

// region Previews

@Composable
private fun PromoEditorPreview(code: StudioPromoCode?) {
    val list = remember { StudioPromoPreview.model() }
    val editor = remember { StudioPromoCodeEditor(list, code, StudioPromoShop("NGN", "Africa/Lagos"), Instant.parse("2026-12-29T09:00:00Z")) }
    Column(Modifier.background(Color.yard.bg).padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.xl)) { PromoFields(editor, list) }
}

@Preview(name = "Create promo code — dark", heightDp = 900)
@Composable
private fun PromoCreateDarkPreview() = YardPreview(darkTheme = true) { PromoEditorPreview(null) }

@Preview(name = "Edit promo code — light", heightDp = 900)
@Composable
private fun PromoEditLightPreview() = YardPreview(darkTheme = false) { PromoEditorPreview(StudioPromoPreview.codes[0]) }

// endregion
