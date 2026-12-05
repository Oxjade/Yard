package space.yardstore.app.features.studio

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.outlined.AccountBalance
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberReducedMotion
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.SkeletonShape
import space.yardstore.app.designsystem.components.Tag
import space.yardstore.app.designsystem.components.TagStyle
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard

/**
 * Add or change the payout account, the way a Nigerian banking app does it: pick the bank from a
 * searchable list, type the 10-digit account number, the bank says whose account it is, Save.
 * Full screen over Studio (like Quick add). Owners only (the Me card shows the entry to them only;
 * the server refuses everyone else). Saving may ask "Confirm it's you" first ([StudioReauthSheet]).
 */
@Composable
fun StudioPayoutAccountView(onClose: () -> Unit) {
    val studio = LocalStudioStore.current
    val nav = LocalStudioNav.current
    val toast = LocalToastCenter.current
    val model: StudioPayoutAccountModel = viewModel(key = "studio-payout-account-${studio.generation}-${nav.payoutAccountKey}") {
        StudioPayoutAccountModel(studio, current = nav.payoutAccountCurrent)
    }
    LaunchedEffect(model) { model.loadBanks() }
    // Leaving the flow stops a bank check still in flight.
    DisposableEffect(model) { onDispose { model.cancelLookup() } }
    StudioPayoutAccountScreen(
        model,
        onClose = onClose,
        onSaved = { account ->
            toast.show("Payouts go to ${StudioPayoutAccountRules.accountLine(account.bankName, account.accountLast4)}", Toast.Style.Success)
            onClose()
        },
    )
}

@Composable
internal fun StudioPayoutAccountScreen(model: StudioPayoutAccountModel, onClose: () -> Unit, onSaved: (StudioPayoutAccount) -> Unit) {
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current

    BackHandler {
        focus.clearFocus()
        if (!model.back()) onClose()
    }

    fun save() {
        if (!model.canSave) return
        focus.clearFocus()
        scope.launch {
            if (model.save()) {
                haptics.success()
                model.saved?.let(onSaved)
            } else if (model.reauth == null) {
                haptics.reject()
            }
        }
    }

    Column(Modifier.fillMaxSize().background(Color.yard.bg).statusBarsPadding().navigationBarsPadding().imePadding()) {
        // Top: close / back, progress, step count (Quick add's header).
        Row(Modifier.fillMaxWidth().padding(horizontal = Spacing.gutter, vertical = Spacing.m), verticalAlignment = Alignment.CenterVertically) {
            val first = model.step == PayoutAccountStep.Bank
            Box(
                Modifier
                    .size(44.dp)
                    .background(Color.yard.surface2, CircleShape)
                    .semantics { contentDescription = if (first) "Close" else "Back" }
                    .pressableClick(onClickLabel = if (first) "Close" else "Back") {
                        haptics.click()
                        focus.clearFocus()
                        if (!model.back()) onClose()
                    },
                contentAlignment = Alignment.Center,
            ) { Icon(if (first) Icons.Filled.Close else Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null, tint = Color.yard.ink) }
            Spacer(Modifier.width(Spacing.m))
            StudioProgressBar(
                model.progress,
                Modifier.weight(1f).semantics { contentDescription = "Step ${model.step.index + 1} of ${PayoutAccountStep.COUNT}" },
                track = Color.yard.surface2,
                fill = Color.yard.ink,
            )
            Text(
                "${model.step.index + 1}/${PayoutAccountStep.COUNT}",
                style = YardFonts.captionEmphasis.monospacedDigits(),
                color = Color.yard.ink2,
                modifier = Modifier.padding(start = Spacing.m),
            )
        }

        AnimatedContent(
            targetState = model.step,
            transitionSpec = {
                if (reduce) {
                    fadeIn(Motion.instant()) togetherWith fadeOut(Motion.instant())
                } else {
                    val dir = if (model.movingBack) -1 else 1
                    (slideInHorizontally(Motion.spring()) { it * dir / 2 } + fadeIn(Motion.crossfade()))
                        .togetherWith(slideOutHorizontally(Motion.spring()) { -it * dir / 3 } + fadeOut(Motion.crossfade()))
                }
            },
            label = "payout-account-step",
            modifier = Modifier.weight(1f),
        ) { step ->
            when (step) {
                PayoutAccountStep.Bank -> BankStep(model) { bank ->
                    haptics.tick()
                    focus.clearFocus()
                    model.choose(bank)
                }
                PayoutAccountStep.Number -> NumberStep(model, onChangeBank = {
                    haptics.click()
                    focus.clearFocus()
                    model.back()
                }, onSave = { save() })
            }
        }

        if (model.step == PayoutAccountStep.Number) {
            Column(Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.m), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                model.problem?.let {
                    Text(it, style = YardFonts.callout, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
                YardButton("Save account", enabled = model.canSave, isLoading = model.saving) {
                    haptics.click()
                    save()
                }
            }
        }
    }

    model.reauth?.let { request ->
        StudioReauthSheet(request, onDone = { ok ->
            model.reauth = null
            if (ok) model.saved?.let(onSaved)
        })
    }
}

// region Step 1: the bank

@Composable
private fun BankStep(model: StudioPayoutAccountModel, onChoose: (StudioPayoutBank) -> Unit) {
    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier.padding(horizontal = Spacing.gutter).padding(top = Spacing.l, bottom = Spacing.m),
            verticalArrangement = Arrangement.spacedBy(Spacing.m),
        ) {
            val current = model.current
            Text(
                if (current != null) "Now: ${StudioPayoutAccountRules.accountLine(current.bankName, current.accountLast4)}" else "Payout account",
                style = YardFonts.callout,
                color = Color.yard.ink2,
            )
            YardDisplayText("Pick your bank", size = 40.sp, modifier = Modifier.semantics { heading() })
            BankSearchField(model.query, enabled = model.banks.isNotEmpty()) { model.query = it.take(60) }
        }
        when {
            model.banks.isEmpty() && model.banksError != null -> EmptyState.Error(model.banksError.orEmpty(), Modifier.weight(1f)) { model.loadBanks() }
            model.banks.isEmpty() -> Column(
                Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.s),
                verticalArrangement = Arrangement.spacedBy(Spacing.m),
            ) {
                repeat(7) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                        Skeleton(Modifier.size(40.dp), shape = SkeletonShape.Circle)
                        Skeleton(Modifier.fillMaxWidth(if (it % 2 == 0) 0.55f else 0.4f).height(18.dp))
                    }
                }
            }
            else -> {
                val shown = model.filteredBanks
                if (shown.isEmpty()) {
                    Text(
                        "No bank called “${model.query.trim()}”. Check the spelling, or try its short name.",
                        style = YardFonts.callout,
                        color = Color.yard.ink3,
                        modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.l),
                    )
                } else {
                    LazyColumn(
                        Modifier.weight(1f),
                        contentPadding = PaddingValues(bottom = Spacing.xl),
                    ) {
                        items(shown, key = { it.code }) { bank ->
                            BankRow(bank, selected = bank.code == model.bank?.code) { onChoose(bank) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BankSearchField(query: String, enabled: Boolean, onChange: (String) -> Unit) {
    BasicTextField(
        value = query,
        onValueChange = onChange,
        enabled = enabled,
        singleLine = true,
        textStyle = YardFonts.body.copy(color = Color.yard.ink),
        cursorBrush = SolidColor(Color.yard.ink),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, imeAction = ImeAction.Search),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Search banks" },
        decorationBox = { inner ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .background(Color.yard.surface2, YardShapes.pill)
                    .padding(start = 16.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                Icon(Icons.Outlined.Search, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(20.dp))
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) Text("Search banks", style = YardFonts.body, color = Color.yard.ink3, maxLines = 1)
                    inner()
                }
                if (query.isNotEmpty()) {
                    Box(
                        Modifier
                            .size(40.dp)
                            .semantics { contentDescription = "Clear search" }
                            .pressableClick(onClickLabel = "Clear search") { onChange("") },
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.Filled.Close, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(18.dp)) }
                }
            }
        },
    )
}

@Composable
private fun BankRow(bank: StudioPayoutBank, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) { this.selected = selected }
            .pressableClick(onClickLabel = "Choose ${bank.name}", onClick = onClick)
            .padding(horizontal = Spacing.gutter, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        BankMonogram(bank.name, selected, 40.dp)
        Text(bank.name, style = YardFonts.body, color = Color.yard.ink, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        if (selected) Icon(Icons.Filled.Check, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun BankMonogram(name: String, selected: Boolean, size: Dp) {
    Box(
        Modifier.size(size).background(if (selected) Color.yard.acid else Color.yard.surface2, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            StudioPayoutAccountRules.monogram(name),
            style = YardFonts.captionEmphasis.copy(fontSize = (size.value * 0.32f).sp),
            color = if (selected) Color.yard.onAcid else Color.yard.ink2,
            maxLines = 1,
        )
    }
}

// endregion

// region Step 2: the number and the bank's name for it

@Composable
private fun NumberStep(model: StudioPayoutAccountModel, onChangeBank: () -> Unit, onSave: () -> Unit) {
    val haptics = rememberYardHaptics()
    val reduce = rememberReducedMotion()
    val focus = remember { FocusRequester() }
    val bank = model.bank
    LaunchedEffect(Unit) {
        if (model.number.isEmpty()) {
            delay(350)
            runCatching { focus.requestFocus() }
        }
    }
    // Feel the answer: a confirm when the bank names the account, a buzz when it can't.
    val lookup = model.lookup
    LaunchedEffect(lookup) {
        when (lookup) {
            is PayoutLookupState.Confirmed -> haptics.confirm()
            is PayoutLookupState.Failed -> haptics.reject()
            else -> Unit
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = Spacing.gutter).padding(top = Spacing.l, bottom = Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
    ) {
        if (bank != null) {
            Row(
                Modifier
                    .clip(YardShapes.pill)
                    .background(Color.yard.surface2, YardShapes.pill)
                    .semantics(mergeDescendants = true) { contentDescription = "Bank: ${bank.name}. Change bank" }
                    .pressableClick(onClickLabel = "Change bank", onClick = onChangeBank)
                    .padding(start = 6.dp, end = 14.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                BankMonogram(bank.name, selected = true, 28.dp)
                Text(bank.name, style = YardFonts.bodyEmphasis, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Text("Change", style = YardFonts.captionEmphasis, color = Color.yard.ink2)
            }
        }
        YardDisplayText("Account number", size = 40.sp, modifier = Modifier.semantics { heading() })

        val failed = lookup as? PayoutLookupState.Failed
        AccountNumberField(
            value = model.number,
            onValueChange = { model.updateNumber(it) },
            error = failed != null,
            confirmed = lookup is PayoutLookupState.Confirmed,
            modifier = Modifier.focusRequester(focus),
        )

        AnimatedContent(
            targetState = lookup,
            contentKey = { it::class },
            transitionSpec = {
                if (reduce) {
                    fadeIn(Motion.instant()) togetherWith fadeOut(Motion.instant())
                } else {
                    (fadeIn(Motion.crossfade()) togetherWith fadeOut(Motion.crossfade())).using(SizeTransform(clip = false))
                }
            },
            label = "payout-lookup",
        ) { state ->
            when (state) {
                PayoutLookupState.Idle -> Box(Modifier.fillMaxWidth())
                is PayoutLookupState.Checking -> Row(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                ) {
                    CircularProgressIndicator(color = Color.yard.ink2, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    Text("Checking with ${state.bankName}…", style = YardFonts.callout, color = Color.yard.ink2)
                }
                is PayoutLookupState.Failed -> Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                    Row(
                        Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                        verticalAlignment = Alignment.Top,
                        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                    ) {
                        Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = Color.yard.danger, modifier = Modifier.padding(top = 2.dp).size(18.dp))
                        Text(state.message, style = YardFonts.callout, color = Color.yard.danger, modifier = Modifier.weight(1f))
                    }
                    if (state.canRetry) {
                        YardButton("Try again", size = YardButtonSize.Small, style = YardButtonStyle.Secondary, fullWidth = false) {
                            haptics.click()
                            model.retryLookup()
                        }
                    }
                }
                is PayoutLookupState.Confirmed -> ConfirmedNameCard(state.account, bank?.name, model.number)
            }
        }

        if (!model.lookupEnabled) {
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                Text(
                    model.lookupNote ?: "Type the name exactly as it is on the account.",
                    style = YardFonts.callout,
                    color = Color.yard.ink2,
                )
                StudioTextField(
                    value = model.typedName,
                    onValueChange = { model.updateName(it) },
                    placeholder = "Name on the account",
                    label = "Name on the account",
                    error = model.nameError,
                    capitalization = KeyboardCapitalization.Words,
                    imeAction = ImeAction.Done,
                    onImeAction = onSave,
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s), verticalAlignment = Alignment.Top) {
            Icon(Icons.Outlined.Lock, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.padding(top = 1.dp).size(14.dp))
            Text(
                "For your safety, payout requests pause for 24 hours after the account changes.",
                style = YardFonts.caption,
                color = Color.yard.ink3,
            )
        }
    }
}

/** The 10-digit number: number keyboard, digits only, tabular, with a "7/10" count. */
@Composable
private fun AccountNumberField(value: String, onValueChange: (String) -> Unit, error: Boolean, confirmed: Boolean, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(22.dp)
    val style = TextStyle(fontWeight = FontWeight.Bold, fontSize = 30.sp, lineHeight = 36.sp, letterSpacing = 2.sp, fontFeatureSettings = "tnum")
    val border = when {
        error -> Color.yard.danger
        confirmed -> Color.yard.acid
        else -> Color.yard.line
    }
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        textStyle = style.copy(color = Color.yard.ink),
        cursorBrush = SolidColor(Color.yard.ink),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, autoCorrectEnabled = false, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(),
        modifier = modifier
            .fillMaxWidth()
            .semantics {
                contentDescription = "Account number, 10 digits"
                stateDescription = "${value.length} of ${StudioPayoutAccountRules.DIGITS} digits"
            },
        decorationBox = { inner ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 72.dp)
                    .background(Color.yard.surface2, shape)
                    .border(if (error || confirmed) 2.dp else 1.dp, border, shape)
                    .padding(horizontal = 20.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(1f)) {
                    if (value.isEmpty()) Text("0000000000", style = style, color = Color.yard.ink3.copy(alpha = 0.45f), maxLines = 1)
                    inner()
                }
                Text(
                    "${value.length}/${StudioPayoutAccountRules.DIGITS}",
                    style = YardFonts.captionEmphasis.monospacedDigits(),
                    color = if (value.length == StudioPayoutAccountRules.DIGITS) Color.yard.ink else Color.yard.ink3,
                    modifier = Modifier.padding(start = Spacing.s),
                )
            }
        },
    )
}

/** The bank's name for the account: check seal, "ADA OBI", "GTBank •••• 6789". */
@Composable
private fun ConfirmedNameCard(account: StudioPayoutLookup, bankName: String?, number: String) {
    val white = Color.yard.onPhoto
    val bank = account.bankName.ifBlank { bankName.orEmpty() }
    val last4 = account.accountLast4.ifBlank { number.takeLast(4) }
    Row(
        Modifier
            .fillMaxWidth()
            .background(Color.yard.onAcid, YardShapes.card)
            .border(1.dp, Color.yard.acid.copy(alpha = 0.5f), YardShapes.card)
            .padding(Spacing.l)
            .semantics(mergeDescendants = true) {
                contentDescription = "Name on the account: ${account.accountName}. ${StudioPayoutAccountRules.spokenLine(bank, last4)}. Confirmed by the bank."
                liveRegion = LiveRegionMode.Polite
            },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
    ) {
        Box(Modifier.size(44.dp).background(Color.yard.acid, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Verified, contentDescription = null, tint = Color.yard.onAcid, modifier = Modifier.size(24.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text("NAME ON THE ACCOUNT", style = YardFonts.micro.copy(letterSpacing = 1.sp), color = white.copy(alpha = 0.55f))
            Text(account.accountName, style = YardFonts.display(26.sp), color = white, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(StudioPayoutAccountRules.accountLine(bank, last4), style = YardFonts.callout.monospacedDigits(), color = white.copy(alpha = 0.7f))
        }
    }
}

// endregion

// region The Me / Payouts card

/**
 * Studio › Me and Payouts: the payout account (bank •••• last4, the name, Verified, the 24-hour
 * pause after a change) with Change, or Add. Only the owner gets the actions; other roles read
 * "Only the owner can change where payouts go".
 */
@Composable
internal fun StudioPayoutAccountGroup(payouts: StudioPayouts?, canEdit: Boolean, onEdit: (StudioPayoutAccount?) -> Unit) {
    val haptics = rememberYardHaptics()
    StudioGroup("Payout account") {
        val account = payouts?.account
        when {
            payouts == null -> Row(
                Modifier.fillMaxWidth().padding(horizontal = Spacing.l, vertical = Spacing.m),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.m),
            ) {
                Skeleton(Modifier.size(40.dp), shape = SkeletonShape.Circle)
                Skeleton(Modifier.fillMaxWidth(0.6f).height(18.dp))
            }
            account == null && canEdit -> StudioRow(
                "Add a payout account",
                "Pick your bank and type the account number",
                Icons.Outlined.AccountBalance,
            ) { onEdit(null) }
            account == null -> StudioRow("No payout account yet", "Only the owner can change where payouts go", Icons.Outlined.Lock, onClick = null)
            else -> Column(Modifier.fillMaxWidth().padding(horizontal = Spacing.l, vertical = Spacing.m), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                ) {
                    Row(
                        Modifier
                            .weight(1f)
                            .semantics(mergeDescendants = true) {
                                contentDescription = listOfNotNull(
                                    StudioPayoutAccountRules.spokenLine(account.bankName, account.accountLast4),
                                    account.accountName?.ifBlank { null },
                                    if (account.verified) "Verified" else "Being checked",
                                ).joinToString(". ")
                            },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                    ) {
                        Box(Modifier.size(40.dp).background(Color.yard.surface2, CircleShape), contentAlignment = Alignment.Center) {
                            Icon(Icons.Outlined.AccountBalance, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(20.dp))
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                StudioPayoutAccountRules.accountLine(account.bankName, account.accountLast4),
                                style = YardFonts.headline.monospacedDigits(),
                                color = Color.yard.ink,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            account.accountName?.ifBlank { null }?.let {
                                Text(it, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            if (account.verified) {
                                Tag("Verified", style = TagStyle.Success, icon = Icons.Filled.Verified, modifier = Modifier.padding(top = 4.dp))
                            } else {
                                Tag("Being checked", style = TagStyle.Neutral, icon = Icons.Outlined.Schedule, modifier = Modifier.padding(top = 4.dp))
                            }
                        }
                    }
                    if (canEdit) {
                        YardButton(
                            "Change",
                            style = YardButtonStyle.Secondary,
                            size = YardButtonSize.Small,
                            fullWidth = false,
                        ) {
                            haptics.click()
                            onEdit(account)
                        }
                    }
                }
                StudioPayoutAccountRules.cooldownNote(account.cooldownUntil)?.let { note ->
                    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s), verticalAlignment = Alignment.Top) {
                        Icon(Icons.Outlined.Schedule, contentDescription = null, tint = Color.yard.ink2, modifier = Modifier.padding(top = 1.dp).size(14.dp))
                        Text(note, style = YardFonts.caption, color = Color.yard.ink2)
                    }
                }
                if (!canEdit) {
                    Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s), verticalAlignment = Alignment.Top) {
                        Icon(Icons.Outlined.Lock, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.padding(top = 1.dp).size(14.dp))
                        Text("Only the owner can change where payouts go", style = YardFonts.caption, color = Color.yard.ink3)
                    }
                }
            }
        }
    }
}

// endregion

// region Previews

internal object StudioPayoutAccountPreviewData {
    val banks = listOf(
        StudioPayoutBank("044", "Access Bank"),
        StudioPayoutBank("023", "Citibank Nigeria"),
        StudioPayoutBank("050", "Ecobank Nigeria"),
        StudioPayoutBank("070", "Fidelity Bank"),
        StudioPayoutBank("011", "First Bank of Nigeria"),
        StudioPayoutBank("214", "First City Monument Bank"),
        StudioPayoutBank("058", "GTBank"),
        StudioPayoutBank("50211", "Kuda Bank"),
        StudioPayoutBank("999992", "OPay"),
        StudioPayoutBank("999991", "PalmPay"),
        StudioPayoutBank("221", "Stanbic IBTC Bank"),
        StudioPayoutBank("232", "Sterling Bank"),
        StudioPayoutBank("033", "United Bank for Africa"),
        StudioPayoutBank("035", "Wema Bank"),
        StudioPayoutBank("057", "Zenith Bank"),
    )
    val gtbank = StudioPayoutBank("058", "GTBank")
    val confirmed = StudioPayoutLookup(destinationId = "pd_preview", accountName = "ADA OBI", bankCode = "058", bankName = "GTBank", accountLast4 = "6789")

    fun confirmedModel() = StudioPayoutAccountModel.preview(
        PayoutAccountStep.Number, banks, bank = gtbank, number = "0123456789", lookup = PayoutLookupState.Confirmed(confirmed),
    )
}

@Preview(name = "Payout account, bank — dark")
@Composable
private fun PayoutBankDark() = YardPreview(darkTheme = true) {
    StudioPayoutAccountScreen(remember { StudioPayoutAccountModel.preview(PayoutAccountStep.Bank, StudioPayoutAccountPreviewData.banks) }, {}, {})
}

@Preview(name = "Payout account, confirmed — dark")
@Composable
private fun PayoutConfirmedDark() = YardPreview(darkTheme = true) {
    StudioPayoutAccountScreen(remember { StudioPayoutAccountPreviewData.confirmedModel() }, {}, {})
}

@Preview(name = "Payout account, confirmed — light")
@Composable
private fun PayoutConfirmedLight() = YardPreview(darkTheme = false) {
    StudioPayoutAccountScreen(remember { StudioPayoutAccountPreviewData.confirmedModel() }, {}, {})
}

// endregion
