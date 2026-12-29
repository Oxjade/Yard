package space.yardstore.app.features.bag

import space.yardstore.app.core.activity.FunnelStep
import space.yardstore.app.core.activity.LocalActivityCenter
import space.yardstore.app.designsystem.components.YardCrossfade
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.or
import space.yardstore.app.designsystem.Motion
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.outlined.AttachMoney
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.LocalShipping
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.ShoppingBag
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import space.yardstore.app.app.LocalRouter
import space.yardstore.app.app.Route
import space.yardstore.app.core.models.Charges
import space.yardstore.app.core.models.Cart
import space.yardstore.app.core.models.CartGroup
import space.yardstore.app.core.models.CartLine
import space.yardstore.app.core.models.PromoCodes
import space.yardstore.app.core.stores.LocalCartStore
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.LocalYardWindow
import space.yardstore.app.designsystem.Radius
import space.yardstore.app.designsystem.YardTabletPreviews
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.adaptiveContentWidth
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.BankLogoStack
import space.yardstore.app.designsystem.components.BrandAvatar
import space.yardstore.app.designsystem.components.NigeriaEverydayBankCodes
import space.yardstore.app.designsystem.components.Card
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.PriceText
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.SkeletonShape
import space.yardstore.app.designsystem.components.SlideToComplete
import space.yardstore.app.designsystem.components.SlideToCompleteStyle
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardDivider
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.yardCard
import space.yardstore.app.designsystem.components.yardScreenBackground
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import kotlin.coroutines.cancellation.CancellationException

/** Work that must outlive the checkout screen (reloading the cart after it pops). */
private val bagAppScope = MainScope()

/**
 * Checkout (website: /checkout, src/components/market/checkout/checkout-flow.tsx + steps.tsx +
 * order-summary.tsx). Mirrors `CheckoutView.swift`. One scrolling page: contact, delivery address,
 * shipping per brand (from the server's quote), payment method, order summary, and a bottom
 * "Slide to pay · total" slider ([PayBarState]). Payment happens on the provider's hosted page
 * (Paystack / Bachs) opened in a Custom Tab; see [CheckoutModel].
 */
@Composable
fun CheckoutView() {
    val funnel = LocalActivityCenter.current?.funnel
    val model: CheckoutModel = viewModel { CheckoutModel(funnel = funnel) }
    CheckoutView(model)
}

/** The checkout for a given model (previews inject one, iOS `init(previewModel:)`). */
@Composable
fun CheckoutView(model: CheckoutModel) {
    val cartStore = LocalCartStore.current
    val session = LocalSessionStore.current
    val router = LocalRouter.current
    val toast = LocalToastCenter.current
    val haptics = LocalHapticFeedback.current
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        model.displayCurrency = cartStore.currency
        if (model.name.isEmpty()) session.shopper?.let { model.name = it.name }
        // Only when the server said nobody is signed in, never after a failed read.
        if (session.isConfirmedSignedOut) router.present(Route.SignIn)
        model.loadOptions()
    }

    // Re-quotes when the destination, charge currency or the bag's lines change. The delay debounces
    // typing in the city field; a new key cancels the previous run (iOS `.task(id:)`).
    val quoteKey = run {
        val lines = (cartStore.cart?.lines ?: emptyList()).joinToString(",") { "${it.variantId}:${it.qty}" }
        "${model.chargeCurrency}|${model.country}|${model.quoteCity.orEmpty()}|$lines"
    }
    LaunchedEffect(quoteKey) {
        delay(400)
        model.loadQuotes()
    }

    // The promo codes in use are priced for this bag: asked again whenever it changes.
    LaunchedEffect(model.promoKey, session.isSignedIn) {
        if (session.isSignedIn) model.refreshPromos()
    }

    // Live courier prices once the address is complete (debounced like the city), and again every
    // 20 minutes: the server holds a quote for 30.
    val courierKey = model.courierKey.orEmpty()
    LaunchedEffect(courierKey) {
        delay(600)
        while (true) {
            model.loadCourierQuotes()
            delay(20 * 60 * 1000L)
        }
    }

    DisposableEffect(Unit) { onDispose { model.cancelPolling() } }

    LaunchedEffect(model.completedCheckoutId) {
        val id = model.completedCheckoutId ?: return@LaunchedEffect
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        model.notice?.let { toast.show(it, Toast.Style.Info) }
        CheckoutDraft(model.name, model.phone, model.line1, model.line2, model.city, model.region, model.postcode, model.country).save()
        cartStore.reset()
        bagAppScope.launch { cartStore.load() }
        if (model.launchedPageId != null) BagPaymentTab.closeIfCovered(context)
        router.pop()
        router.push(Route.OrderConfirmation(checkoutId = id))
    }

    LaunchedEffect(model.needsSignIn) {
        if (model.needsSignIn) {
            model.needsSignIn = false
            router.present(Route.SignIn)
        }
    }

    LaunchedEffect(cartStore.currency) { model.displayCurrency = cartStore.currency }

    // Which step this is, once each in a run: signing in, then as far down the form as it is filled in.
    val funnel = LocalActivityCenter.current?.funnel
    LaunchedEffect(funnel, session.isConfirmedSignedOut) {
        if (session.isConfirmedSignedOut) funnel?.step(FunnelStep.SignIn)
    }
    LaunchedEffect(funnel, session.isSignedIn) {
        if (funnel == null || !session.isSignedIn) return@LaunchedEffect
        snapshotFlow {
            if (model.cart?.lines.isNullOrEmpty() || model.phase != CheckoutModel.Phase.Idle) emptyList() else model.stepsReached
        }.collect { steps -> steps.forEach(funnel::step) }
    }

    BagPaymentTabEffect(
        page = model.paymentPage,
        launchedPageId = model.launchedPageId,
        onLaunched = model::paymentPageLaunched,
        onFinish = model::paymentPageClosed,
    )

    Column(Modifier.fillMaxSize().yardScreenBackground().imePadding()) {
        YardTopBar(title = null)
        val cart = model.cart
        val quoteError = model.quotes.error
        when {
            !session.isSignedIn -> if (!session.hasLoaded) {
                CheckoutSkeleton()
            } else {
                EmptyState.SignedOut(
                    title = "Sign in to check out",
                    message = "One account keeps the orders from every brand in this bag, and their tracking, in one place. Your bag stays as it is.",
                    modifier = Modifier.fillMaxSize(),
                ) { router.present(Route.SignIn) }
            }
            cart != null -> if (cart.lines.isEmpty() && model.phase != CheckoutModel.Phase.Done) {
                EmptyState(
                    title = "Your bag is empty",
                    message = "Add pieces from any brand and they check out together, one order per brand.",
                    icon = Icons.Outlined.ShoppingBag,
                    actionTitle = "Back to bag",
                    modifier = Modifier.fillMaxSize(),
                ) { router.pop() }
            } else {
                // The slider gives the haptics (one tap at the end, a warning if Pay refuses); the
                // success haptic stays on completedCheckoutId above.
                CheckoutForm(model, cart, onPay = { model.pay() }, onViewStatus = { pending ->
                    cartStore.reset()
                    bagAppScope.launch { cartStore.load() }
                    router.pop()
                    router.push(Route.OrderConfirmation(checkoutId = pending))
                }, onRemoveBrand = { group ->
                    val ids = cart.lines(group).map { it.variantId }
                    val brand = model.brandName(group)
                    bagAppScope.launch {
                        try {
                            for (id in ids) cartStore.remove(id)
                            toast.show("Removed $brand's pieces", Toast.Style.Info, Icons.Outlined.Delete)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            toast.show(e)
                        }
                    }
                })
            }
            quoteError != null -> EmptyState.Error(quoteError, Modifier.fillMaxSize()) { model.loadQuotes() }
            else -> CheckoutSkeleton()
        }
    }
    // A poll that settles (or fails) while the Custom Tab is still in front closes it, like iOS
    // dismissing the Safari sheet.
    LaunchedEffect(model.paymentPage == null, model.phase) {
        if (model.paymentPage == null && model.launchedPageId != null && model.phase != CheckoutModel.Phase.Paying) {
            BagPaymentTab.closeIfCovered(context)
        }
    }
}

@Composable
private fun CheckoutForm(
    model: CheckoutModel,
    cart: Cart,
    onPay: () -> Unit,
    onViewStatus: (String) -> Unit,
    onRemoveBrand: (CartGroup) -> Unit,
) {
    val focus = LocalFocusManager.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    // The pay bar scrolls the page: to the first problem (locked slider) or to Payment ("Change").
    val anchors = remember { CheckoutPart.entries.associateWith { BringIntoViewRequester() } }
    val pay = {
        focus.clearFocus()
        onPay()
    }
    // The locked slider was tapped: Pay's checks without paying (field errors and the message
    // show), a warning, and the first problem scrolled into view.
    val reveal = {
        focus.clearFocus()
        model.revealPayProblems()
        haptics.reject()
        model.firstPayProblemPart?.let { part -> scope.launch { anchors.getValue(part).bringTopIntoView() } }
        Unit
    }
    val changeMethod = {
        focus.clearFocus()
        scope.launch { anchors.getValue(CheckoutPart.Payment).bringTopIntoView() }
        Unit
    }
    val window = LocalYardWindow.current
    if (window.isExpanded) {
        // Tablet: the form at reading width, the order summary and Pay in a side column.
        AdaptiveContent(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxSize()) {
                Column(
                    Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .verticalScroll(rememberScrollState())
                        .navigationBarsPadding()
                        .padding(horizontal = Spacing.gutter)
                        .padding(bottom = Spacing.xl),
                    verticalArrangement = Arrangement.spacedBy(Spacing.xl),
                ) {
                    CheckoutFormSections(model, cart, onRemoveBrand, includeSummary = false, anchors = anchors)
                }
                Column(
                    Modifier
                        .width(checkoutSideWidth(window.width))
                        .fillMaxHeight()
                        .verticalScroll(rememberScrollState())
                        .navigationBarsPadding()
                        .padding(top = Spacing.s, end = Spacing.gutter, bottom = Spacing.xl)
                        .animateContentSize(),
                    verticalArrangement = Arrangement.spacedBy(Spacing.m),
                ) {
                    CheckoutSummarySection(model, cart)
                    CheckoutPayStatus(model, onViewStatus)
                    CheckoutPaySlider(model, onPay = pay, onReveal = reveal, onChangeMethod = changeMethod)
                }
            }
        }
    } else {
        Column(Modifier.fillMaxSize()) {
            // Medium: one column capped at the reading width.
            AdaptiveContent(Modifier.weight(1f)) {
                Column(
                    Modifier
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = Spacing.gutter)
                        .padding(bottom = Spacing.xl),
                    verticalArrangement = Arrangement.spacedBy(Spacing.xl),
                ) {
                    CheckoutFormSections(model, cart, onRemoveBrand, includeSummary = true, anchors = anchors)
                }
            }
            CheckoutPayBar(model, onPay = pay, onReveal = reveal, onChangeMethod = changeMethod, onViewStatus = onViewStatus)
        }
    }
}

/** The side column's width on Expanded windows. */
internal fun checkoutSideWidth(width: Dp): Dp = if (width >= 1100.dp) 400.dp else 360.dp

/**
 * Scrolls a section into view with its top edge showing. A plain bringIntoView() lines up the
 * nearer edge, so a section taller than the screen and above it (Delivery address) would show only
 * its bottom; the second, 1 px request at its top then brings the start (its first fields) in.
 */
private suspend fun BringIntoViewRequester.bringTopIntoView() {
    bringIntoView()
    bringIntoView(Rect(Offset.Zero, Size(1f, 1f)))
}

@Composable
private fun ColumnScope.CheckoutFormSections(
    model: CheckoutModel,
    cart: Cart,
    onRemoveBrand: (CartGroup) -> Unit,
    includeSummary: Boolean,
    anchors: Map<CheckoutPart, BringIntoViewRequester>,
) {
    YardDisplayText("Checkout", size = 44.sp, color = Color.yard.ink, modifier = Modifier.padding(top = Spacing.s))

    if (model.paymentsClosed) {
        BagNotice(icon = Icons.Outlined.Schedule, text = BagCheckoutOptions.OFF_MESSAGE, tint = Color.yard.violet)
    } else if (model.isStub) {
        BagNotice(icon = Icons.Outlined.Info, text = "Payments aren't connected in this environment. Nothing will be charged.", tint = Color.yard.violet)
    }
    model.currencyNotice?.let { BagNotice(icon = Icons.Outlined.AttachMoney, text = it) }

    Box(Modifier.bringIntoViewRequester(anchors.getValue(CheckoutPart.Contact))) { CheckoutContactSection(model) }
    Box(Modifier.bringIntoViewRequester(anchors.getValue(CheckoutPart.Address))) { CheckoutAddressSection(model) }
    Box(Modifier.bringIntoViewRequester(anchors.getValue(CheckoutPart.Shipping))) { CheckoutShippingSection(model, cart, onRemoveBrand) }
    Box(Modifier.bringIntoViewRequester(anchors.getValue(CheckoutPart.Payment))) { CheckoutPaymentSection(model) }
    if (includeSummary) CheckoutSummarySection(model, cart)

    Text(
        "Delivery dates are estimates, not guarantees. They skip weekends and public holidays. Import duties, if any, are collected by the courier on delivery.",
        style = YardFonts.caption,
        color = Color.yard.ink3,
    )
}

@Composable
private fun CheckoutContactSection(model: CheckoutModel) {
    val session = LocalSessionStore.current
    val focus = LocalFocusManager.current
    val info = model.countryInfo
    val errors = model.localErrors
    CheckoutSection(
        title = "Contact",
        subtitle = session.shopper?.let { "Order updates go to ${it.email}." },
        step = 1,
        done = "name" !in errors && "phone" !in errors,
    ) {
        CheckoutTextField(
            label = "Full name",
            value = model.name,
            onValueChange = { model.name = it },
            error = model.error("name"),
            capitalization = KeyboardCapitalization.Words,
            onNext = { focus.moveFocus(FocusDirection.Down) },
        )
        CheckoutTextField(
            label = "Phone",
            value = model.phone,
            onValueChange = { model.phone = it },
            error = model.error("phone"),
            hint = "${info.dial} · for example ${info.phoneExample}",
            placeholder = info.phoneExample,
            keyboardType = KeyboardType.Phone,
            onNext = { focus.moveFocus(FocusDirection.Down) },
        )
    }
}

/** [locateState]: previews and screenshots show the location line in a fixed state. */
@Composable
internal fun CheckoutAddressSection(model: CheckoutModel, locateState: LocateState? = null) {
    val rules = model.countryInfo
    val focus = LocalFocusManager.current
    val next = { focus.moveFocus(FocusDirection.Down); Unit }
    val errors = model.localErrors
    val countryField = model.countryField
    CheckoutSection(
        title = "Delivery address",
        subtitle = null,
        step = 2,
        done = listOf("line1", "city", "region", "postcode").none { it in errors },
    ) {
        val fixed = countryField.fixed
        if (fixed != null) {
            // One country in Yard's delivery area: a fixed value with the note under it, never a one-item menu.
            CheckoutFixedField(label = "Country", value = BagMarkets.country(fixed).name, hint = countryField.note)
        } else {
            CheckoutMenuField(
                label = "Country",
                value = rules.name,
                error = null,
                options = countryField.options.map { it to BagMarkets.country(it).name },
                selected = model.country,
                onSelect = model::changeCountry,
                hint = countryField.note,
            )
        }
        if (locateState != null) {
            UseMyLocationRow(locateState, onStart = {})
        } else {
            UseMyLocation(onFix = model::fillFromLocation, actor = "shopper")
        }
        CheckoutTextField("Street address", model.line1, { model.line1 = it }, model.error("line1"), capitalization = KeyboardCapitalization.Words, onNext = next)
        CheckoutTextField("Apartment, suite or floor", model.line2, { model.line2 = it }, null, optional = true, capitalization = KeyboardCapitalization.Words, onNext = next)
        CheckoutTextField("City or town", model.city, { model.city = it }, model.error("city"), capitalization = KeyboardCapitalization.Words, onNext = next)
        val regionOptions = rules.regionOptions
        if (regionOptions != null) {
            val placeholder = "Choose a ${rules.regionLabel.lowercase()}"
            CheckoutMenuField(
                label = rules.regionLabel,
                value = model.region.ifEmpty { placeholder },
                isPlaceholder = model.region.isEmpty(),
                optional = !rules.regionRequired,
                error = model.error("region"),
                options = listOf("" to placeholder) + regionOptions.map { it to it },
                selected = model.region,
                onSelect = { model.region = it },
            )
        } else {
            CheckoutTextField(rules.regionLabel, model.region, { model.region = it }, model.error("region"), optional = !rules.regionRequired, capitalization = KeyboardCapitalization.Words, onNext = next)
        }
        CheckoutTextField(
            label = rules.postcodeLabel,
            value = model.postcode,
            onValueChange = { model.postcode = it },
            error = model.error("postcode"),
            hint = "For example ${rules.postcodeExample}",
            optional = !rules.postcodeRequired,
            capitalization = KeyboardCapitalization.Characters,
            imeAction = ImeAction.Done,
            onNext = { focus.clearFocus() },
        )
    }
}

@Composable
internal fun CheckoutShippingSection(model: CheckoutModel, cart: Cart, onRemoveBrand: (CartGroup) -> Unit) {
    val scope = rememberCoroutineScope()
    CheckoutSection(
        title = "Shipping",
        subtitle = if (cart.groups.size > 1) "Your order comes from ${cart.groups.size} brands. Each ships separately from its own studio, so parcels can arrive on different days." else null,
        step = 3,
        done = model.shippingMinor != null,
    ) {
        if (model.quotes.cart == null && model.quotes.error != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Couldn't calculate shipping.", style = YardFonts.callout, color = Color.yard.ink, modifier = Modifier.weight(1f))
                YardButton("Retry", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false) {
                    scope.launch { model.loadQuotes() }
                }
            }
        }
        val brandBlock: @Composable (CartGroup) -> Unit = { group ->
            androidx.compose.runtime.key(group.brandId) {
                CheckoutBrandShipping(
                    brandName = model.brandName(group),
                    lines = cart.lines(group),
                    quote = model.quote(group.brandId),
                    selected = model.choiceKey(group.brandId),
                    isLoading = model.quotes.isLoading,
                    countryName = model.countryInfo.name,
                    gapMessage = model.brandGapMessage(model.brandName(group)),
                    courier = model.courierState(group.brandId),
                    onSelect = { model.choose(group.brandId, it) },
                    onRetry = { scope.launch { model.loadCourierQuotes() } },
                    onRemove = { onRemoveBrand(group) },
                )
            }
        }
        if (cart.groups.size > 1) {
            val plan = model.deliveryBrands
            CheckoutOrderDelivery(model, plan, cart.currency)
            CheckoutParcelsSummary(DeliveryPlan.parcels(plan))
            CheckoutPerBrandLink(open = model.perBrandOpen, pickup = DeliveryPlan.offersPickup(plan)) { model.perBrandOpen = !model.perBrandOpen }
            cart.groups.forEach { group ->
                if (model.perBrandOpen || model.deliveryNeedsAttention(group.brandId)) brandBlock(group)
            }
        } else {
            cart.groups.forEach { brandBlock(it) }
        }
    }
}

/**
 * One delivery choice for the whole order (2+ brands): Standard, Express when it differs, and "Custom"
 * once the shopper chose per brand ([DeliveryPlan]).
 */
@Composable
private fun CheckoutOrderDelivery(model: CheckoutModel, plan: List<DeliveryPlan.Brand>, currency: String) {
    val selection = DeliveryPlan.selection(plan)
    val standard = DeliveryPlan.quote(DeliveryPlan.Preference.Cheapest, plan)
    val afterAddress = model.shippingAfterAddress
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
        CheckoutOptionRow(
            title = "Standard",
            detail = standard.arrival ?: "Arrival shown once priced",
            isSelected = selection == DeliveryPlan.Selection.Standard,
            trailing = { CheckoutOrderPrice(standard.totalMinor, currency, afterAddress) },
        ) { model.chooseOrderDelivery(DeliveryPlan.Preference.Cheapest) }
        if (DeliveryPlan.offersExpress(plan)) {
            val express = DeliveryPlan.quote(DeliveryPlan.Preference.Fastest, plan)
            CheckoutOptionRow(
                title = "Express",
                detail = DeliveryPlan.expressDetail(plan) ?: express.arrival ?: "Arrival shown once priced",
                isSelected = selection == DeliveryPlan.Selection.Express,
                trailing = { CheckoutOrderPrice(express.totalMinor, currency, afterAddress) },
            ) { model.chooseOrderDelivery(DeliveryPlan.Preference.Fastest) }
            DeliveryPlan.standardOnlyNote(plan)?.let {
                Text(it, style = YardFonts.caption, color = Color.yard.ink3, modifier = Modifier.padding(start = Spacing.xs))
            }
        }
        if (selection == DeliveryPlan.Selection.Custom) {
            val custom = DeliveryPlan.current(plan)
            CheckoutOptionRow(
                title = "Custom",
                detail = custom.arrival ?: "Chosen per brand",
                isSelected = true,
                trailing = { CheckoutOrderPrice(custom.totalMinor, currency, afterAddress) },
            ) { model.perBrandOpen = true }
        }
    }
}

/** An order-level delivery total: the price, "Free", "After your address" (a courier still pricing) or "—". */
@Composable
private fun CheckoutOrderPrice(minor: Int?, currency: String, afterAddress: Boolean) {
    when {
        minor == 0 -> Text("Free", style = YardFonts.bodyEmphasis, color = Color.yard.success)
        minor != null -> PriceText(minor = minor, currency = currency, style = YardFonts.bodyEmphasis)
        afterAddress -> Text("After your address", style = YardFonts.callout, color = Color.yard.ink2)
        else -> Text("—", style = YardFonts.bodyEmphasis, color = Color.yard.ink3)
    }
}

/** "Choose per brand" opens each brand's own options inline (collapsed by default). */
@Composable
private fun CheckoutPerBrandLink(open: Boolean, pickup: Boolean, onToggle: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(RoundedCornerShape(Radius.small))
            .pressableClick { onToggle() }
            .semantics { selected = open },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        Text(
            if (pickup) "Choose per brand (store pickup available)" else "Choose per brand",
            style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold),
            color = Color.yard.ink,
        )
        Icon(
            if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
            contentDescription = null,
            tint = Color.yard.ink2,
            modifier = Modifier.size(18.dp),
        )
    }
}

/**
 * "Your parcels" under the order's delivery choice (2+ brands): each brand in arrival order with its chosen
 * option's arrival, price and courier, "arrives first" / "arrives last". Read-only.
 */
@Composable
fun CheckoutParcelsSummary(rows: List<DeliveryPlan.Row>) {
    Column(Modifier.animateContentSize(), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        Text("Your parcels", style = YardFonts.headline, color = Color.yard.ink, modifier = Modifier.padding(top = Spacing.xs))
        rows.forEach { row ->
            androidx.compose.runtime.key(row.brandId) {
                Row(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(row.name, style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        row.from?.let { Text(it, style = YardFonts.caption, color = Color.yard.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        row.option?.let { o -> o.viaText?.let { CourierVia(it, o.courier?.image) } }
                    }
                    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(row.words, style = YardFonts.callout, color = if (row.isPending) Color.yard.ink3 else Color.yard.ink)
                        row.option?.let { option ->
                            if (option.free) {
                                Text("Free", style = YardFonts.captionEmphasis, color = Color.yard.success)
                            } else {
                                PriceText(minor = option.priceMinor, currency = option.currency, style = YardFonts.caption, color = Color.yard.ink2)
                            }
                        }
                        row.mark?.let { mark ->
                            val first = mark == DeliveryPlan.Mark.First
                            Box(
                                Modifier
                                    .heightIn(min = 22.dp)
                                    .clip(RoundedCornerShape(50))
                                    .background(if (first) Color.yard.acid else Color.yard.surface2)
                                    .padding(horizontal = Spacing.s),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(mark.text, style = YardFonts.captionEmphasis, color = if (first) Color.yard.onAcid else Color.yard.ink2)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CheckoutPaymentSection(model: CheckoutModel) {
    val selected = model.effectiveMethod
    CheckoutSection(
        title = "Payment",
        subtitle = model.paymentPageNote,
        step = 4,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
            model.methods.forEach { m ->
                CheckoutOptionRow(
                    title = m.title(model.country),
                    detail = m.detail(model.country),
                    icon = m.icon,
                    isSelected = m == selected,
                    below = if (m.showsBankLogos(model.country)) {
                        { BankLogoStack(NigeriaEverydayBankCodes, Modifier.padding(top = Spacing.xs)) }
                    } else null,
                ) { model.method = m }
            }
        }
        Text(selected.next(model.country, model.providerName), style = YardFonts.caption, color = Color.yard.ink2)
    }
}

/** Internal for the screenshot tests. */
@Composable
internal fun CheckoutSummarySection(model: CheckoutModel, cart: Cart) {
    CheckoutSection(title = "Order summary", subtitle = null) {
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
            cart.lines.forEach { line ->
                androidx.compose.runtime.key(line.variantId) { CheckoutSummaryLine(line, cart.currency) }
            }
        }
        YardDivider()
        CheckoutSummaryRow("Subtotal") { PriceText(minor = cart.subtotalMinor, currency = cart.currency, style = YardFonts.bodyEmphasis) }
        CheckoutPromoLine(model, cart.currency)
        CheckoutSummaryRow(if (cart.groups.size == 1) "Shipping" else "Shipping, ${cart.groups.size} brands") {
            val s = model.shippingMinor
            when {
                s == 0 -> Text("Free", style = YardFonts.bodyEmphasis, color = Color.yard.success)
                s != null -> PriceText(minor = s, currency = cart.currency, style = YardFonts.bodyEmphasis)
                model.quotes.isLoading -> Skeleton(Modifier.size(width = 56.dp, height = 14.dp), shape = SkeletonShape.Capsule)
                model.shippingAfterAddress -> Text("After your address", style = YardFonts.callout, color = Color.yard.ink2)
                else -> Text("—", style = YardFonts.bodyEmphasis, color = Color.yard.ink3)
            }
        }
        model.charges?.let { charges ->
            if (charges.serviceFeeMinor > 0) {
                CheckoutSummaryRow("Service fee") { PriceText(minor = charges.serviceFeeMinor.toInt(), currency = cart.currency, style = YardFonts.bodyEmphasis) }
            }
            if (charges.vatRateBps > 0) {
                CheckoutSummaryRow(Charges.vatLabel(charges.vatRateBps)) { PriceText(minor = charges.vatMinor.toInt(), currency = cart.currency, style = YardFonts.bodyEmphasis) }
            }
            Charges.vatNote(charges.vatRateBps > 0, model.chargesConfig.vatRateBps)?.let { note ->
                Text(note, style = YardFonts.caption, color = Color.yard.ink3)
            }
        }
        YardDivider()
        CheckoutSummaryRow(if (model.totalMinor == null) "Subtotal" else "Total", emphasized = true) {
            PriceText(minor = model.totalMinor ?: (cart.subtotalMinor - model.discountMinor), currency = cart.currency, style = YardFonts.number(22.sp))
        }
    }
}

/**
 * Promo codes under the subtotal: each code in use as a row of its own with what it saves and a
 * remove button, then "Add promo code" ("Add another promo code" with one on), which opens a field in
 * its place. A code that isn't priced for this bag yet has no amount, as Shipping until delivery is.
 * Nothing on a server without promo codes.
 */
@Composable
private fun CheckoutPromoLine(model: CheckoutModel, currency: String) {
    val rows = model.promoRows
    if (rows.isEmpty() && !model.showsPromoEntry) return
    val haptics = rememberYardHaptics()
    val locked = model.isBusy
    Column {
        rows.forEach { promo ->
            androidx.compose.runtime.key(promo.code) {
                Row(Modifier.heightIn(min = PromoLineHeight), verticalAlignment = Alignment.CenterVertically) {
                    Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                        Text(PromoCodes.label(promo.code), style = YardFonts.callout, color = Color.yard.ink2, modifier = Modifier.weight(1f, fill = false))
                        Box(
                            Modifier
                                .size(PromoLineHeight)
                                .pressableClick(enabled = !locked, onClickLabel = "Remove") {
                                    haptics.tick()
                                    model.removePromo(promo.code)
                                }
                                .semantics { contentDescription = "Remove ${promo.code}" },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Filled.Close, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(16.dp))
                        }
                    }
                    val saved = promo.discountMinor
                    when {
                        saved != null -> Text(PromoCodes.amount(saved, currency), style = YardFonts.bodyEmphasis.monospacedDigits(), color = Color.yard.ink)
                        model.promoChecking -> Skeleton(Modifier.size(width = 56.dp, height = 14.dp), shape = SkeletonShape.Capsule)
                        else -> Text("—", style = YardFonts.bodyEmphasis, color = Color.yard.ink3)
                    }
                }
            }
        }
        if (model.promosUnchecked) {
            Column(Modifier.padding(bottom = Spacing.xs), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                CheckoutFieldMessage(PromoCodes.UNCHECKED, null)
                YardButton("Retry", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false, enabled = !locked) {
                    model.checkPromosAgain()
                }
            }
        }
        when {
            !model.showsPromoEntry -> Unit
            model.promoOpen -> CheckoutPromoField(model)
            else -> Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = PromoLineHeight)
                    .clip(RoundedCornerShape(Radius.small))
                    .pressableClick(enabled = !locked) {
                        haptics.tick()
                        model.openPromo()
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(if (rows.isEmpty()) "Add promo code" else "Add another promo code", style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = Color.yard.ink)
            }
        }
    }
}

@Composable
private fun CheckoutPromoField(model: CheckoutModel) {
    val focus = remember { FocusRequester() }
    // Tapped open: the keyboard comes up. Opened to say why a code no longer counts: it doesn't.
    LaunchedEffect(Unit) { if (model.promoError == null) focus.requestFocus() }
    CheckoutTextField(
        label = "Promo code",
        value = model.promoInput,
        onValueChange = model::typePromo,
        error = model.promoError,
        keyboardType = KeyboardType.Ascii,
        capitalization = KeyboardCapitalization.Characters,
        imeAction = ImeAction.Done,
        onNext = model::applyPromo,
        fieldModifier = Modifier.focusRequester(focus),
        trailing = {
            YardButton("Apply", style = YardButtonStyle.Secondary, size = YardButtonSize.Medium, isLoading = model.promoApplying, fullWidth = false, enabled = model.promoInput.isNotEmpty() && !model.isBusy) {
                model.applyPromo()
            }
        },
    )
}

/** "Add promo code" and a code in use are as tall, so applying one moves nothing below it. */
private val PromoLineHeight = 44.dp

@Composable
private fun CheckoutSummaryLine(line: CartLine, currency: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
        RemoteImage(
            url = line.imageUrl,
            maxPixelSize = 200,
            modifier = Modifier.size(width = 48.dp, height = 60.dp).clip(RoundedCornerShape(10.dp)),
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                line.title ?: "A piece from your bag",
                style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold),
                color = Color.yard.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                listOfNotNull(line.brandName, line.variantLabel).filter { it.isNotEmpty() }.joinToString(" · "),
                style = YardFonts.caption,
                color = Color.yard.ink2,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            PriceText(minor = line.lineMinor, currency = currency, style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold))
            Text("× ${line.qty}", style = YardFonts.caption.monospacedDigits(), color = Color.yard.ink3)
        }
    }
}

@Composable
private fun CheckoutPayBar(
    model: CheckoutModel,
    onPay: () -> Unit,
    onReveal: () -> Unit,
    onChangeMethod: () -> Unit,
    onViewStatus: (String) -> Unit,
) {
    val line = Color.yard.line
    Column(
        Modifier
            .fillMaxWidth()
            .background(Color.yard.surface.copy(alpha = 0.96f))
            .drawBehind { drawLine(line, Offset(0f, 0f), Offset(size.width, 0f), strokeWidth = 1.dp.toPx()) }
            .navigationBarsPadding()
            .adaptiveContentWidth()
            .padding(horizontal = Spacing.gutter, vertical = Spacing.m)
            .animateContentSize(),
        verticalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        CheckoutPayStatus(model, onViewStatus)
        // The amount is in the slider's label: no separate total row.
        CheckoutPaySlider(model, onPay = onPay, onReveal = onReveal, onChangeMethod = onChangeMethod)
    }
}

/** Progress, the last error or notice, and "View order status" (above the Pay slider). */
@Composable
private fun ColumnScope.CheckoutPayStatus(model: CheckoutModel, onViewStatus: (String) -> Unit) {
    val phase = model.phase
    AnimatedVisibility(phase == CheckoutModel.Phase.Confirming || phase == CheckoutModel.Phase.Paying) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            CircularProgressIndicator(color = Color.yard.violet, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
            Text(
                if (phase == CheckoutModel.Phase.Paying) "Taking you to secure payment…" else "Confirming your payment…",
                style = YardFonts.caption,
                color = Color.yard.ink2,
            )
        }
    }
    val error = model.placeError
    val note = model.notice
    if (error != null) {
        Text(error, style = YardFonts.caption, color = Color.yard.danger)
    } else if (note != null && phase == CheckoutModel.Phase.Idle) {
        Text(note, style = YardFonts.caption, color = Color.yard.ink2)
    }
    model.pendingCheckoutId?.takeUnless { model.isBusy }?.let { pending ->
        YardButton("View order status", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false) {
            onViewStatus(pending)
        }
    }
}

/**
 * "Slide to pay · ₦18,500", full width (the bottom bar, and the tablet's side column). Locked with
 * what is missing until the total is known ([PayBarState]); a tap then shows the problems. No
 * success from the slider itself: the knob waits for the payment's answer.
 */
@Composable
private fun CheckoutPaySlider(model: CheckoutModel, onPay: () -> Unit, onReveal: () -> Unit, onChangeMethod: () -> Unit) {
    val state = model.payBarState
    Column {
        if (model.methods.size > 1 && model.phase == CheckoutModel.Phase.Idle && !model.paymentsClosed) {
            CheckoutPayingWithRow(model, onChangeMethod)
        }
        SlideToComplete(
            label = state.title,
            enabled = !state.isLocked,
            isLoading = state.isWorking,
            style = SlideToCompleteStyle.Dark,
            celebrate = false,
            idleHint = true,
            accessibilityLabel = state.accessibilityLabel,
            longPressCompletes = false,
            locksWhenDisabled = state.isLocked,
            onLockedClick = if (state.canReveal) onReveal else null,
            onComplete = onPay,
        )
    }
}

/** "Paying with Card · Change" above the slider when there is a real choice of method: jumps to the Payment section. */
@Composable
private fun CheckoutPayingWithRow(model: CheckoutModel, onChange: () -> Unit) {
    val method = model.effectiveMethod
    val name = method.title(model.country)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .semantics(mergeDescendants = true) { contentDescription = "Paying with $name" }
            .pressableClick(onClickLabel = "change how you pay", onClick = onChange),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        Icon(method.icon, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(16.dp))
        Text(
            "Paying with $name",
            style = YardFonts.callout,
            color = Color.yard.ink2,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        Text("·", style = YardFonts.callout, color = Color.yard.ink3)
        Text("Change", style = YardFonts.callout.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = Color.yard.ink)
    }
}

// region Pieces

/** A stage's number in a small ring, turning into an acid check once the stage is complete. */
@Composable
private fun CheckoutStepMark(step: Int, done: Boolean, modifier: Modifier = Modifier) {
    val reduce = rememberReducedMotion()
    val fill by animateColorAsState(if (done) Color.yard.acid else Color.Transparent, Motion.or(reduce) { Motion.snappy() }, label = "step-fill")
    val ring by animateColorAsState(if (done) Color.yard.acid else Color.yard.line, Motion.or(reduce) { Motion.snappy() }, label = "step-ring")
    Box(
        modifier
            .size(26.dp)
            .background(fill, CircleShape)
            .border(1.5.dp, ring, CircleShape)
            .clearAndSetSemantics { contentDescription = if (done) "Step $step, done" else "Step $step" },
        contentAlignment = Alignment.Center,
    ) {
        YardCrossfade(done, label = "step-mark") { complete ->
            if (complete) {
                Icon(Icons.Filled.Check, contentDescription = null, tint = Color.yard.onAcid, modifier = Modifier.size(15.dp))
            } else {
                Text("$step", style = YardFonts.captionEmphasis.monospacedDigits(), color = Color.yard.ink2)
            }
        }
    }
}

/** A titled card section. */
@Composable
fun CheckoutSection(
    title: String,
    subtitle: String?,
    /** The stage number (1 Contact … 4 Payment), or null for sections that aren't a step. */
    step: Int? = null,
    /** The stage is filled in correctly right now (from the form's own rules): its number becomes a check. */
    done: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m), verticalAlignment = Alignment.Top) {
            if (step != null) CheckoutStepMark(step, done, Modifier.padding(top = 1.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                Text(title, style = YardFonts.title, color = Color.yard.ink)
                if (subtitle != null) Text(subtitle, style = YardFonts.caption, color = Color.yard.ink2)
            }
        }
        Card {
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.m), content = content)
        }
    }
}

/** Label + text field + hint/error, on `surface2`. */
@Composable
fun CheckoutTextField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    error: String?,
    hint: String? = null,
    placeholder: String? = null,
    optional: Boolean = false,
    keyboardType: KeyboardType = KeyboardType.Text,
    capitalization: KeyboardCapitalization = KeyboardCapitalization.Sentences,
    imeAction: ImeAction = ImeAction.Next,
    onNext: () -> Unit = {},
    fieldModifier: Modifier = Modifier,
    /** A button beside the field ("Apply"). */
    trailing: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(Radius.small)
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        CheckoutFieldLabel(label, optional)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                textStyle = YardFonts.body.copy(color = Color.yard.ink),
                cursorBrush = SolidColor(Color.yard.ink),
                keyboardOptions = KeyboardOptions(capitalization = capitalization, autoCorrectEnabled = false, keyboardType = keyboardType, imeAction = imeAction),
                keyboardActions = KeyboardActions(onNext = { onNext() }, onDone = { onNext() }),
                modifier = fieldModifier
                    .weight(1f)
                    .semantics { contentDescription = label },
                decorationBox = { inner ->
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .background(Color.yard.surface2, shape)
                            .border(1.dp, if (error == null) Color.Transparent else Color.yard.danger, shape)
                            .padding(horizontal = Spacing.m),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (value.isEmpty() && !placeholder.isNullOrEmpty()) {
                            Text(placeholder, style = YardFonts.body, color = Color.yard.ink3)
                        }
                        inner()
                    }
                },
            )
            trailing?.invoke()
        }
        CheckoutFieldMessage(error, hint)
    }
}

/** Label + a dropdown that looks like a field (iOS `Menu { Picker }`). */
@Composable
fun CheckoutMenuField(
    label: String,
    value: String,
    error: String?,
    options: List<Pair<String, String>>,
    selected: String,
    onSelect: (String) -> Unit,
    isPlaceholder: Boolean = false,
    optional: Boolean = false,
    hint: String? = null,
) {
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(Radius.small)
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        CheckoutFieldLabel(label, optional)
        Box {
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(shape)
                    .background(Color.yard.surface2)
                    .border(1.dp, if (error == null) Color.Transparent else Color.yard.danger, shape)
                    .pressableClick(pressedScale = 0.99f, onClickLabel = "Choose $label") { open = true }
                    .padding(horizontal = Spacing.m)
                    .semantics { contentDescription = "$label, $value" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    value,
                    style = YardFonts.body,
                    color = if (isPlaceholder) Color.yard.ink3 else Color.yard.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(18.dp))
            }
            BagOptionsMenu(expanded = open, options = options, selected = selected, onDismiss = { open = false }, onSelect = {
                open = false
                onSelect(it)
            })
        }
        CheckoutFieldMessage(error, hint)
    }
}

/** Label + a value that can't be changed here (the checkout's only delivery country), with a note. */
@Composable
fun CheckoutFixedField(label: String, value: String, hint: String?) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        CheckoutFieldLabel(label, false)
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .clip(RoundedCornerShape(Radius.small))
                .background(Color.yard.surface2)
                .padding(horizontal = Spacing.m)
                .semantics(mergeDescendants = true) { contentDescription = "$label, $value" },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(value, style = YardFonts.body, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        CheckoutFieldMessage(null, hint)
    }
}

@Composable
fun CheckoutFieldLabel(label: String, optional: Boolean) {
    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.xs), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = YardFonts.captionEmphasis, color = Color.yard.ink2)
        if (optional) Text("Optional", style = YardFonts.caption, color = Color.yard.ink3)
    }
}

@Composable
fun CheckoutFieldMessage(error: String?, hint: String?) {
    if (error != null) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.xs)) {
            Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = Color.yard.danger, modifier = Modifier.size(14.dp).offset(y = 1.dp))
            Text(error, style = YardFonts.caption, color = Color.yard.danger)
        }
    } else if (hint != null) {
        Text(hint, style = YardFonts.caption, color = Color.yard.ink3)
    }
}

/** A selectable row (shipping option, payment method): radio, title, detail, trailing value. */
@Composable
fun CheckoutOptionRow(
    title: String,
    detail: String?,
    isSelected: Boolean,
    icon: ImageVector? = null,
    /** A logo before the title. */
    imageUrl: String? = null,
    /** "via GIG Logistics" under the detail (Yard's courier pick), with the courier's small logo. */
    via: String? = null,
    viaImageUrl: String? = null,
    /** Under the detail (bank transfer: a few banks' logos). */
    below: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(Radius.small)
    Row(
        Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color.yard.surface2)
            .border(1.dp, if (isSelected) Color.yard.ink else Color.Transparent, shape)
            .pressableClick { onClick() }
            .semantics { selected = isSelected }
            .padding(Spacing.m),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        Box(
            Modifier
                .size(22.dp)
                .clip(CircleShape)
                .background(if (isSelected) Color.yard.acid else Color.Transparent)
                .border(if (isSelected) 0.dp else 1.5.dp, if (isSelected) Color.Transparent else Color.yard.ink3, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (isSelected) Icon(Icons.Filled.Check, contentDescription = null, tint = Color.yard.onAcid, modifier = Modifier.size(14.dp))
        }
        if (icon != null) Icon(icon, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(20.dp))
        if (imageUrl != null) {
            RemoteImage(url = imageUrl, maxPixelSize = 96, modifier = Modifier.size(28.dp).clip(RoundedCornerShape(6.dp)))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = YardFonts.bodyEmphasis, color = Color.yard.ink)
            if (detail != null) Text(detail, style = YardFonts.caption, color = Color.yard.ink2)
            if (via != null) CourierVia(via, viaImageUrl, Modifier.padding(top = 2.dp))
            below?.invoke()
        }
        trailing?.invoke()
    }
}

/**
 * "via GIG Logistics" with the courier's small logo (website: delivery-bits.tsx CourierVia). A
 * logo that doesn't load is simply left out.
 */
@Composable
fun CourierVia(text: String, imageUrl: String?, modifier: Modifier = Modifier) {
    val resolved = remember(imageUrl) { space.yardstore.app.core.Config.url(imageUrl) }
    var broken by remember(resolved) { mutableStateOf(false) }
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (resolved != null && !broken) {
            coil3.compose.AsyncImage(
                model = resolved,
                contentDescription = null,
                contentScale = androidx.compose.ui.layout.ContentScale.Fit,
                onError = { broken = true },
                modifier = Modifier.size(16.dp).clip(RoundedCornerShape(3.dp)).background(Color.White),
            )
        }
        Text(text, style = YardFonts.caption, color = Color.yard.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * One brand's delivery block in the checkout: its options from the quote (a brand that ships by
 * courier: Yard's Standard / Express picks for the address, plus its store pickup), the "doesn't ship here"
 * block, or the courier's state (waiting for the address, asking, failed with Retry).
 * [selected] is the chosen option key (null: the default the quote picks).
 */
@Composable
fun CheckoutBrandShipping(
    brandName: String,
    lines: List<CartLine>,
    quote: BagGroupQuote?,
    selected: String?,
    isLoading: Boolean,
    countryName: String,
    onSelect: (String) -> Unit,
    onRemove: () -> Unit,
    courier: BagCourierState = BagCourierState.NotCourier,
    onRetry: () -> Unit = {},
    /** "Lagos Uniform doesn't ship to Nigeria. Remove its pieces to continue." (CheckoutModel.brandGapMessage). */
    gapMessage: String? = null,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            BrandAvatar(name = brandName, logoUrl = lines.firstNotNullOfOrNull { it.brandLogoUrl }, size = 28.dp)
            Column(Modifier.weight(1f)) {
                Text(brandName, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val pieces = lines.sumOf { it.qty }
                Text(if (pieces == 1) "1 piece" else "$pieces pieces", style = YardFonts.caption, color = Color.yard.ink2)
            }
            Row(horizontalArrangement = Arrangement.spacedBy((-10).dp)) {
                lines.take(4).forEach { line ->
                    RemoteImage(
                        url = line.imageUrl,
                        maxPixelSize = 120,
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .border(2.dp, Color.yard.surface, RoundedCornerShape(8.dp)),
                    )
                }
            }
        }

        when {
            courier == BagCourierState.WaitingForAddress ->
                CheckoutCourierNote("$brandName ships by courier, priced once your address is in.", onRetry = null)
            courier == BagCourierState.Loading -> Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                Text("Getting courier prices for your address…", style = YardFonts.caption, color = Color.yard.ink2)
                Skeleton(Modifier.fillMaxWidth().height(60.dp), cornerRadius = Radius.small)
            }
            courier is BagCourierState.Failed ->
                CheckoutCourierNote("Couldn't get courier prices for $brandName. ${courier.message}", onRetry = onRetry)
            quote != null -> {
                val current = quote.option(selected)
                if (quote.unavailable || current == null) {
                    Column(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.small)).background(Color.yard.surface2).padding(Spacing.m),
                        verticalArrangement = Arrangement.spacedBy(Spacing.s),
                    ) {
                        if (quote.shipsByCourier) {
                            // Ships by courier: never a fixed price in place of the courier's.
                            Text("$brandName ships by courier. ${quote.reason.orEmpty()}", style = YardFonts.callout, color = Color.yard.ink)
                            YardButton("Retry", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false, onClick = onRetry)
                        } else {
                            Text(gapMessage ?: "$brandName doesn't ship to $countryName. Remove its pieces or change the delivery country.", style = YardFonts.callout, color = Color.yard.ink)
                            val reason = quote.reason
                            if (!reason.isNullOrEmpty()) Text(reason, style = YardFonts.caption, color = Color.yard.ink3)
                        }
                        YardButton("Remove $brandName's pieces", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false, onClick = onRemove)
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                        quote.options.filter { it.available }.forEach { option ->
                            val arrival = option.arrivalText ?: "Estimated arrival unavailable"
                            CheckoutOptionRow(
                                title = option.title,
                                detail = option.detailNote?.let { "$arrival\n$it" } ?: arrival,
                                isSelected = option.optionKey == current.optionKey,
                                via = option.viaText,
                                viaImageUrl = option.courier?.image,
                                trailing = {
                                    if (option.free) {
                                        Text("Free", style = YardFonts.bodyEmphasis, color = Color.yard.success)
                                    } else {
                                        PriceText(minor = option.priceMinor, currency = option.currency, style = YardFonts.bodyEmphasis)
                                    }
                                },
                            ) { onSelect(option.optionKey) }
                        }
                        val reason = quote.reason
                        if (quote.shipsByCourier && !reason.isNullOrEmpty()) {
                            // The courier couldn't price this address: store pickup only.
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                                Icon(Icons.Outlined.LocalShipping, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(14.dp))
                                Text("$reason Store pickup is still available.", style = YardFonts.caption, color = Color.yard.ink2, modifier = Modifier.weight(1f))
                                YardButton("Retry", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false, onClick = onRetry)
                            }
                        }
                    }
                }
            }
            isLoading -> Column(
                Modifier.semantics { contentDescription = "Loading shipping options for $brandName" },
                verticalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                Skeleton(Modifier.fillMaxWidth().height(60.dp), cornerRadius = Radius.small)
                Skeleton(Modifier.fillMaxWidth().height(60.dp), cornerRadius = Radius.small)
            }
            else -> Text("Shipping for $brandName couldn't be calculated.", style = YardFonts.callout, color = Color.yard.ink2)
        }
    }
}

/** A courier state note on `surface2`, with Retry when [onRetry] is given. */
@Composable
private fun CheckoutCourierNote(text: String, onRetry: (() -> Unit)?) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Radius.small)).background(Color.yard.surface2).padding(Spacing.m),
        verticalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            Icon(Icons.Outlined.LocalShipping, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.size(16.dp))
            Text(text, style = YardFonts.callout, color = Color.yard.ink, modifier = Modifier.weight(1f))
        }
        if (onRetry != null) {
            YardButton("Retry", style = YardButtonStyle.Secondary, size = YardButtonSize.Small, fullWidth = false, onClick = onRetry)
        }
    }
}

@Composable
fun CheckoutSummaryRow(title: String, emphasized: Boolean = false, value: @Composable () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            title,
            style = if (emphasized) YardFonts.headline else YardFonts.callout,
            color = if (emphasized) Color.yard.ink else Color.yard.ink2,
            modifier = Modifier.weight(1f),
        )
        value()
    }
}

/** Loading placeholder shaped like the checkout. */
@Composable
fun CheckoutSkeleton() {
    Column(
        Modifier
            .fillMaxSize()
            .adaptiveContentWidth()
            .padding(horizontal = Spacing.gutter)
            .semantics { contentDescription = "Loading checkout" },
        verticalArrangement = Arrangement.spacedBy(Spacing.xl),
    ) {
        Skeleton(Modifier.padding(top = Spacing.s).size(width = 200.dp, height = 40.dp), cornerRadius = 8.dp)
        repeat(3) {
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Skeleton(Modifier.size(width = 140.dp, height = 18.dp), shape = SkeletonShape.Capsule)
                Column(Modifier.fillMaxWidth().yardCard().padding(Spacing.l), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    Skeleton(Modifier.fillMaxWidth().height(48.dp), cornerRadius = Radius.small)
                    Skeleton(Modifier.fillMaxWidth().height(48.dp), cornerRadius = Radius.small)
                }
            }
        }
        Spacer(Modifier.weight(1f))
    }
}

// endregion

// region Previews (fixtures are preview-only)

internal fun checkoutPreviewModel(): CheckoutModel {
    val cart = Cart(
        id = "cart_preview",
        currency = "NGN",
        itemCount = 2,
        subtotalMinor = 6_840_000,
        lines = listOf(
            CartLine(variantId = "v1", productId = "p1", brandId = "b1", title = "Boxy heavyweight tee", variantLabel = "Size M", qty = 1, available = 4, unitMinor = 2_280_000, lineMinor = 2_280_000, brandName = "Acme Studio"),
            CartLine(variantId = "v2", productId = "p2", brandId = "b1", title = "Cargo pant", variantLabel = "Size 32", qty = 1, available = 2, unitMinor = 4_560_000, lineMinor = 4_560_000, brandName = "Acme Studio"),
        ),
        groups = listOf(CartGroup(brandId = "b1", variantIds = listOf("v1", "v2"), subtotalMinor = 6_840_000)),
        destination = Cart.Destination(country = "NG", city = "Lagos"),
    )
    val quotes = BagQuoteLoader.preview(cart, listOf(
        BagGroupQuote(brandId = "b1", brandName = "Acme Studio", options = listOf(
            BagQuoteOption(service = "standard", label = "Standard", available = true, priceMinor = 450_000, currency = "NGN", estimate = BagEstimate("2026-11-18", "2026-11-20")),
            BagQuoteOption(service = "express", label = "Express", available = true, priceMinor = 900_000, currency = "NGN", estimate = BagEstimate("2026-11-16", "2026-11-17")),
        )),
    ))
    return CheckoutModel(quotes = quotes).also { it.name = "Ada Obi" }
}

/** A quote's `brand` as GET /api/cart sends it (ShippingBrandDto, origin city included). */
private fun previewBrand(name: String, originCity: String) = kotlinx.serialization.json.buildJsonObject {
    put("name", kotlinx.serialization.json.JsonPrimitive(name))
    put("originCity", kotlinx.serialization.json.JsonPrimitive(originCity))
    put("originCountry", kotlinx.serialization.json.JsonPrimitive("NG"))
}

/** Three brands, each its own parcel (DeliveryPlan: one delivery choice and "Your parcels"). Also the screenshot fixture. */
internal fun checkoutThreeBrandsPreviewModel(): CheckoutModel {
    fun line(v: String, brand: String, brandName: String, title: String, minor: Int) =
        CartLine(variantId = v, productId = "p$v", brandId = brand, title = title, variantLabel = "Size M", qty = 1, available = 3, unitMinor = minor, lineMinor = minor, brandName = brandName)
    val lines = listOf(
        line("v1", "b1", "Acme Studio", "Boxy heavyweight tee", 2_280_000),
        line("v2", "b1", "Acme Studio", "Cargo pant", 4_560_000),
        line("v3", "b2", "Lagos Static", "Overshirt", 3_900_000),
        line("v4", "b3", "Kente House", "Woven tote", 1_850_000),
    )
    val cart = Cart(
        id = "cart_preview_3",
        currency = "NGN",
        itemCount = 4,
        subtotalMinor = lines.sumOf { it.lineMinor },
        lines = lines,
        groups = listOf(
            CartGroup(brandId = "b1", variantIds = listOf("v1", "v2"), subtotalMinor = 6_840_000),
            CartGroup(brandId = "b2", variantIds = listOf("v3"), subtotalMinor = 3_900_000),
            CartGroup(brandId = "b3", variantIds = listOf("v4"), subtotalMinor = 1_850_000),
        ),
        destination = Cart.Destination(country = "NG", city = "Lagos"),
    )
    fun option(service: String, label: String, minor: Int, from: String, to: String, courier: String? = null) =
        BagQuoteOption(
            service = service, label = label, available = true, priceMinor = minor, currency = "NGN", free = minor == 0, estimate = BagEstimate(from, to),
            key = courier?.let { "c:${it.lowercase().substringBefore(' ')}:$service" }, courier = courier?.let { BagCourierInfo(name = it) },
        )
    val quotes = BagQuoteLoader.preview(cart, listOf(
        BagGroupQuote(brandId = "b1", brandName = "Acme Studio", brand = previewBrand("Acme Studio", "Lagos"), options = listOf(
            option("standard", "Standard", 450_000, "2026-12-10", "2026-12-12"),
            option("express", "Express", 900_000, "2026-12-09", "2026-12-10"),
            option("pickup", "Acme Studio, Yaba", 0, "2026-12-09", "2026-12-09"),
        )),
        BagGroupQuote(brandId = "b2", brandName = "Lagos Static", brand = previewBrand("Lagos Static", "Abuja"), options = listOf(
            option("standard", "Standard", 320_000, "2026-12-11", "2026-12-14", courier = "GIG Logistics"),
            option("express", "Express", 550_000, "2026-12-10", "2026-12-11", courier = "Kwik"),
        )),
        BagGroupQuote(brandId = "b3", brandName = "Kente House", options = listOf(
            option("standard", "Standard", 280_000, "2026-12-15", "2026-12-18"),
        )),
    ))
    return CheckoutModel(quotes = quotes).also { it.name = "Ada Obi" }
}

@Preview(name = "Checkout, 3 brands — dark", heightDp = 1800)
@Composable
private fun CheckoutThreeBrandsDark() = YardPreview(darkTheme = true) { CheckoutView(remember { checkoutThreeBrandsPreviewModel() }) }

@Preview(name = "Checkout, 3 brands — light", heightDp = 1800)
@Composable
private fun CheckoutThreeBrandsLight() = YardPreview(darkTheme = false) { CheckoutView(remember { checkoutThreeBrandsPreviewModel() }) }

@Preview(name = "Checkout, promo code — dark", heightDp = 1800)
@Composable
private fun CheckoutPromoDark() = YardPreview(darkTheme = true) {
    CheckoutView(remember { checkoutPreviewModel().also { it.previewPromos(applied = listOf(BagPromoCheck.Applied("b1", "Acme Studio", "WELCOME10", "10% off", 684_000))) } })
}

@Preview(name = "Checkout, promo code refused — light", heightDp = 1800)
@Composable
private fun CheckoutPromoRefusedLight() = YardPreview(darkTheme = false) {
    CheckoutView(remember { checkoutPreviewModel().also { it.previewPromos(typed = "SAVE20", error = "This code has ended.") } })
}

@Preview(name = "CheckoutView — dark", heightDp = 1800)
@Composable
private fun CheckoutDark() = YardPreview(darkTheme = true) { CheckoutView(remember { checkoutPreviewModel() }) }

@Preview(name = "CheckoutView — light", heightDp = 1800)
@Composable
private fun CheckoutLight() = YardPreview(darkTheme = false) { CheckoutView(remember { checkoutPreviewModel() }) }

@YardTabletPreviews
@Composable
private fun CheckoutTabletDark() = YardPreview(darkTheme = true) { CheckoutView(remember { checkoutPreviewModel() }) }

@YardTabletPreviews
@Composable
private fun CheckoutTabletLight() = YardPreview(darkTheme = false) { CheckoutView(remember { checkoutPreviewModel() }) }

// endregion
