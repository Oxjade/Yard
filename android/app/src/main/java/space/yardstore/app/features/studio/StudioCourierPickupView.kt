package space.yardstore.app.features.studio

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Science
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Tag
import space.yardstore.app.designsystem.components.TagStyle
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.features.bag.GeoFix
import space.yardstore.app.features.bag.LocateFill
import space.yardstore.app.features.bag.UseMyLocation
import kotlin.coroutines.cancellation.CancellationException

// region API

/** GET /api/studio/shipping/courier (any member). */
suspend fun StudioStore.courierSettings(): StudioCourierSettings =
    call { it.get(p("/api/studio/shipping/courier")) }

/** PUT /api/studio/shipping/courier (shipping.manage): validated with the courier service when one is connected. */
suspend fun StudioStore.saveCourierSettings(body: JsonObject): StudioCourierSettings =
    call { it.put(p("/api/studio/shipping/courier"), body) }

/** GET /api/studio/shipping (any member): the raw JSON, so a save can send everything back. */
suspend fun StudioStore.shippingProfile(): StudioShippingData =
    StudioShippingData.of(call { it.get<JsonObject>(p("/api/studio/shipping")) })

/** PUT /api/studio/shipping (shipping.manage): replaces the whole profile; answers the new one. */
suspend fun StudioStore.saveShippingProfile(body: JsonObject): StudioShippingData =
    StudioShippingData.of(call { it.put<JsonObject>(p("/api/studio/shipping"), body) })

// endregion

/**
 * Studio › Me › Shipping › Courier pickup (website `courier-pickup.tsx`): where couriers collect,
 * and the parcel used to price products without a weight. Members without `shipping.manage` read it.
 */
class StudioCourierPickupModel(
    private val store: StudioStore?,
    preview: StudioCourierSettings? = null,
    previewCanManage: Boolean = true,
    previewRole: String? = null,
) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var draft by mutableStateOf(CourierPickupRules.toDraft(preview))
        private set
    var errors by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var saving by mutableStateOf(false)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set
    var canManage by mutableStateOf(previewCanManage)
        private set
    var role by mutableStateOf(previewRole)
        private set
    /** The last save's notice (saved, not verified yet), shown under the header until the next save. */
    var notice by mutableStateOf(preview?.notice)
        private set

    suspend fun load() {
        val store = store ?: return
        try {
            val d = store.courierSettings()
            apply(d)
            loadError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (data == null) loadError = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        }
        canManage = store.can("shipping.manage")
        role = store.memberRole
    }

    private fun apply(d: StudioCourierSettings) {
        data = d
        draft = CourierPickupRules.toDraft(d)
    }

    /** Edits a field; the coordinates go once the address isn't where they were taken. */
    fun edit(change: (CourierDraft) -> CourierDraft) {
        draft = CourierPickupRules.keepCoords(change(draft))
        if (errors.isNotEmpty()) errors = emptyMap()
    }

    /** "Use my current location": fills the empty fields from the fix. */
    fun applyFix(fix: GeoFix): LocateFill {
        val (next, result) = CourierPickupRules.fill(fix, draft)
        draft = next
        return result
    }

    /** Saves; null on success with the toast line, else the error sentence. */
    suspend fun save(): Pair<String, CourierPickupRules.SaveTone>? {
        if (!canManage || saving) return null
        errors = CourierPickupRules.validate(draft)
        val body = CourierPickupRules.body(draft) ?: return null
        val store = store ?: return null
        saving = true
        return try {
            val r = store.saveCourierSettings(body)
            apply(r)
            notice = r.notice?.ifBlank { null }
            store.courierSaved()
            CourierPickupRules.savedMessage(r)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val api = if (e is APIError) e else APIError.network(e)
            val f = CourierPickupRules.fieldErrors(api.fields)
            if (f.isNotEmpty()) errors = f
            APIError.messageFor(api) to CourierPickupRules.SaveTone.Error
        } finally {
            saving = false
        }
    }
}

@Composable
fun StudioCourierPickupView() {
    val studio = LocalStudioStore.current
    val model: StudioCourierPickupModel = viewModel(key = "studio-courier-${studio.generation}") { StudioCourierPickupModel(studio) }
    LaunchedEffect(model) { model.load() }
    StudioCourierPickupScreen(model)
}

@Composable
internal fun StudioCourierPickupScreen(model: StudioCourierPickupModel) {
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar("Courier pickup", back = back)
        val d = model.data
        when {
            d == null && model.loadError != null -> EmptyState.Error(model.loadError.orEmpty(), Modifier.weight(1f)) { model.load() }
            d == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Skeleton(Modifier.fillMaxWidth().height(120.dp))
                repeat(4) { Skeleton(Modifier.fillMaxWidth().height(52.dp)) }
            }
            else -> AdaptiveContent(Modifier.weight(1f)) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .imePadding()
                        .navigationBarsPadding()
                        .padding(horizontal = Spacing.gutter)
                        .padding(top = Spacing.s, bottom = Spacing.xxl),
                    verticalArrangement = Arrangement.spacedBy(Spacing.l),
                ) {
                    CourierPickupHeader(d, model.notice)
                    if (!model.canManage) ReadOnlyNote(StudioShippingRules.roleCantSentence(model.role) + " You can read these settings.")
                    CourierPickupFields(model, d)
                    if (model.canManage) {
                        YardButton(CourierPickupRules.saveTitle(d), isLoading = model.saving) {
                            scope.launch {
                                val r = model.save()
                                if (r == null) {
                                    if (model.errors.isNotEmpty()) haptics.reject()
                                    return@launch
                                }
                                when (r.second) {
                                    CourierPickupRules.SaveTone.Success -> { haptics.success(); toast.show(r.first, Toast.Style.Success, durationMillis = 2600) }
                                    CourierPickupRules.SaveTone.Notice -> toast.show(r.first, Toast.Style.Info, durationMillis = 4000)
                                    CourierPickupRules.SaveTone.Error -> { haptics.reject(); toast.show(r.first, Toast.Style.Error, durationMillis = 5000) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Title, intro, status badge, sandbox note and the one status line (website header). */
@Composable
private fun CourierPickupHeader(d: StudioCourierSettings, notice: String?) {
    Column(
        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            Box(Modifier.size(40.dp).background(Color.yard.surface2, CircleShape), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.LocalShipping, contentDescription = null, tint = if (d.available) Color.yard.violet else Color.yard.ink3, modifier = Modifier.size(20.dp))
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                Text("Courier pickup" + (d.provider?.label?.ifBlank { null }?.let { " with $it" } ?: ""), style = YardFonts.headline, color = Color.yard.ink)
                when (CourierPickupRules.status(d)) {
                    CourierPickupStatus.CityPoint -> Tag(CourierPickupRules.statusLabel(d), style = TagStyle.Violet, icon = Icons.Outlined.LocationOn)
                    CourierPickupStatus.Verified -> Tag("Verified", style = TagStyle.Success, icon = Icons.Filled.Verified)
                    CourierPickupStatus.NotVerified -> Tag("Not verified", style = TagStyle.Danger)
                    CourierPickupStatus.NotSet -> Tag("Not set", style = TagStyle.Neutral)
                }
            }
        }
        Text(CourierPickupRules.intro(d), style = YardFonts.caption, color = Color.yard.ink2)
        if (d.provider?.sandbox == true) {
            Row(
                Modifier.fillMaxWidth().background(Color.yard.surface2, YardShapes.small).padding(Spacing.m),
                horizontalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                Icon(Icons.Outlined.Science, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(16.dp))
                Text("Test mode: bookings go to the courier service's sandbox. No courier collects and nothing is charged.", style = YardFonts.caption, color = Color.yard.ink2)
            }
        }
        CourierPickupRules.statusLine(d)?.let { (line, ok) -> StatusLine(line, ok) }
        if (notice != null) StatusLine(notice, ok = false)
    }
}

@Composable
private fun StatusLine(text: String, ok: Boolean) {
    Row(Modifier.semantics { liveRegion = LiveRegionMode.Polite }, horizontalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        Icon(
            if (ok) Icons.Outlined.CheckCircle else Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = if (ok) Color.yard.violet else Color.yard.ink2,
            modifier = Modifier.size(14.dp).offset(y = 2.dp),
        )
        Text(text, style = YardFonts.caption, color = Color.yard.ink2)
    }
}

@Composable
internal fun ReadOnlyNote(text: String) {
    Row(
        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.small).border(1.dp, Color.yard.line, YardShapes.small).padding(Spacing.m),
        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        Icon(Icons.Outlined.Lock, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(16.dp).offset(y = 1.dp))
        Text(text, style = YardFonts.caption, color = Color.yard.ink2)
    }
}

/** A labelled form field: label (and "Optional"), the input, then the error or the hint. */
@Composable
internal fun ShippingFieldBlock(label: String, modifier: Modifier = Modifier, optional: Boolean = false, hint: String? = null, error: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.xs)) {
            Text(label, style = YardFonts.captionEmphasis, color = Color.yard.ink)
            if (optional) Text("Optional", style = YardFonts.caption, color = Color.yard.ink3)
        }
        content()
        if (error != null) Text(error, style = YardFonts.captionEmphasis, color = Color.yard.danger)
        else if (hint != null) Text(hint, style = YardFonts.caption, color = Color.yard.ink3)
    }
}

@Composable
private fun CourierPickupFields(model: StudioCourierPickupModel, d: StudioCourierSettings) {
    val draft = model.draft
    val e = model.errors
    val ro = !model.canManage || model.saving
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
        ShippingFieldBlock("Contact name", optional = true, hint = CourierPickupRules.NAME_HINT, error = e["contactName"]) {
            StudioTextField(draft.contactName, { v -> model.edit { it.copy(contactName = v.take(120)) } }, "Ada Okafor", label = "Contact name", error = if (e["contactName"] != null) "" else null, capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next, readOnly = ro)
        }
        ShippingFieldBlock("Phone", hint = "The courier calls this number on pickup day.", error = e["phone"]) {
            StudioTextField(draft.phone, { v -> model.edit { it.copy(phone = v.take(24)) } }, "0803 123 4567", label = "Phone", error = if (e["phone"] != null) "" else null, keyboardType = KeyboardType.Phone, imeAction = ImeAction.Next, readOnly = ro)
        }
        ShippingFieldBlock("Email", optional = true, hint = CourierPickupRules.EMAIL_HINT, error = e["email"]) {
            StudioTextField(draft.email, { v -> model.edit { it.copy(email = v.take(200)) } }, "you@yourshop.com", label = "Email", error = if (e["email"] != null) "" else null, keyboardType = KeyboardType.Email, capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Next, readOnly = ro)
        }
        ShippingFieldBlock("Country", hint = CourierPickupRules.countryHint(d), error = e["country"]) {
            StudioTextField(CourierPickupRules.countryName(draft.country), {}, "Country", label = "Country", readOnly = true)
        }
        if (model.canManage) {
            UseMyLocation(onFix = { fix -> model.applyFix(fix) }, actor = "brand", enabled = !model.saving)
        }
        ShippingFieldBlock("Street address", hint = "Street, number and area, as a courier would find it. Shoppers never see it.", error = e["address"]) {
            StudioTextField(draft.address, { v -> model.edit { it.copy(address = v.take(300)) } }, "12 Bode Thomas Street, Surulere", label = "Street address", error = if (e["address"] != null) "" else null, capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next, readOnly = ro)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            ShippingFieldBlock("City", Modifier.weight(1f), error = e["city"]) {
                StudioTextField(draft.city, { v -> model.edit { it.copy(city = v.take(80)) } }, "Lagos", label = "City", error = if (e["city"] != null) "" else null, capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next, readOnly = ro)
            }
            ShippingFieldBlock("State", Modifier.weight(1f), optional = true, error = e["state"]) {
                StudioTextField(draft.state, { v -> model.edit { it.copy(state = v.take(80)) } }, "Lagos", label = "State", error = if (e["state"] != null) "" else null, capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next, readOnly = ro)
            }
        }
        ShippingFieldBlock("Weight per piece (kg)", hint = "Packed, for products without their own weight.", error = e["parcelWeightGrams"]) {
            StudioTextField(draft.weight, { v -> model.edit { it.copy(weight = CourierPickupRules.weightInput(v)) } }, "0.5", label = "Weight per piece in kilograms", error = if (e["parcelWeightGrams"] != null) "" else null, keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Next, readOnly = ro)
        }
        ShippingFieldBlock("Box size (cm)", hint = "Length × width × height of your usual box.", error = e["dims"]) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                val err = if (e["dims"] != null) "" else null
                StudioTextField(draft.length, { v -> model.edit { it.copy(length = CourierPickupRules.dimInput(v)) } }, "30", Modifier.weight(1f), label = "Length in cm", error = err, keyboardType = KeyboardType.Number, imeAction = ImeAction.Next, readOnly = ro)
                Text("×", color = Color.yard.ink3)
                StudioTextField(draft.width, { v -> model.edit { it.copy(width = CourierPickupRules.dimInput(v)) } }, "25", Modifier.weight(1f), label = "Width in cm", error = err, keyboardType = KeyboardType.Number, imeAction = ImeAction.Next, readOnly = ro)
                Text("×", color = Color.yard.ink3)
                StudioTextField(draft.height, { v -> model.edit { it.copy(height = CourierPickupRules.dimInput(v)) } }, "10", Modifier.weight(1f), label = "Height in cm", error = err, keyboardType = KeyboardType.Number, readOnly = ro)
            }
        }
    }
}

/**
 * Courier readiness on Studio Home and Shipping (website `courier-ready-banner.tsx`): shown to
 * members with `shipping.manage` while couriers are on and the brand isn't courier-ready; closed
 * for this run of the app; gone once the address is verified.
 */
@Composable
fun StudioCourierReadyBanner(modifier: Modifier = Modifier, onOpen: () -> Unit) {
    val studio = LocalStudioStore.current
    var data by remember(studio.generation) { mutableStateOf<StudioCourierSettings?>(null) }
    val revision = studio.courierRevision
    LaunchedEffect(studio.generation, revision) {
        try {
            // The brand session's profile first: only members who can change shipping are asked.
            studio.call { }
            if (!studio.can("shipping.manage")) return@LaunchedEffect
            data = studio.courierSettings()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }
    val brandId = studio.activeBrand?.id
    val banner = CourierBanner.of(data) ?: return
    if (StudioCourierBannerDismissals.isDismissed(brandId)) return
    StudioCourierBannerCard(banner, modifier, onOpen = onOpen) { StudioCourierBannerDismissals.dismiss(brandId) }
}

/** The banner's card (stateless: screenshots use it directly). */
@Composable
fun StudioCourierBannerCard(banner: CourierBanner, modifier: Modifier = Modifier, onOpen: () -> Unit, onDismiss: () -> Unit) {
    val haptics = rememberYardHaptics()
    val (title, detail, action) = when (banner) {
        is CourierBanner.CityPoint -> Triple(banner.title, banner.detail, banner.action)
        is CourierBanner.NeedsPickup -> Triple(banner.title, banner.detail, banner.action)
    }
    val city = banner is CourierBanner.CityPoint
    Box(
        modifier
            .fillMaxWidth()
            .background(Color.yard.surface, YardShapes.card)
            .border(1.dp, if (city) Color.yard.line else Color.yard.purple, YardShapes.card)
            .semantics(mergeDescendants = false) { liveRegion = LiveRegionMode.Polite },
    ) {
        Column(Modifier.padding(Spacing.l).padding(end = 28.dp), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
            Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m), verticalAlignment = Alignment.Top) {
                Box(
                    Modifier.size(40.dp).background(if (city) Color.yard.surface2 else Color.yard.purple.copy(alpha = 0.2f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(if (city) Icons.Outlined.LocationOn else Icons.Outlined.LocalShipping, contentDescription = null, tint = if (city) Color.yard.ink2 else Color.yard.violet, modifier = Modifier.size(20.dp))
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(title, style = YardFonts.bodyEmphasis, color = Color.yard.ink)
                    if (detail.isNotBlank()) Text(detail, style = YardFonts.caption, color = Color.yard.ink2)
                }
            }
            YardButton(action, style = space.yardstore.app.designsystem.components.YardButtonStyle.Secondary, size = space.yardstore.app.designsystem.components.YardButtonSize.Small, fullWidth = false) {
                haptics.click()
                onOpen()
            }
        }
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .padding(Spacing.xs)
                .size(40.dp)
                .pressableClick(onClickLabel = "Dismiss for now") { haptics.tick(); onDismiss() },
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Outlined.Close, contentDescription = "Dismiss for now", tint = Color.yard.ink3, modifier = Modifier.size(18.dp))
        }
    }
}
