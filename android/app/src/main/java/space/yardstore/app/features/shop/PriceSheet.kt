package space.yardstore.app.features.shop

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import space.yardstore.app.designsystem.Radius
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.core.models.MoneyFormatter
import space.yardstore.app.designsystem.components.Chip
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardSheet
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.bag.CheckoutFieldLabel
import space.yardstore.app.features.bag.CheckoutFieldMessage

/**
 * The Price sheet, opened from the listing's Price chip (website `price-sheet.tsx`): the quick
 * ranges as chips, Min / Max fields with the currency symbol and thousands separators, Clear and
 * Apply. Like the Filters sheets it edits a draft: Apply sets the range, closing discards it.
 * Amounts are in the shopper's currency ([currency]). Mirrors `PriceSheet.swift`.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PriceSheet(
    value: PriceFilterValue?,
    currency: String,
    onDismiss: () -> Unit,
    onApply: (PriceFilterValue?) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    fun close() {
        scope.launch { sheetState.hide() }.invokeOnCompletion { onDismiss() }
    }
    YardSheet(onDismissRequest = onDismiss, sheetState = sheetState, skipPartiallyExpanded = true) {
        PriceSheetContent(value, currency, onClose = ::close, onApply = { onApply(it); close() })
    }
}

/** The fields' starting text: the set range in the shopper's currency, grouped ("10,000"). */
internal fun priceFieldText(value: PriceFilterValue?, cur: String): Pair<String, String> {
    if (value == null || value.range.isEmpty) return "" to ""
    val shown = PriceFilter.convertRange(value.range, value.cur, cur)
    return (shown.min?.let { PriceFilter.grouped(it, cur) } ?: "") to (shown.max?.let { PriceFilter.grouped(it, cur) } ?: "")
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ColumnScope.PriceSheetContent(
    value: PriceFilterValue?,
    currency: String,
    onClose: () -> Unit,
    onApply: (PriceFilterValue?) -> Unit,
) {
    val cur = PriceFilter.filterCurrency(currency)
    val start = remember(value, cur) { priceFieldText(value, cur) }
    var minText by rememberSaveable { mutableStateOf(start.first) }
    var maxText by rememberSaveable { mutableStateOf(start.second) }
    // "Max below min" waits until Max has been left, so typing 1, 10, 100 never flashes it.
    var maxTouched by remember { mutableStateOf(false) }
    val check = PriceFilter.check(minText, maxText, cur)
    val crossField = check.maxError == "Max must be higher than min."
    val shownMaxError = if (crossField && !maxTouched) null else check.maxError
    val focus = LocalFocusManager.current

    YardSheetHeader("Price", onClose = onClose)
    Column(
        Modifier
            .weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = Spacing.gutter, vertical = Spacing.s),
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
    ) {
        Text(PriceFilter.NOTE, style = YardFonts.caption, color = Color.yard.ink3)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Spacing.s),
            verticalArrangement = Arrangement.spacedBy(Spacing.s),
            modifier = Modifier.semantics { contentDescription = "Quick price ranges" },
        ) {
            PriceFilter.presets(cur).forEach { band ->
                val selected = check.range == band
                Chip(PriceFilter.rangeLabel(band, cur), isSelected = selected) {
                    maxTouched = false
                    if (selected) {
                        minText = ""
                        maxText = ""
                    } else {
                        minText = band.min?.let { PriceFilter.grouped(it, cur) } ?: ""
                        maxText = band.max?.let { PriceFilter.grouped(it, cur) } ?: ""
                    }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            PriceBoundField(
                label = "Min",
                value = minText,
                onValueChange = { minText = it },
                placeholder = "0",
                error = check.minError,
                currency = cur,
                imeAction = ImeAction.Next,
                onIme = { focus.moveFocus(androidx.compose.ui.focus.FocusDirection.Next) },
                onLeave = { minText = regroup(minText, cur) },
                modifier = Modifier.weight(1f),
            )
            PriceBoundField(
                label = "Max",
                value = maxText,
                onValueChange = { maxText = it },
                placeholder = "Any",
                error = shownMaxError,
                currency = cur,
                imeAction = ImeAction.Done,
                onIme = {
                    maxTouched = true
                    focus.clearFocus()
                },
                onLeave = {
                    maxText = regroup(maxText, cur)
                    maxTouched = true
                },
                modifier = Modifier.weight(1f),
            )
        }
    }
    Row(
        Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = Spacing.gutter, vertical = Spacing.m),
        horizontalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        YardButton(
            "Clear",
            style = YardButtonStyle.Secondary,
            fullWidth = false,
            enabled = minText.isNotBlank() || maxText.isNotBlank() || (value != null && !value.range.isEmpty),
        ) {
            minText = ""
            maxText = ""
            maxTouched = false
        }
        YardButton(
            if (check.isValid) "Apply" else "Check the price range",
            modifier = Modifier.weight(1f),
            enabled = check.isValid,
        ) {
            val range = check.range
            onApply(if (range == null || range.isEmpty) null else PriceFilterValue(range, cur))
        }
    }
}

/** On leaving a field: a valid amount shows grouped ("10000" → "10,000"); anything else stays as typed. */
private fun regroup(text: String, cur: String): String =
    when (val b = PriceFilter.parseBound(text, cur)) {
        is PriceFilter.Bound.Value -> PriceFilter.grouped(b.amount, cur)
        else -> text
    }

@Composable
private fun PriceBoundField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    error: String?,
    currency: String,
    imeAction: ImeAction,
    onIme: () -> Unit,
    onLeave: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(Radius.small)
    val symbol = MoneyFormatter.info(currency).symbol
    var focused by remember { mutableStateOf(false) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        CheckoutFieldLabel(label, optional = false)
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = YardFonts.body.copy(color = Color.yard.ink).monospacedDigits(),
            cursorBrush = SolidColor(Color.yard.ink),
            keyboardOptions = KeyboardOptions(
                autoCorrectEnabled = false,
                keyboardType = if (MoneyFormatter.info(currency).minor > 0) KeyboardType.Decimal else KeyboardType.Number,
                imeAction = imeAction,
            ),
            keyboardActions = KeyboardActions(onNext = { onIme() }, onDone = { onIme() }),
            modifier = Modifier
                .fillMaxWidth()
                .onFocusChanged {
                    if (focused && !it.isFocused) onLeave()
                    focused = it.isFocused
                }
                .semantics { contentDescription = "$label price" },
            decorationBox = { inner ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .background(Color.yard.surface2, shape)
                        .border(1.dp, if (error == null) Color.Transparent else Color.yard.danger, shape)
                        .padding(horizontal = Spacing.m),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
                ) {
                    Text(symbol, style = YardFonts.body, color = Color.yard.ink3)
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty()) Text(placeholder, style = YardFonts.body, color = Color.yard.ink3)
                        inner()
                    }
                }
            },
        )
        CheckoutFieldMessage(error, null)
    }
}

private fun androidx.compose.ui.text.TextStyle.monospacedDigits() = copy(fontFeatureSettings = "tnum")

// MARK: - Previews

@Preview(name = "PriceSheet — dark", heightDp = 520)
@Composable
private fun PriceSheetDarkPreview() = YardPreview(darkTheme = true) {
    Column { PriceSheetContent(PriceFilterValue(PriceFilterRange(25_000.0, 50_000.0), "NGN"), "NGN", onClose = {}, onApply = {}) }
}

@Preview(name = "PriceSheet — light", heightDp = 520)
@Composable
private fun PriceSheetLightPreview() = YardPreview(darkTheme = false) {
    Column { PriceSheetContent(null, "USD", onClose = {}, onApply = {}) }
}
