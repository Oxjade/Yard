package space.yardstore.app.features.you

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import space.yardstore.app.core.activity.ActivityCenter
import space.yardstore.app.core.activity.LocalActivityCenter
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.SettingsRow
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.yard

/**
 * The Personal picks switch and Clear my activity (the website's personal-picks-setting.tsx), with
 * its words. Both make For You start over with a new seed ([ActivityCenter]).
 */
class PersonalPicksModel(private val activity: ActivityCenter) : ViewModel() {
    enum class Phase { Loading, Loaded, Failed }

    /** What to say after a tap. */
    data class Outcome(val message: String, val ok: Boolean)

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    /** What the switch was just moved to, until that is saved. */
    private var wanted: Boolean? by mutableStateOf(null)
    val isOn: Boolean get() = wanted ?: activity.picks ?: true
    val isSaving: Boolean get() = wanted != null
    /** An older server: no rows at all. */
    val isHidden: Boolean get() = !activity.isSupported
    private var reading: Job? = null
    var isClearing: Boolean by mutableStateOf(false)
        private set

    fun load(): Job {
        reading?.cancel()
        return viewModelScope.launch {
            if (phase != Phase.Loaded) phase = Phase.Loading
            try {
                activity.personalPicks()
                phase = Phase.Loaded
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (phase != Phase.Loaded) phase = Phase.Failed
            }
        }.also { reading = it }
    }

    // Both run in the app's own scope: leaving Settings neither stops them nor hides how they went.

    /** Switches at once and goes back when it couldn't be saved. */
    fun change(on: Boolean, onOutcome: (Outcome) -> Unit): Job? {
        if (isSaving) return null
        reading?.cancel()
        wanted = on
        return activity.saveScope.launch {
            try {
                val saved = activity.setPersonalPicks(on)
                onOutcome(Outcome("Personal picks ${if (saved) "on" else "off"}. Saved.", ok = true))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isHidden) onOutcome(Outcome("That setting wasn't saved. ${APIError.messageFor(e)}", ok = false))
            } finally {
                wanted = null
            }
        }
    }

    fun clear(onOutcome: (Outcome) -> Unit): Job? {
        if (isClearing) return null
        isClearing = true
        return activity.saveScope.launch {
            try {
                activity.clear()
                onOutcome(Outcome("Your activity is cleared.", ok = true))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!isHidden) onOutcome(Outcome("Your activity wasn't cleared. ${APIError.messageFor(e)}", ok = false))
            } finally {
                isClearing = false
            }
        }
    }
}

/**
 * The two rows, inside a [YouSettingsGroup]. Signed out there is no switch (it belongs to the
 * account), but what this device looked at can still be cleared.
 */
@Composable
fun ColumnScope.PersonalPicksRows() {
    val activity = LocalActivityCenter.current ?: return
    val session = LocalSessionStore.current
    val toast = LocalToastCenter.current
    val model: PersonalPicksModel = viewModel { PersonalPicksModel(activity) }
    var confirmsClear by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(session.shopper?.id) { if (session.isSignedIn) model.load() }

    fun say(outcome: PersonalPicksModel.Outcome) =
        toast.show(outcome.message, if (outcome.ok) Toast.Style.Success else Toast.Style.Error)

    if (model.isHidden) return
    if (session.isSignedIn) {
        when (model.phase) {
            PersonalPicksModel.Phase.Loading -> YouSkeletonRow()
            PersonalPicksModel.Phase.Failed -> SettingsRow(
                "Couldn't load this setting", Icons.Outlined.WarningAmber,
                Modifier.youRowClick { model.load() },
                value = "Retry",
                showsChevron = false,
            )
            else -> YouToggleRow(
                "Personal picks",
                "Use what I look at and save to choose what I see.",
                Icons.Outlined.Tune,
                isOn = model.isOn,
                onChange = { model.change(it, ::say) },
                isEnabled = !model.isSaving,
            )
        }
    }
    SettingsRow(
        "Clear my activity", Icons.Outlined.DeleteSweep,
        Modifier.youRowClick(enabled = !model.isClearing) { confirmsClear = true },
        showsChevron = false,
        accessory = if (model.isClearing) ({ YouSpinner() }) else null,
    )

    if (confirmsClear) {
        AlertDialog(
            onDismissRequest = { confirmsClear = false },
            containerColor = Color.yard.surface,
            titleContentColor = Color.yard.ink,
            textContentColor = Color.yard.ink2,
            title = { Text("Clear my activity", style = YardFonts.headline) },
            text = {
                Text("Clear what you've looked at and searched for from your picks? This can't be undone.", style = YardFonts.callout)
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmsClear = false
                    model.clear(::say)
                }) { Text("Clear", style = YardFonts.bodyEmphasis, color = Color.yard.danger) }
            },
            dismissButton = {
                TextButton(onClick = { confirmsClear = false }) { Text("Cancel", style = YardFonts.body, color = Color.yard.ink) }
            },
        )
    }
}
