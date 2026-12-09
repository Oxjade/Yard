package space.yardstore.app.features.studio

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Storefront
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.WebPages
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.Chip
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Tag
import space.yardstore.app.designsystem.components.TagStyle
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSwitch
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.features.bag.BagMarkets
import kotlin.coroutines.cancellation.CancellationException

/**
 * Studio › Me › Shipping (website `shipping-view.tsx`): dispatch (origin), handling time, cutoff and
 * ship days, and each zone's methods with transit, price and "free over". PUT replaces the whole
 * profile, so the save sends back everything the GET gave ([StudioShippingRules.body]); what a phone
 * doesn't edit (pickup point, closures, zone names/countries, adding or removing zones, extra price
 * tiers) is shown read-only with a link to the website.
 */
class StudioShippingModel(private val store: StudioStore?, preview: StudioShippingData? = null, previewCanManage: Boolean = true, previewRole: String? = null) : ViewModel() {
    var data by mutableStateOf(preview)
        private set
    var initial by mutableStateOf(preview?.let { StudioShippingRules.fromDto(it.dto) })
        private set
    var form by mutableStateOf(initial)
        private set
    var submitted by mutableStateOf(false)
        private set
    var serverErrors by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var saving by mutableStateOf(false)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set
    var canManage by mutableStateOf(previewCanManage)
        private set
    var role by mutableStateOf(previewRole)
        private set

    val currency: String get() = data?.dto?.profile?.currency?.ifBlank { null } ?: data?.dto?.brand?.currency.orEmpty()
    val dirty: Boolean get() = form != initial
    val localErrors: Map<String, String> get() = form?.let { StudioShippingRules.validate(it, currency) } ?: emptyMap()
    val errors: Map<String, String> get() = StudioShippingRules.mergedErrors(localErrors, submitted, serverErrors)

    suspend fun load() {
        val store = store ?: return
        try {
            apply(store.shippingProfile())
            loadError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (data == null) loadError = APIError.messageFor(if (e is APIError) e else APIError.network(e))
        }
        canManage = store.can("shipping.manage")
        role = store.memberRole
    }

    private fun apply(d: StudioShippingData) {
        data = d
        initial = StudioShippingRules.fromDto(d.dto)
        form = initial
    }

    fun edit(change: (ShippingForm) -> ShippingForm) {
        form = form?.let(change)
        if (serverErrors.isNotEmpty()) serverErrors = emptyMap()
    }

    fun editZone(i: Int, change: (ShippingZoneForm) -> ShippingZoneForm) = edit { f ->
        f.copy(zones = f.zones.mapIndexed { j, z -> if (j == i) change(z) else z })
    }

    fun editMethod(i: Int, k: Int, change: (ShippingMethodForm) -> ShippingMethodForm) = editZone(i) { z ->
        z.copy(methods = z.methods.mapIndexed { n, m -> if (n == k) change(m) else m })
    }

    fun discard() {
        form = initial
        submitted = false
        serverErrors = emptyMap()
    }

    /** Saves; the toast line and whether it worked, or null when nothing was sent (local errors). */
    suspend fun save(): Pair<String, Boolean>? {
        val d = data ?: return null
        val f = form ?: return null
        val start = initial ?: return null
        if (!dirty || saving || !canManage) return null
        submitted = true
        val body = StudioShippingRules.body(d, start, f) ?: return null
        val store = store ?: return null
        saving = true
        return try {
            apply(store.saveShippingProfile(body))
            submitted = false
            serverErrors = emptyMap()
            store.courierSaved()
            "Saved — product pages and checkout now use these settings." to true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val api = if (e is APIError) e else APIError.network(e)
            serverErrors = api.fields
            (if (e is APIError && e.status > 0) api.message else "Your shipping settings weren't saved. Check your connection and try again.") to false
        } finally {
            saving = false
        }
    }
}

@Composable
fun StudioShippingView() {
    val studio = LocalStudioStore.current
    val model: StudioShippingModel = viewModel(key = "studio-shipping-${studio.generation}") { StudioShippingModel(studio) }
    LaunchedEffect(model) { model.load() }
    StudioShippingScreen(model)
}

@Composable
internal fun StudioShippingScreen(model: StudioShippingModel, showsBanner: Boolean = true) {
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val context = LocalContext.current
    val dark = Color.yard.isDark
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    val openWeb = { WebPages.open(context, Config.webUrl("/studio/shipping"), darkTheme = dark) }
    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar("Shipping", back = back)
        val d = model.data
        val f = model.form
        when {
            (d == null || f == null) && model.loadError != null -> EmptyState(
                "Couldn't load your shipping settings.",
                Modifier.weight(1f),
                message = "${model.loadError} Nothing can be saved until they load.",
                icon = Icons.Outlined.LocalShipping,
                actionTitle = "Retry",
            ) { scope.launch { model.load() } }
            d == null || f == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                repeat(4) { Skeleton(Modifier.fillMaxWidth().height(120.dp)) }
            }
            else -> {
                val errors = model.errors
                val ro = !model.canManage || model.saving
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
                        Text(
                            "How long you take to dispatch, where you ship and what it costs. Product pages, the cart and checkout estimate delivery from these settings.",
                            style = YardFonts.callout,
                            color = Color.yard.ink2,
                        )
                        if (showsBanner) StudioCourierReadyBanner { nav.push(StudioRoute.CourierPickup) }
                        if (!model.canManage) ReadOnlyNote(StudioShippingRules.roleCantSentence(model.role) + " You can read these settings.")
                        if (model.submitted) StudioShippingRules.attentionLine(errors.size)?.let { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
                        DispatchSection(model, d, f, errors, ro, openWeb)
                        HandlingSection(model, d, f, errors, ro)
                        ZonesSection(model, d, f, errors, ro, openWeb)
                        ClosuresSection(d, openWeb)
                        ProvidersSection { nav.push(StudioRoute.CourierPickup) }
                    }
                }
                if (model.canManage) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .background(Color.yard.bg)
                            .navigationBarsPadding()
                            .padding(horizontal = Spacing.gutter, vertical = Spacing.m),
                        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (model.dirty) {
                            YardButton("Discard", style = YardButtonStyle.Secondary, fullWidth = false, enabled = !model.saving) {
                                haptics.tick()
                                model.discard()
                            }
                        }
                        YardButton("Save shipping", Modifier.weight(1f), isLoading = model.saving, enabled = model.dirty) {
                            scope.launch {
                                val r = model.save()
                                if (r == null) {
                                    if (model.errors.isNotEmpty()) haptics.reject()
                                    return@launch
                                }
                                if (r.second) haptics.success() else haptics.reject()
                                toast.show(r.first, if (r.second) Toast.Style.Success else Toast.Style.Error, durationMillis = if (r.second) 2600 else 5000)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** A titled section on one surface (the website's Panel). */
@Composable
private fun ShippingSection(title: String, description: String?, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        Text(title, style = YardFonts.title, color = Color.yard.ink)
        if (description != null) Text(description, style = YardFonts.caption, color = Color.yard.ink3)
        Column(
            Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l),
            verticalArrangement = Arrangement.spacedBy(Spacing.l),
            content = content,
        )
    }
}

@Composable
private fun WebLink(text: String, onOpen: () -> Unit) {
    YardButton(text, icon = Icons.Outlined.OpenInNew, style = YardButtonStyle.Ghost, size = YardButtonSize.Small, fullWidth = false) { onOpen() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DispatchSection(model: StudioShippingModel, d: StudioShippingData, f: ShippingForm, errors: Map<String, String>, ro: Boolean, openWeb: () -> Unit) {
    ShippingSection("Dispatch", "Where your parcels leave from. Shoppers see the city, never your address.") {
        ShippingFieldBlock("Ships from", error = errors["originCountry"]) {
            if (ro) {
                StudioTextField(CourierPickupRules.countryName(f.originCountry), {}, "Country", label = "Ships from", readOnly = true)
            } else {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Spacing.xs), verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                    BagMarkets.countries.forEach { c ->
                        Chip(c.name, isSelected = f.originCountry == c.code) { model.edit { it.copy(originCountry = c.code) } }
                    }
                }
            }
        }
        ShippingFieldBlock("City", error = errors["originCity"]) {
            StudioTextField(f.originCity, { v -> model.edit { it.copy(originCity = v.take(60)) } }, "Lagos", label = "City you ship from", error = if (errors["originCity"] != null) "" else null, capitalization = KeyboardCapitalization.Words, readOnly = ro)
        }
        val p = d.dto.profile
        val point = d.dto.pickupOptions.firstOrNull { it.id == p.pickupLocationId }
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m), verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("Free pickup from your store", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
                Text(
                    when {
                        p.localPickup && point != null -> "On, from ${point.name}, ${point.area}."
                        d.dto.pickupOptions.isEmpty() -> "Publish a store or showroom in Locations to offer pickup."
                        else -> "Off."
                    },
                    style = YardFonts.caption,
                    color = Color.yard.ink3,
                )
            }
            Tag(if (p.localPickup) "On" else "Off", style = if (p.localPickup) TagStyle.Success else TagStyle.Neutral)
        }
        if (model.canManage) WebLink("Change pickup on yardstore.space", openWeb)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HandlingSection(model: StudioShippingModel, d: StudioShippingData, f: ShippingForm, errors: Map<String, String>, ro: Boolean) {
    ShippingSection("Handling time", "Business days from an order to handing the parcel over. Weekends you don't ship on, public holidays and your closures don't count.") {
        ShippingFieldBlock("Dispatch within", hint = "Shoppers see “Usually dispatches in…” with these numbers.", error = errors["handlingMin"] ?: errors["handlingMax"]) {
            RangeFields(
                f.handlingMin, f.handlingMax, "business days", "Fewest business days", "Most business days",
                minError = errors["handlingMin"] != null, maxError = errors["handlingMax"] != null, ro = ro,
                onMin = { v -> model.edit { it.copy(handlingMin = v) } },
                onMax = { v -> model.edit { it.copy(handlingMax = v) } },
            )
        }
        val tz = d.dto.profile.timeZone.ifBlank { null }?.let { StudioShippingRules.timeZoneCity(it) }
        ShippingFieldBlock("Order cutoff", hint = "Orders after this time${tz?.let { " ($it time)" }.orEmpty()} count from the next business day.", error = errors["cutoffLocal"]) {
            StudioTextField(f.cutoffLocal, { v -> model.edit { it.copy(cutoffLocal = v.filter { c -> c.isDigit() || c == ':' }.take(5)) } }, "14:00", Modifier.width(120.dp), label = "Order cutoff, 24-hour time", error = if (errors["cutoffLocal"] != null) "" else null, keyboardType = KeyboardType.Number, readOnly = ro)
        }
        ShippingFieldBlock("Ships on", error = errors["workdays"]) {
            if (ro) {
                val days = StudioShippingRules.DAYS.filterIndexed { i, _ -> f.workdays and (1 shl i) != 0 }
                StudioTextField(days.joinToString(", ").ifEmpty { "No days" }, {}, "Days", label = "Ships on", readOnly = true)
            } else {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(Spacing.xs), verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                    StudioShippingRules.DAYS.forEachIndexed { i, day ->
                        val on = f.workdays and (1 shl i) != 0
                        Chip(day, isSelected = on) { model.edit { it.copy(workdays = it.workdays xor (1 shl i)) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun RangeFields(min: String, max: String, unit: String, minLabel: String, maxLabel: String, minError: Boolean, maxError: Boolean, ro: Boolean, onMin: (String) -> Unit, onMax: (String) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
        StudioTextField(min, { onMin(it.filter(Char::isDigit).take(2)) }, "0", Modifier.width(72.dp), label = minLabel, error = if (minError) "" else null, keyboardType = KeyboardType.Number, imeAction = ImeAction.Next, readOnly = ro)
        Text("to", style = YardFonts.body, color = Color.yard.ink3)
        StudioTextField(max, { onMax(it.filter(Char::isDigit).take(2)) }, "0", Modifier.width(72.dp), label = maxLabel, error = if (maxError) "" else null, keyboardType = KeyboardType.Number, readOnly = ro)
        Text(unit, style = YardFonts.callout, color = Color.yard.ink2)
    }
}

@Composable
private fun ZonesSection(model: StudioShippingModel, d: StudioShippingData, f: ShippingForm, errors: Map<String, String>, ro: Boolean, openWeb: () -> Unit) {
    val cur = model.currency
    ShippingSection("Zones & rates", "Prices per order to your brand, in $cur. The first zone that lists a country prices it; International covers every market no other zone does.") {
        errors["zones"]?.let { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
        f.zones.forEachIndexed { i, z ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(Color.yard.line))
            ZoneEditor(model, d, i, z, errors, ro)
        }
        if (model.canManage) {
            Text("Add or remove zones, rename them or change their countries on yardstore.space.", style = YardFonts.caption, color = Color.yard.ink3)
            WebLink("Edit zones on yardstore.space", openWeb)
        }
    }
}

@Composable
private fun ZoneEditor(model: StudioShippingModel, d: StudioShippingData, i: Int, z: ShippingZoneForm, errors: Map<String, String>, ro: Boolean) {
    val symbol = MoneyFormatter.info(model.currency.uppercase()).symbol
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            Column(Modifier.weight(1f)) {
                Text(z.name, style = YardFonts.headline, color = if (z.enabled) Color.yard.ink else Color.yard.ink2)
                Text(StudioShippingRules.countriesLabel(z.countries), style = YardFonts.caption, color = Color.yard.ink3)
            }
            YardSwitch(z.enabled, if (ro) null else { on -> model.editZone(i) { it.copy(enabled = on) } }, enabled = !ro)
        }
        errors["zones.$i.name"]?.let { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
        errors["zones.$i.countries"]?.let { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
        errors["zones.$i.methods"]?.let { Text(it, style = YardFonts.captionEmphasis, color = Color.yard.danger) }
        if (!z.enabled) {
            Text(StudioShippingRules.offZoneLine(z), style = YardFonts.caption, color = Color.yard.ink3)
            return@Column
        }
        z.methods.forEachIndexed { k, m ->
            val at = "zones.$i.methods.$k"
            Column(
                Modifier.fillMaxWidth().background(Color.yard.surface2, YardShapes.small).padding(Spacing.m),
                verticalArrangement = Arrangement.spacedBy(Spacing.m),
            ) {
                if (m.service == "pickup") {
                    val p = d.dto.profile
                    val point = d.dto.pickupOptions.firstOrNull { it.id == p.pickupLocationId }
                    Text("Pickup", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
                    Text(
                        if (p.localPickup && point != null) "Free, from ${point.name}, ${point.area}, for shoppers in that city."
                        else "Off. Turn on “Free pickup from your store” under Dispatch to offer it.",
                        style = YardFonts.caption,
                        color = Color.yard.ink2,
                    )
                    return@Column
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    Text(StudioShippingRules.serviceName(m.service), style = YardFonts.bodyEmphasis, color = Color.yard.ink, modifier = Modifier.weight(1f))
                    YardSwitch(m.enabled, if (ro) null else { on -> model.editMethod(i, k) { it.copy(enabled = on) } }, enabled = !ro)
                }
                if (!m.enabled) {
                    Text("Not offered to this zone.", style = YardFonts.caption, color = Color.yard.ink3)
                    return@Column
                }
                ShippingFieldBlock("Name shoppers see", error = errors["$at.label"]) {
                    StudioTextField(m.label, { v -> model.editMethod(i, k) { it.copy(label = v.take(40)) } }, StudioShippingRules.serviceName(m.service), label = "${StudioShippingRules.serviceName(m.service)} name", error = if (errors["$at.label"] != null) "" else null, readOnly = ro)
                }
                ShippingFieldBlock("In transit", hint = "Business days", error = errors["$at.transitMin"] ?: errors["$at.transitMax"]) {
                    RangeFields(
                        m.transitMin, m.transitMax, "days", "Fewest days in transit", "Most days in transit",
                        minError = errors["$at.transitMin"] != null, maxError = errors["$at.transitMax"] != null, ro = ro,
                        onMin = { v -> model.editMethod(i, k) { it.copy(transitMin = v) } },
                        onMax = { v -> model.editMethod(i, k) { it.copy(transitMax = v) } },
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    ShippingFieldBlock("Price ($symbol)", Modifier.weight(1f), error = errors["$at.price"]) {
                        StudioTextField(m.price, { v -> model.editMethod(i, k) { it.copy(price = v.take(14)) } }, "0", label = "${StudioShippingRules.serviceName(m.service)} price in ${model.currency}", error = if (errors["$at.price"] != null) "" else null, keyboardType = KeyboardType.Decimal, readOnly = ro)
                    }
                    if (m.service == "standard") {
                        ShippingFieldBlock("Free over ($symbol)", Modifier.weight(1f), optional = true, error = errors["$at.freeOver"]) {
                            StudioTextField(m.freeOver, { v -> model.editMethod(i, k) { it.copy(freeOver = v.take(14)) } }, "", label = "Free shipping over, in ${model.currency}", error = if (errors["$at.freeOver"] != null) "" else null, keyboardType = KeyboardType.Decimal, readOnly = ro)
                        }
                    } else {
                        Box(Modifier.weight(1f))
                    }
                }
                if (m.extraTiers > 0) {
                    Text(
                        "${if (m.extraTiers == 1) "One more price tier" else "${m.extraTiers} more price tiers"}, kept as they are. Edit tiers on yardstore.space.",
                        style = YardFonts.caption,
                        color = Color.yard.ink3,
                    )
                }
            }
        }
    }
}

@Composable
private fun ClosuresSection(d: StudioShippingData, openWeb: () -> Unit) {
    val origin = CourierPickupRules.countryName(d.dto.profile.originCountry)
    ShippingSection("Holidays & closures", "$origin's public holidays don't count as dispatch days. Closures are days your studio is shut.") {
        Text("Your closures", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
        if (d.dto.closures.isEmpty()) {
            Text("No closures. Every working day counts.", style = YardFonts.caption, color = Color.yard.ink2)
        } else {
            d.dto.closures.forEach { c -> Text(StudioShippingRules.closureLine(c), style = YardFonts.callout, color = Color.yard.ink) }
        }
        Text("Public holidays", style = YardFonts.bodyEmphasis, color = Color.yard.ink)
        if (d.dto.holidays.isEmpty()) {
            Text("No upcoming holidays on Yard's calendar for this country.", style = YardFonts.caption, color = Color.yard.ink2)
        } else {
            d.dto.holidays.take(6).forEach { h ->
                Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    Text(StudioShippingRules.day(h.date), style = YardFonts.caption, color = Color.yard.ink2, modifier = Modifier.width(92.dp))
                    Text(h.name + if (h.estimated) " (estimated)" else "", style = YardFonts.caption, color = Color.yard.ink, modifier = Modifier.weight(1f))
                }
            }
        }
        Text("Yard keeps the holiday calendar. Add or change closures on yardstore.space.", style = YardFonts.caption, color = Color.yard.ink3)
        WebLink("Edit closures on yardstore.space", openWeb)
    }
}

@Composable
private fun ProvidersSection(onCourier: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        Text("Delivery providers", style = YardFonts.title, color = Color.yard.ink)
        Text("Where your rates and estimates come from, and where couriers collect.", style = YardFonts.caption, color = Color.yard.ink3)
        Column(Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(vertical = Spacing.xs)) {
            StudioRow("Your rates — active", "Prices and transit times come from the zones above. Never guaranteed: shoppers always see estimates.", Icons.Outlined.Storefront, titleLines = 2, onClick = null)
            StudioRow("Courier pickup", "Where couriers collect, and your usual parcel", Icons.Outlined.LocalShipping, onClick = onCourier)
        }
    }
}
