package space.yardstore.app.designsystem.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import space.yardstore.app.core.Formatters
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.yard

/**
 * A field for a few sentences: label, the text (at most [limit] characters) and an error under it.
 * How much is used shows only near the end ([countFrom]).
 */
@Composable
fun YardTextArea(
    title: String,
    text: String,
    onTextChange: (String) -> Unit,
    limit: Int,
    countFrom: Int,
    modifier: Modifier = Modifier,
    error: String? = null,
    enabled: Boolean = true,
    minLines: Int = 3,
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            Text(title, style = YardFonts.captionEmphasis, color = Color.yard.ink2, modifier = Modifier.weight(1f))
            if (text.length > countFrom) {
                Text("${Formatters.grouped(text.length)} / ${Formatters.grouped(limit)}", style = YardFonts.caption.monospacedDigits(), color = Color.yard.ink3)
            }
        }
        BasicTextField(
            value = text,
            onValueChange = { onTextChange(it.take(limit)) },
            enabled = enabled,
            textStyle = YardFonts.body.copy(color = if (enabled) Color.yard.ink else Color.yard.ink3),
            cursorBrush = SolidColor(Color.yard.ink),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            minLines = minLines,
            maxLines = 6,
            modifier = Modifier
                .fillMaxWidth()
                .background(Color.yard.surface2, YardShapes.small)
                .border(1.dp, if (error == null) Color.yard.line else Color.yard.danger, YardShapes.small)
                .padding(Spacing.m)
                .semantics { contentDescription = title },
        )
        if (error != null) {
            Text(error, style = YardFonts.caption, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
    }
}

@Composable
private fun TextAreaPreviews() {
    Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
        YardTextArea("What should Yard do?", "Let me save my size once.", {}, limit = 1000, countFrom = 800)
        YardTextArea("Your feedback", "", {}, limit = 1000, countFrom = 800, error = "Write a few words first.")
    }
}

@Preview(name = "Text area: dark")
@Composable
private fun TextAreaDarkPreview() = YardPreview(darkTheme = true) { TextAreaPreviews() }

@Preview(name = "Text area: light")
@Composable
private fun TextAreaLightPreview() = YardPreview(darkTheme = false) { TextAreaPreviews() }
