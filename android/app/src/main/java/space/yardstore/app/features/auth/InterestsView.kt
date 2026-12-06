package space.yardstore.app.features.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.YardTabletPreviews
import space.yardstore.app.designsystem.components.AdaptiveContent
import space.yardstore.app.designsystem.components.LocalBackAction
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardTopBar
import space.yardstore.app.designsystem.components.yardScreenBackground
import space.yardstore.app.designsystem.yard

/**
 * The rules and words of Your interests (pure; unit-tested in InterestsEditingTest). iOS
 * `InterestsEditing` (InterestsView.swift).
 */
object InterestsEditing {
    const val TITLE = "Your interests"
    const val INTRO = "Pick the categories and looks you shop for. They shape For you and the brands we suggest. Kept on this phone."
    const val CATEGORIES_TITLE = "What do you shop for?"
    const val LOOKS_TITLE = "Which vibes feel like you?"

    /** Whether the chips differ from what is saved (order doesn't count). */
    fun hasChanges(categories: List<String>, looks: List<String>, storedInterests: String, storedLooks: String): Boolean =
        categories.toSet() != AuthOnboarding.split(storedInterests).toSet() ||
            looks.toSet() != AuthOnboarding.split(storedLooks).toSet()

    /** The toast after Save. */
    fun savedMessage(picks: Int): String =
        if (picks > 0) "Saved. For you now leads with what you picked." else "Saved. For you shows a bit of everything for now."

    /** The Settings row's value: how many picks are saved. */
    fun rowValue(storedInterests: String, storedLooks: String): String {
        val count = AuthOnboarding.split(storedInterests).toSet().size + AuthOnboarding.split(storedLooks).toSet().size
        return when (count) {
            0 -> "Not set"
            1 -> "1 pick"
            else -> "$count picks"
        }
    }
}

/**
 * You › Settings › Your interests, also opened by "Pick" on Home's "Make For You yours" card: the
 * Welcome flow's first two steps on one page — what you shop for (GET /api/catalog/categories) and
 * the looks — pre-filled with this device's picks. Save writes the same [AuthOnboarding] keys as
 * Welcome; Home's For you then starts over with them. Works signed in or out (the picks live on this
 * device, as on the website). Mirrors `InterestsView.swift`.
 */
@Composable
fun InterestsView() {
    val model: WelcomeModel = viewModel { WelcomeModel() }
    InterestsScreen(model)
}

@Composable
internal fun InterestsScreen(model: WelcomeModel) {
    val toast = LocalToastCenter.current
    val back = LocalBackAction.current
    val haptics = LocalHapticFeedback.current

    // Read so the page follows a save (the Save button turns off again in the two-pane Settings).
    val picksVersion = AuthOnboarding.picksVersion
    val storedInterests = remember(picksVersion) { AuthOnboarding.interests }
    val storedLooks = remember(picksVersion) { AuthOnboarding.aesthetics }
    // Picks survive rotation, dark-mode switches and process death.
    val cats = rememberSaveable(saver = WelcomePicksSaver) { AuthOnboarding.split(storedInterests).toMutableStateList() }
    val looks = rememberSaveable(saver = WelcomePicksSaver) { AuthOnboarding.split(storedLooks).toMutableStateList() }
    val hasChanges = InterestsEditing.hasChanges(cats, looks, storedInterests, storedLooks)

    LaunchedEffect(Unit) { if (!model.categoriesLoaded) model.loadCategories() }

    fun toggle(value: String, list: SnapshotStateList<String>) {
        if (!list.remove(value)) list.add(value)
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
    }

    fun save() {
        AuthOnboarding.savePicks(cats, looks)
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        toast.show(InterestsEditing.savedMessage(cats.size + looks.size), Toast.Style.Success)
        // Phone: back to where it was opened. Two-pane Settings: the page stays, saved.
        back?.perform()
    }

    Column(Modifier.fillMaxSize().yardScreenBackground()) {
        YardTopBar(InterestsEditing.TITLE)
        // Tablets / large windows: a reading width, centred (as Welcome).
        AdaptiveContent(Modifier.weight(1f)) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = Spacing.gutter)
                    .padding(top = Spacing.m, bottom = Spacing.xl),
                verticalArrangement = Arrangement.spacedBy(Spacing.xl),
            ) {
                Text(InterestsEditing.INTRO, style = YardFonts.callout, color = Color.yard.ink2)
                Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    InterestsSectionTitle(InterestsEditing.CATEGORIES_TITLE)
                    WelcomeCategoriesStep(model, cats) { toggle(it, cats) }
                }
                Column(verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                    InterestsSectionTitle(InterestsEditing.LOOKS_TITLE)
                    WelcomeLooksStep(looks) { toggle(it, looks) }
                }
            }
        }
        WelcomeBarChrome {
            YardButton("Save", enabled = hasChanges, onClick = { save() })
        }
    }
}

@Composable
private fun InterestsSectionTitle(title: String) {
    YardDisplayText(title, size = 28.sp, modifier = Modifier.semantics { heading() })
}

// region Previews

@Preview(name = "InterestsView — dark")
@Composable
private fun InterestsDarkPreview() = YardPreview(darkTheme = true) {
    InterestsScreen(
        remember {
            WelcomeModel(
                previewCategories = listOf(
                    WelcomeCategory("tops", "Tops"),
                    WelcomeCategory("outerwear", "Outerwear"),
                    WelcomeCategory("bottoms", "Bottoms"),
                    WelcomeCategory("accessories", "Accessories"),
                ),
            )
        },
    )
}

@Preview(name = "InterestsView — light")
@Composable
private fun InterestsLightPreview() = YardPreview(darkTheme = false, signedIn = false) {
    InterestsScreen(remember { WelcomeModel(previewCategories = listOf(WelcomeCategory("tops", "Tops"))) })
}

@YardTabletPreviews
@Composable
private fun InterestsTabletPreview() = YardPreview(darkTheme = true) {
    InterestsScreen(remember { WelcomeModel(previewCategories = listOf(WelcomeCategory("tops", "Tops"), WelcomeCategory("bags", "Bags"))) })
}

// endregion
