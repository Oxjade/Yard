package space.yardstore.app.features.admin

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AddPhotoAlternate
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.IosShare
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.MailOutline
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import space.yardstore.app.core.Config
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.YardDate
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.BackAction
import space.yardstore.app.designsystem.components.Chip
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSwitch
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.LocalStudioStore
import space.yardstore.app.features.studio.StudioBrandMark
import space.yardstore.app.features.studio.StudioCategory
import space.yardstore.app.features.studio.StudioGroup
import space.yardstore.app.features.studio.StudioPill
import space.yardstore.app.features.studio.StudioPillStyle
import space.yardstore.app.features.studio.StudioRow
import space.yardstore.app.features.studio.StudioTextField
import space.yardstore.app.features.studio.categories
import space.yardstore.app.features.you.YouPhotoCropDialog
import space.yardstore.app.features.you.YouPhotoPick
import space.yardstore.app.features.you.YouPickedPhoto
import space.yardstore.app.features.you.youLoadPickedPhoto
import java.io.ByteArrayOutputStream
import kotlin.coroutines.cancellation.CancellationException
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.ui.unit.sp
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.features.studio.StudioPillClearance

// Onboard a brand: from their website or by hand, the founding brands list and the claim link.

/**
 * An Admin screen's frame. Pushed: Studio's top bar with back, then the content. A tab's root
 * ([root], set by the shell): the big title Studio Orders uses, no back, below the status bar.
 */
@Composable
internal fun AdminScreen(title: String, root: Boolean = LocalAdminTabRoot.current, content: @Composable ColumnScope.() -> Unit) {
    if (root) {
        Column(Modifier.fillMaxSize().background(Color.yard.bg).statusBarsPadding()) {
            YardDisplayText(title, size = 40.sp, modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.m))
            content()
        }
        return
    }
    val nav = LocalAdminNav.current
    val back = remember(nav) { BackAction(isClose = false) { nav.pop() } }
    Column(Modifier.fillMaxSize().background(Color.yard.bg)) {
        YardTopBar(title, back = back)
        content()
    }
}

/** A list's padding on an Admin screen: at a tab's root it ends above the floating bar. */
@Composable
internal fun adminListPadding(): PaddingValues =
    if (LocalAdminTabRoot.current) PaddingValues(start = Spacing.gutter, top = Spacing.gutter, end = Spacing.gutter, bottom = StudioPillClearance + Spacing.l)
    else PaddingValues(Spacing.gutter)

/** The navigation bar inset under a pushed screen's list (a tab root's padding already clears the bar). */
@Composable
internal fun Modifier.adminNavigationBarsPadding(): Modifier = if (LocalAdminTabRoot.current) this else navigationBarsPadding()

/** A scrolling form column on a pushed screen (Studio's order detail spacing). */
@Composable
internal fun AdminForm(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .imePadding()
            .navigationBarsPadding()
            .padding(horizontal = Spacing.gutter)
            .padding(top = Spacing.s, bottom = Spacing.xxxl),
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
        content = content,
    )
}

/** A titled surface card holding a composer (Studio's ComposerCard). */
@Composable
internal fun AdminCard(title: String?, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l).animateContentSize(Motion.spring()),
        verticalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        if (title != null) Text(title, style = YardFonts.headline, color = Color.yard.ink)
        content()
    }
}

/** A small label above a chip row. */
@Composable
private fun FieldLabel(text: String, error: String? = null) {
    Column {
        Text(text, style = YardFonts.captionEmphasis, color = Color.yard.ink2)
        if (error != null) Text(error, style = YardFonts.captionEmphasis, color = Color.yard.danger)
    }
}

@Composable
private fun <T> ChoiceChips(options: List<T>, selected: T?, title: (T) -> String, onPick: (T) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
        options.forEach { o -> Chip(title(o), isSelected = o == selected) { onPick(o) } }
    }
}

// region Onboard (choice)

@Composable
fun AdminOnboardView() {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    AdminScreen("Onboard a brand") {
        AdminForm {
            Text("Yard sets the store up, then the owner claims it with a single-use link.", style = YardFonts.callout, color = Color.yard.ink2)
            StudioGroup(null) {
                if (AdminRules.canScanWebsite(admin.profile)) {
                    StudioRow("From their website", "Paste a link. Yard finds the name, logo, photos and products.", Icons.Outlined.Language, titleLines = 2) { nav.push(AdminRoute.FromWebsite) }
                }
                StudioRow("By hand", "Name, handle, city, logo and banner", Icons.Outlined.EditNote) { nav.push(AdminRoute.ByHand) }
                StudioRow("Founding brands", "Send or resend claim links", Icons.Outlined.Storefront) { nav.push(AdminRoute.FoundingBrands) }
            }
        }
    }
}

// endregion

// region From website

enum class WebsiteStage { Paste, Scanning, Review, Failed }

/** Create brand from website: paste → scan (polled) → review and edit → Create store. */
class AdminFromWebsiteModel(private val store: AdminStore?, preview: WebsiteScan? = null) : ViewModel() {
    var url by mutableStateOf(preview?.import?.sourceUrl.orEmpty())
    var consent by mutableStateOf(preview != null)
    var scan by mutableStateOf(preview)
        private set
    var problem by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
        private set
    val stage: WebsiteStage
        get() = when (scan?.import?.status) {
            null -> WebsiteStage.Paste
            "scanning" -> WebsiteStage.Scanning
            "failed" -> WebsiteStage.Failed
            else -> WebsiteStage.Review
        }

    // The brand card as reviewed.
    var name by mutableStateOf("")
    var handle by mutableStateOf("")
    var category by mutableStateOf<String?>(null)
    var city by mutableStateOf("")
    var country by mutableStateOf<String?>(null)
    var currency by mutableStateOf<String?>(null)
    var logo by mutableStateOf<String?>(null)
    var banner by mutableStateOf<String?>(null)
    var goLiveOnClaim by mutableStateOf(true)
    var watch by mutableStateOf(true)
    var foundingBadge by mutableStateOf(true)
    val drafts = mutableStateMapOf<String, AdminOnboardRules.ProductDraft>()
    var fieldErrors by mutableStateOf<Map<String, String>>(emptyMap())
    var handleNote by mutableStateOf<String?>(null)
    private var filled = false
    /** One key per Create store, reused on retry (nothing is created twice). */
    private val key = AdminRules.idempotencyKey()

    init { preview?.let { fill(it) } }

    private fun fill(s: WebsiteScan) {
        if (filled || s.import.status == "scanning") return
        val g = s.suggestion ?: return
        filled = true
        name = g.name
        handle = g.handle
        category = g.category
        city = g.city
        country = g.country
        currency = g.currency ?: AdminOnboardRules.currencyFor(g.country)
        logo = g.logo
        banner = g.banner
        val cur = currency ?: "NGN"
        s.import.found.forEach { p -> drafts[p.key] = AdminOnboardRules.draft(p, cur, category, s.import.categories) }
    }

    suspend fun start(): Boolean {
        val store = store ?: return false
        if (url.trim().length < 4) { problem = "Paste the brand's website address."; return false }
        if (!consent) { problem = "Confirm the brand agreed before Yard builds their store from their website."; return false }
        busy = true
        return try {
            scan = store.startWebsiteScan(url).also { fill(it) }
            problem = null
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = adminMessage(e)
            false
        } finally {
            busy = false
        }
    }

    /** Polls while the scan runs (every 3 s; the website's page polls the same endpoint). */
    suspend fun poll() {
        val store = store ?: return
        while (scan?.import?.status == "scanning") {
            delay(3_000)
            val id = scan?.import?.id ?: return
            try {
                scan = store.websiteScan(id).also { fill(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
        }
    }

    fun reset() {
        scan = null
        filled = false
        drafts.clear()
        problem = null
    }

    suspend fun checkHandle() {
        val store = store ?: return
        val h = handle
        if (AdminOnboardRules.handleProblem(h) != null) { handleNote = null; return }
        handleNote = try {
            val r = store.handleStatus(h)
            if (r.available) "Available: /brands/${r.handle}" else (r.message ?: "That handle is taken.")
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    fun pickCountry(c: String) {
        country = c
        if (currency == null) currency = AdminOnboardRules.currencyFor(c)
    }

    /** Creates the store; returns the founding brand (then the claim link screen opens). */
    suspend fun create(): FoundingBrand? {
        val store = store ?: return null
        val s = scan ?: return null
        val errs = mutableMapOf<String, String>()
        if (name.trim().length < 2) errs["name"] = "Enter the brand name."
        AdminOnboardRules.handleProblem(handle)?.let { errs["handle"] = it }
        if (category.isNullOrBlank()) errs["category"] = "Choose one of Yard's categories."
        if (city.trim().length < 2) errs["city"] = "Enter the city."
        if (country == null) errs["country"] = "Choose one of Yard's markets."
        if (currency == null) errs["currency"] = "Choose one of Yard's currencies."
        val cur = currency ?: "NGN"
        val ticked = s.import.found.filter { drafts[it.key]?.on == true }
        val blocked = ticked.count { AdminOnboardRules.draftProblem(drafts.getValue(it.key), cur) != null }
        fieldErrors = errs
        if (errs.isNotEmpty()) { problem = "Check the brand's details first."; return null }
        if (blocked > 0) { problem = if (blocked == 1) "One ticked product needs a fix first." else "$blocked ticked products need a fix first."; return null }
        val g = s.suggestion
        val body = WebsiteCreateBody(
            brand = FoundingCreateBody(
                name = name.trim(), handle = handle, category = category!!, city = city.trim(), country = country!!, currency = cur,
                story = g?.story?.trim()?.take(2000)?.ifEmpty { null }, instagram = AdminOnboardRules.social(g?.instagram), tiktok = AdminOnboardRules.social(g?.tiktok),
                idempotencyKey = key,
            ),
            logoUrl = logo, bannerUrl = banner,
            products = ticked.map { AdminOnboardRules.choice(it, drafts.getValue(it.key), cur) },
            goLiveOnClaim = goLiveOnClaim, watch = watch, foundingBadge = foundingBadge,
        )
        busy = true
        return try {
            val r = store.createFromWebsite(s.import.id, body)
            scan = r
            problem = null
            r.created?.brand
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = adminMessage(e)
            null
        } finally {
            busy = false
        }
    }
}

@Composable
fun AdminFromWebsiteView() {
    val admin = LocalAdminStore.current
    val model: AdminFromWebsiteModel = viewModel(key = adminModelKey("admin-from-website", admin)) { AdminFromWebsiteModel(admin) }
    AdminFromWebsiteScreen(model)
}

@Composable
internal fun AdminFromWebsiteScreen(model: AdminFromWebsiteModel) {
    val nav = LocalAdminNav.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val stage = model.stage
    LaunchedEffect(stage) { if (stage == WebsiteStage.Scanning) model.poll() }
    LaunchedEffect(model.handle) { delay(400); model.checkHandle() }

    AdminScreen("From their website") {
        AnimatedContent(stage, transitionSpec = { fadeIn(Motion.crossfade()) togetherWith fadeOut(Motion.crossfade()) }, label = "from-website") { st ->
            AdminForm {
                when (st) {
                    WebsiteStage.Paste -> {
                        Text("Paste their site, check what Yard found, then send the claim link. Yard builds the store from their own shop: products, logo, banner and intro.", style = YardFonts.callout, color = Color.yard.ink2)
                        StudioTextField(model.url, { model.url = it.take(2000); model.problem = null }, "https://kachistudio.labeld.app", label = "Website address", keyboardType = KeyboardType.Uri, capitalization = KeyboardCapitalization.None)
                        Text("Their shop's home page. Shopify, WooCommerce, Labeld and Bumpa shops are read directly; other sites through their product pages.", style = YardFonts.caption, color = Color.yard.ink3)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("The brand agreed to Yard building their store from their website", style = YardFonts.body, color = Color.yard.ink, modifier = Modifier.weight(1f))
                            YardSwitch(model.consent, { haptics.tick(); model.consent = it; model.problem = null })
                        }
                        model.problem?.let { Text(it, style = YardFonts.callout, color = Color.yard.danger) }
                        YardButton("Scan their website", icon = Icons.Outlined.Language, isLoading = model.busy) {
                            haptics.click()
                            scope.launch { if (model.start()) haptics.confirm() else haptics.reject() }
                        }
                    }
                    WebsiteStage.Scanning -> {
                        val p = model.scan?.import?.progress
                        AdminCard("Scanning ${model.scan?.import?.sourceUrl.orEmpty()}") {
                            Text(
                                p?.note ?: "${p?.productsFound ?: 0} products found so far",
                                style = YardFonts.callout,
                                color = Color.yard.ink2,
                            )
                            Skeleton(Modifier.fillMaxWidth().height(12.dp))
                        }
                        repeat(3) { Skeleton(Modifier.fillMaxWidth().height(72.dp)) }
                    }
                    WebsiteStage.Failed -> {
                        EmptyState.Error(model.scan?.import?.error ?: "The scan couldn't read this site.", Modifier.fillMaxWidth()) { model.reset() }
                    }
                    WebsiteStage.Review -> WebsiteReview(model) {
                        haptics.click()
                        scope.launch {
                            val b = model.create()
                            if (b != null) {
                                haptics.success()
                                toast.show("${b.name} created", Toast.Style.Success)
                                nav.replace(AdminRoute.ClaimLink(b.id))
                            } else {
                                haptics.reject()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WebsiteReview(model: AdminFromWebsiteModel, onCreate: () -> Unit) {
    val s = model.scan ?: return
    val g = s.suggestion
    val haptics = rememberYardHaptics()
    val e = model.fieldErrors
    val cur = model.currency ?: "NGN"

    if (s.duplicates.isNotEmpty()) {
        Row(
            Modifier.fillMaxWidth().background(Color.yard.danger.copy(alpha = 0.10f), YardShapes.card).padding(Spacing.l),
            horizontalArrangement = Arrangement.spacedBy(Spacing.m),
        ) {
            Icon(Icons.Outlined.WarningAmber, contentDescription = null, tint = Color.yard.danger)
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                Text(if (s.duplicates.size == 1) "Yard may already have this brand" else "Yard may already have this brand: check these first", style = YardFonts.headline, color = Color.yard.ink)
                s.duplicates.forEach { d ->
                    Text("${d.name} · @${d.handle}${if (d.founding) " · founding" else ""}${if (d.claimed) " · claimed" else ""}", style = YardFonts.callout, color = Color.yard.ink2)
                }
            }
        }
    }

    AdminCard("The brand") {
        StudioTextField(model.name, { model.name = it.take(40) }, "Brand name", error = e["name"], capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next)
        StudioTextField(model.handle, { model.handle = AdminOnboardRules.handle(it) }, "Handle", prefix = "@", error = e["handle"], capitalization = KeyboardCapitalization.None)
        model.handleNote?.let { Text(it, style = YardFonts.caption, color = Color.yard.ink3) }
        FieldLabel("Category", e["category"])
        ChoiceChips(s.import.categories.map { it.slug }, model.category, { slug -> s.import.categories.firstOrNull { it.slug == slug }?.name ?: slug }) { haptics.tick(); model.category = it }
        StudioTextField(model.city, { model.city = it.take(80) }, "City", error = e["city"], capitalization = KeyboardCapitalization.Words)
        if (g?.location != null) Text("The site says: ${g.location}", style = YardFonts.caption, color = Color.yard.ink3)
        FieldLabel("Country", e["country"])
        ChoiceChips(AdminOnboardRules.markets.map { it.code }, model.country, { c -> AdminOnboardRules.markets.first { it.code == c }.name }) { haptics.tick(); model.pickCountry(it) }
        if (g?.why?.isNotEmpty() == true) Text(g.why.joinToString(". "), style = YardFonts.caption, color = Color.yard.ink3)
        FieldLabel("Currency", e["currency"])
        ChoiceChips(AdminOnboardRules.currencies, model.currency, { it }) { haptics.tick(); model.currency = it }
    }

    if (g != null && g.images.isNotEmpty()) {
        AdminCard("Logo and banner") {
            ImagePicker("Logo", g.images, model.logo) { haptics.tick(); model.logo = it }
            ImagePicker("Banner", g.images, model.banner) { haptics.tick(); model.banner = it }
        }
    }

    val found = s.import.found
    AdminCard("Products (${found.count { model.drafts[it.key]?.on == true }} of ${found.size})") {
        if (found.isEmpty()) Text("The scan found no products. The store can still be created.", style = YardFonts.callout, color = Color.yard.ink3)
        found.forEach { p ->
            val d = model.drafts[p.key] ?: return@forEach
            val issue = if (d.on) AdminOnboardRules.draftProblem(d, cur) else null
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    RemoteImage(p.images.firstOrNull(), Modifier.size(56.dp).clip(YardShapes.small), maxPixelSize = 240)
                    Column(Modifier.weight(1f)) {
                        Text(d.title, style = YardFonts.bodyEmphasis, color = Color.yard.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        p.duplicate?.let { Text("Looks like a duplicate: ${it.reason}", style = YardFonts.caption, color = Color.yard.danger) }
                        if (p.currency != null && !p.currency.equals(cur, true)) Text("Priced in ${p.currency} on the site", style = YardFonts.caption, color = Color.yard.ink3)
                    }
                    YardSwitch(d.on, { haptics.tick(); model.drafts[p.key] = d.copy(on = it) })
                }
                if (d.on) {
                    StudioTextField(d.price, { model.drafts[p.key] = d.copy(price = it.take(14)) }, "Price in $cur", prefix = space.yardstore.app.core.models.MoneyFormatter.info(cur).symbol, keyboardType = KeyboardType.Decimal, error = issue)
                }
            }
        }
    }

    AdminCard(null) {
        ToggleRow("Go live when they claim", "Publishes the storefront and accepts these products the moment the owner claims.", model.goLiveOnClaim) { haptics.tick(); model.goLiveOnClaim = it }
        ToggleRow("Keep watching their website for new pieces", "New pieces wait for approval.", model.watch) { haptics.tick(); model.watch = it }
        ToggleRow("Show Founding brand badge", "On its storefront, product pages and brand cards.", model.foundingBadge) { haptics.tick(); model.foundingBadge = it }
    }
    model.problem?.let { Text(it, style = YardFonts.callout, color = Color.yard.danger) }
    YardButton("Create store", icon = Icons.Outlined.Storefront, isLoading = model.busy, onClick = onCreate)
}

@Composable
private fun ToggleRow(title: String, hint: String, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = Spacing.m)) {
            Text(title, style = YardFonts.body, color = Color.yard.ink)
            Text(hint, style = YardFonts.caption, color = Color.yard.ink3)
        }
        YardSwitch(on, onChange)
    }
}

/** One of the site's images, or none: a row of thumbnails. */
@Composable
private fun ImagePicker(label: String, images: List<String>, value: String?, onPick: (String?) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        Text(if (value == null) "$label: none" else label, style = YardFonts.captionEmphasis, color = Color.yard.ink2)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            images.take(16).forEachIndexed { i, src ->
                val on = src == value
                Box(
                    Modifier
                        .size(56.dp)
                        .clip(YardShapes.small)
                        .border(if (on) 3.dp else 1.dp, if (on) Color.yard.studioAccent else Color.yard.line, YardShapes.small)
                        .pressableClick(onClickLabel = "$label: image ${i + 1}") { onPick(if (on) null else src) }
                        .semantics { selected = on },
                ) { RemoteImage(src, Modifier.fillMaxSize(), maxPixelSize = 240) }
            }
        }
    }
}

// endregion

// region By hand

/** A picked logo or banner, ready to upload once the brand exists. */
class AdminPickedImage(val jpeg: ByteArray, val preview: ImageBitmap)

class AdminByHandModel(private val store: AdminStore?, previewCategories: List<StudioCategory> = emptyList()) : ViewModel() {
    var name by mutableStateOf("")
    var handle by mutableStateOf("")
    var category by mutableStateOf<String?>(null)
    var city by mutableStateOf("")
    var country by mutableStateOf<String?>("NG")
    var currency by mutableStateOf<String?>("NGN")
    var logo by mutableStateOf<AdminPickedImage?>(null)
    var banner by mutableStateOf<AdminPickedImage?>(null)
    var categories by mutableStateOf(previewCategories)
    var errors by mutableStateOf<Map<String, String>>(emptyMap())
    var handleNote by mutableStateOf<String?>(null)
    var problem by mutableStateOf<String?>(null)
    var working by mutableStateOf<String?>(null)
        private set
    private val key = AdminRules.idempotencyKey()

    suspend fun checkHandle() {
        val store = store ?: return
        if (AdminOnboardRules.handleProblem(handle) != null) { handleNote = null; return }
        handleNote = runCatching { store.handleStatus(handle) }.getOrNull()?.let { if (it.available) "Available: /brands/${it.handle}" else (it.message ?: "That handle is taken.") }
    }

    /** Creates the founding brand, then uploads the logo and banner onto it. */
    suspend fun create(): FoundingBrand? {
        val store = store ?: return null
        val errs = mutableMapOf<String, String>()
        if (name.trim().length < 2) errs["name"] = "Enter the brand name."
        AdminOnboardRules.handleProblem(handle)?.let { errs["handle"] = it }
        if (category == null) errs["category"] = "Choose one of Yard's categories."
        if (city.trim().length < 2) errs["city"] = "Enter the city."
        if (country == null) errs["country"] = "Choose one of Yard's markets."
        if (currency == null) errs["currency"] = "Choose one of Yard's currencies."
        errors = errs
        if (errs.isNotEmpty()) { problem = "Check the brand's details first."; return null }
        try {
            working = "Creating the brand…"
            var brand = store.createFoundingBrand(FoundingCreateBody(name.trim(), handle, category!!, city.trim(), country!!, currency!!, idempotencyKey = key))
            if (logo != null || banner != null) {
                working = "Uploading photos…"
                val logoId = logo?.let { store.uploadBrandImage(brand.id, it.jpeg).id }
                val bannerId = banner?.let { store.uploadBrandImage(brand.id, it.jpeg).id }
                brand = store.patchFoundingMedia(brand.id, FoundingMediaPatch(logoId, bannerId))
            }
            problem = null
            return brand
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = adminMessage(e)
            return null
        } finally {
            working = null
        }
    }
}

@Composable
fun AdminByHandView() {
    val admin = LocalAdminStore.current
    val studio = LocalStudioStore.current
    val model: AdminByHandModel = viewModel(key = adminModelKey("admin-by-hand", admin)) { AdminByHandModel(admin) }
    LaunchedEffect(model) { if (model.categories.isEmpty()) runCatching { model.categories = studio.categories() } }
    AdminByHandScreen(model)
}

/** A banner as picked (no square crop): the long edge kept to 2000 px, JPEG. */
private suspend fun bannerJpeg(photo: YouPickedPhoto): AdminPickedImage = withContext(Dispatchers.Default) {
    val b = photo.bitmap
    val scale = minOf(1f, 2000f / maxOf(b.width, b.height))
    val scaled = if (scale < 1f) Bitmap.createScaledBitmap(b, (b.width * scale).toInt(), (b.height * scale).toInt(), true) else b
    val out = ByteArrayOutputStream()
    scaled.compress(Bitmap.CompressFormat.JPEG, 86, out)
    AdminPickedImage(out.toByteArray(), photo.image)
}

@Composable
internal fun AdminByHandScreen(model: AdminByHandModel) {
    val nav = LocalAdminNav.current
    val toast = LocalToastCenter.current
    val context = LocalContext.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    var picking by remember { mutableStateOf("logo") }
    var cropping by remember { mutableStateOf<YouPickedPhoto?>(null) }
    LaunchedEffect(model.handle) { delay(400); model.checkHandle() }

    fun open(uri: Uri) {
        scope.launch {
            when (val pick = youLoadPickedPhoto(context, uri)) {
                is YouPhotoPick.Ready -> if (picking == "logo") cropping = pick.photo else { model.banner = bannerJpeg(pick.photo); haptics.confirm() }
                is YouPhotoPick.Problem -> { haptics.reject(); model.problem = pick.message }
            }
        }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) open(uri) }
    fun pick(which: String) {
        haptics.click()
        picking = which
        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }
    val e = model.errors

    AdminScreen("Onboard by hand") {
        AdminForm {
            AdminCard("The brand") {
                StudioTextField(model.name, { model.name = it.take(40); if (model.handle.isEmpty() || model.handle == AdminOnboardRules.handle(model.name.dropLast(1))) model.handle = AdminOnboardRules.handle(it) }, "Brand name", error = e["name"], capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next)
                StudioTextField(model.handle, { model.handle = AdminOnboardRules.handle(it) }, "Handle", prefix = "@", error = e["handle"], capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Next)
                Text(model.handleNote ?: "Lowercase letters, numbers and hyphens.", style = YardFonts.caption, color = Color.yard.ink3)
                StudioTextField(model.city, { model.city = it.take(80) }, "City", error = e["city"], capitalization = KeyboardCapitalization.Words)
                FieldLabel("Country", e["country"])
                ChoiceChips(AdminOnboardRules.markets.map { it.code }, model.country, { c -> AdminOnboardRules.markets.first { it.code == c }.name }) {
                    haptics.tick(); model.country = it; model.currency = AdminOnboardRules.currencyFor(it)
                }
                FieldLabel("Currency", e["currency"])
                ChoiceChips(AdminOnboardRules.currencies, model.currency, { it }) { haptics.tick(); model.currency = it }
                FieldLabel("Category", e["category"])
                if (model.categories.isEmpty()) Skeleton(Modifier.fillMaxWidth().height(40.dp))
                else ChoiceChips(model.categories.map { it.slug }, model.category, { s -> model.categories.firstOrNull { it.slug == s }?.name ?: s }) { haptics.tick(); model.category = it }
            }
            AdminCard("Logo and banner") {
                Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    PhotoSlot("Logo", model.logo?.preview, Modifier.size(96.dp)) { pick("logo") }
                    PhotoSlot("Banner", model.banner?.preview, Modifier.weight(1f).height(96.dp)) { pick("banner") }
                }
                Text("From your photos. You can change them later on the website.", style = YardFonts.caption, color = Color.yard.ink3)
            }
            model.working?.let { Text(it, style = YardFonts.caption, color = Color.yard.ink2) }
            model.problem?.let { Text(it, style = YardFonts.callout, color = Color.yard.danger) }
            YardButton("Create brand", icon = Icons.Outlined.Storefront, isLoading = model.working != null) {
                haptics.click()
                scope.launch {
                    val b = model.create()
                    if (b != null) {
                        haptics.success()
                        toast.show("${b.name} created", Toast.Style.Success)
                        nav.replace(AdminRoute.ClaimLink(b.id))
                    } else {
                        haptics.reject()
                    }
                }
            }
        }
    }
    cropping?.let { photo ->
        YouPhotoCropDialog(photo, onCancel = { cropping = null }) { jpeg, preview ->
            haptics.confirm()
            model.logo = AdminPickedImage(jpeg, preview)
            cropping = null
        }
    }
}

@Composable
private fun PhotoSlot(label: String, image: ImageBitmap?, modifier: Modifier, onClick: () -> Unit) {
    Box(
        modifier
            .clip(YardShapes.small)
            .background(Color.yard.surface2, YardShapes.small)
            .pressableClick(onClickLabel = "Choose $label") { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        if (image != null) {
            Image(image, contentDescription = label, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Outlined.AddPhotoAlternate, contentDescription = null, tint = Color.yard.ink2)
                Text(label, style = YardFonts.captionEmphasis, color = Color.yard.ink2)
            }
        }
    }
}

// endregion

// region Founding brands

class AdminFoundingModel(private val store: AdminStore?, preview: List<FoundingBrand>? = null) : ViewModel() {
    var items by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        val store = store ?: return
        try {
            items = store.foundingBrands().items
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }
}

@Composable
fun AdminFoundingBrandsView() {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val model: AdminFoundingModel = viewModel(key = adminModelKey("admin-founding", admin)) { AdminFoundingModel(admin) }
    val depth = nav.depthHere()
    LaunchedEffect(model, depth) { model.load() }
    AdminFoundingBrandsScreen(model)
}

@Composable
internal fun AdminFoundingBrandsScreen(model: AdminFoundingModel) {
    val nav = LocalAdminNav.current
    val haptics = rememberYardHaptics()
    AdminScreen("Founding brands") {
        val list = model.items
        when {
            list == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            list == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) { repeat(4) { Skeleton(Modifier.fillMaxWidth().height(80.dp)) } }
            list.isEmpty() -> EmptyState("No founding brands yet", Modifier.weight(1f), message = "Brands Yard sets up for their owners show here with their claim link.", icon = Icons.Outlined.Storefront)
            else -> LazyColumn(Modifier.weight(1f).navigationBarsPadding(), contentPadding = PaddingValues(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                items(list, key = { it.id }) { b ->
                    val st = AdminOnboardRules.claimState(b)
                    Row(
                        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card)
                            .pressableClick(onClickLabel = b.name) { haptics.click(); nav.push(AdminRoute.ClaimLink(b.id)) }
                            .padding(Spacing.l),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                    ) {
                        StudioBrandMark(b.name, b.name.take(2).uppercase(), b.logo?.src, size = 44.dp)
                        Column(Modifier.weight(1f)) {
                            Text(b.name, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(listOfNotNull("@${b.handle}", st.detail).joinToString(" · "), style = YardFonts.caption, color = Color.yard.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        StudioPill(st.label, st.style)
                    }
                }
            }
        }
    }
}

// endregion

// region Claim link

class AdminClaimLinkModel(private val store: AdminStore?, val brandId: String, url: String? = null, preview: FoundingBrand? = null) : ViewModel() {
    var brand by mutableStateOf(preview)
        private set
    /** The link's URL: only known right after it was issued (Yard stores only its hash). */
    var url by mutableStateOf(url)
        private set
    var email by mutableStateOf(preview?.claimLink?.email.orEmpty())
    var error by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
        private set
    var code by mutableStateOf<AdminCodeRequest?>(null)
    private var key: String? = null

    suspend fun load() {
        val store = store ?: return
        try {
            val b = store.foundingBrand(brandId)
            brand = b
            if (email.isBlank()) email = b.claimLink?.email.orEmpty()
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }

    /** Sends (emails) a new claim link; the server answers 403 reauth → the code sheet, then again. Returns the address on success. */
    suspend fun send(): String? {
        val store = store ?: return null
        val to = email.trim()
        if (to.length < 3 || "@" !in to) { problem = "Enter the owner's email address."; return null }
        val k = key ?: AdminRules.idempotencyKey().also { key = it }
        val work: suspend () -> Unit = {
            val r = store.issueClaimLink(brandId, to, k)
            url = r.url.ifBlank { null }
            key = null
            load()
        }
        busy = true
        return try {
            work()
            problem = null
            to
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (adminNeedsCode(e)) {
                code = AdminCodeRequest("Sending a claim link needs your authenticator code.", work)
            } else {
                problem = adminMessage(e)
            }
            null
        } finally {
            busy = false
        }
    }
}

@Composable
fun AdminClaimLinkView(brandId: String, url: String?, sentTo: String?) {
    val admin = LocalAdminStore.current
    val model: AdminClaimLinkModel = viewModel(key = adminModelKey("admin-claim-$brandId", admin)) { AdminClaimLinkModel(admin, brandId, url).also { m -> sentTo?.let { m.email = it } } }
    LaunchedEffect(model) { model.load() }
    AdminClaimLinkScreen(model)
}

/**
 * Copies [text]. A [sensitive] clip (a claim link) is marked so Android 13+ hides it from the
 * clipboard preview and keyboards' suggestions (ClipDescription.EXTRA_IS_SENSITIVE; the same key
 * by name before API 33, which some keyboards honour).
 */
internal fun copyText(context: Context, label: String, text: String, sensitive: Boolean = false) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    val clip = ClipData.newPlainText(label, text)
    if (sensitive) {
        clip.description.extras = PersistableBundle().apply { putBoolean(sensitiveClipKey(), true) }
    }
    cm.setPrimaryClip(clip)
}

/** The extra that marks a clip sensitive. */
internal fun sensitiveClipKey(sdk: Int = Build.VERSION.SDK_INT): String =
    if (sdk >= Build.VERSION_CODES.TIRAMISU) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE"

internal fun shareText(context: Context, subject: String, text: String) {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, subject)
        putExtra(Intent.EXTRA_TEXT, text)
    }
    runCatching { context.startActivity(Intent.createChooser(send, subject).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

@Composable
internal fun AdminClaimLinkScreen(model: AdminClaimLinkModel) {
    val context = LocalContext.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    AdminScreen("Claim link") {
        val b = model.brand
        when {
            b == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            b == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Skeleton(Modifier.fillMaxWidth().height(88.dp))
                Skeleton(Modifier.fillMaxWidth().height(260.dp))
            }
            else -> AdminForm(Modifier.weight(1f)) {
                val st = AdminOnboardRules.claimState(b)
                Row(
                    Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card).padding(Spacing.l),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                ) {
                    StudioBrandMark(b.name, b.name.take(2).uppercase(), b.logo?.src, size = 52.dp)
                    Column(Modifier.weight(1f)) {
                        Text(b.name, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("@${b.handle} · ${b.products.total} products", style = YardFonts.caption, color = Color.yard.ink3)
                    }
                    StudioPill(st.label, st.style)
                }
                b.claimLink?.takeIf { st.action != AdminOnboardRules.ClaimAction.None }?.let { link ->
                    val expires = YardDate.parse(link.expiresAt)?.let { Formatters.shortDate(it) }
                    Text(
                        listOfNotNull("Sent to ${link.email}", expires?.let { if (link.status == "expired") "expired $it" else "works until $it" }).joinToString(", ") + ".",
                        style = YardFonts.callout,
                        color = Color.yard.ink2,
                    )
                }
                if (st.action == AdminOnboardRules.ClaimAction.None) {
                    Text(st.detail ?: "The owner has claimed this brand.", style = YardFonts.callout, color = Color.yard.ink2)
                    return@AdminForm
                }

                val url = model.url
                if (url != null) {
                    AdminCard("Send it to the owner") {
                        Text(url, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                            YardButton("Copy link", icon = Icons.Outlined.ContentCopy, style = YardButtonStyle.Secondary, modifier = Modifier.weight(1f)) {
                                copyText(context, "Claim link", url, sensitive = true)
                                haptics.success()
                                toast.show("Link copied", Toast.Style.Success)
                            }
                            YardButton("Share", icon = Icons.Outlined.IosShare, modifier = Modifier.weight(1f)) {
                                haptics.click()
                                shareText(context, "Claim ${b.name} on Yard", AdminOnboardRules.shareText(b.name, url))
                            }
                        }
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            AdminQrCode(url, Modifier.widthIn(max = 260.dp).fillMaxWidth())
                        }
                        Text("Single use. Works for 7 days. A new link replaces this one.", style = YardFonts.caption, color = Color.yard.ink3)
                    }
                } else if (st.action == AdminOnboardRules.ClaimAction.Resend) {
                    Text("Yard keeps only a fingerprint of the link, so it can't show it again. Resend to get a new one to copy, share or show as a QR code.", style = YardFonts.caption, color = Color.yard.ink3)
                }

                AdminCard("Email it") {
                    Text("Yard emails the owner the link from Yard. Each send replaces the earlier link.", style = YardFonts.callout, color = Color.yard.ink2)
                    StudioTextField(model.email, { model.email = it.take(254); model.problem = null }, "Owner's email", keyboardType = KeyboardType.Email, capitalization = KeyboardCapitalization.None, error = model.problem)
                    YardButton(if (url != null) "Resend link" else AdminOnboardRules.actionTitle(st.action), icon = Icons.Outlined.MailOutline, isLoading = model.busy) {
                        haptics.click()
                        scope.launch {
                            val to = model.send()
                            if (to != null) { haptics.success(); toast.show("Claim link sent to $to", Toast.Style.Success) } else if (model.code == null) haptics.reject()
                        }
                    }
                }
            }
        }
    }
    model.code?.let { request ->
        AdminCodeSheet(request) { ok ->
            model.code = null
            if (ok) toast.show("Claim link sent to ${model.email.trim()}", Toast.Style.Success)
        }
    }
}

// endregion
