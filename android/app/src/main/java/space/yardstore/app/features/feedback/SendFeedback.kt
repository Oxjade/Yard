package space.yardstore.app.features.feedback

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.tooling.preview.Preview
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.core.networking.HTTPMethod
import space.yardstore.app.core.stores.LocalSessionStore
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.Chip
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardSheetHeader
import space.yardstore.app.designsystem.components.YardTextArea
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.LocalStudioStore
import space.yardstore.app.features.studio.StudioStore
import space.yardstore.app.features.you.YouSheet
import space.yardstore.app.features.you.YouTextField

/** What the feedback is (`kind`), its label and what the field asks for. */
enum class FeedbackKind(val wire: String, val title: String, val question: String) {
    Idea("idea", "Idea", "What should Yard do?"),
    Problem("problem", "Problem", "What happened, and where?"),
    Praise("praise", "Praise", "What do you like?"),
}

/** POST /api/feedback. [email] only from someone signed out. */
@Serializable
data class FeedbackBody(val kind: String, val message: String, val email: String? = null)

/** Who the feedback comes from, and so how it is sent. */
sealed interface FeedbackSender {
    suspend fun send(body: FeedbackBody)

    /** The signed-in shopper. */
    class Shopper(private val api: APIClient = APIClient.shared) : FeedbackSender {
        override suspend fun send(body: FeedbackBody) = api.send(HTTPMethod.POST, PATH, body)
    }

    /** Nobody signed in: with the app's attestation, as for sign-up, and an email if they gave one. */
    class SignedOut(private val api: APIClient = APIClient.shared) : FeedbackSender {
        override suspend fun send(body: FeedbackBody) = api.sendAttested(HTTPMethod.POST, PATH, body)
    }

    /** The open brand, from Studio. */
    class Brand(private val studio: StudioStore) : FeedbackSender {
        override suspend fun send(body: FeedbackBody) =
            studio.call { it.send(HTTPMethod.POST, studio.p(PATH), body, query = listOf("as" to "brand")) }
    }

    companion object {
        const val PATH = "/api/feedback"
    }
}

/**
 * The form's state. The words live only here, in memory: not in saved instance state (Android
 * writes that to disk), and they are gone when the sheet closes.
 */
@Stable
class SendFeedbackForm(private val sender: FeedbackSender) {
    enum class Outcome { Sent, /** An older server: the feature goes away. */ Unavailable }

    val asksEmail: Boolean = sender is FeedbackSender.SignedOut

    var kind: FeedbackKind? by mutableStateOf(null)
        private set
    var message: String by mutableStateOf("")
        private set
    var email: String by mutableStateOf("")
        private set
    /** Field name (`kind`, `message`, `email`, `form`) → what is wrong. */
    var errors: Map<String, String> by mutableStateOf(emptyMap())
        private set
    var isSending: Boolean by mutableStateOf(false)
        private set

    fun choose(kind: FeedbackKind) {
        this.kind = kind
        errors = errors - "kind"
    }

    fun write(message: String) {
        this.message = message.take(MAX_MESSAGE)
        errors = errors - "message"
    }

    fun writeEmail(email: String) {
        this.email = email
        errors = errors - "email"
    }

    /** Null when it wasn't sent ([errors] says why). */
    suspend fun send(): Outcome? {
        if (isSending) return null
        val kind = kind
        val words = message.trim()
        errors = buildMap {
            if (kind == null) put("kind", "Choose one.")
            if (words.isEmpty()) put("message", "Write a few words first.")
        }
        if (kind == null || words.isEmpty()) return null
        isSending = true
        return try {
            sender.send(FeedbackBody(kind.wire, words, email.trim().takeIf { asksEmail && it.isNotEmpty() }))
            Outcome.Sent
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if ((e as? APIError)?.isNotFound == true) return Outcome.Unavailable
            val fields = (e as? APIError)?.fields.orEmpty().filterKeys { it in FIELDS }
            errors = fields.ifEmpty { mapOf("form" to ((e as? APIError)?.message ?: "Your feedback wasn't sent. Check your connection and try again.")) }
            null
        } finally {
            isSending = false
        }
    }

    companion object {
        const val MAX_MESSAGE = 1000
        /** From here on the field says how much is used. */
        const val COUNT_FROM = 800
        private val FIELDS = setOf("kind", "message", "email")
    }
}

/** False once a server answered that it takes no feedback: the rows go for the rest of this run. */
object FeedbackAvailability {
    var isAvailable: Boolean by mutableStateOf(true)
        internal set
}

/**
 * "Send feedback" (the website's send-feedback.tsx): an idea, a problem or some praise, in their
 * own words. [asBrand]: from Studio, as the open brand. Nobody answers from here, so it points to
 * Yard Support for help.
 */
@Composable
fun SendFeedbackSheet(asBrand: Boolean, onDismiss: () -> Unit) {
    val signedIn = LocalSessionStore.current.isSignedIn
    val studio = LocalStudioStore.current
    val form = remember {
        SendFeedbackForm(
            when {
                asBrand -> FeedbackSender.Brand(studio)
                signedIn -> FeedbackSender.Shopper()
                else -> FeedbackSender.SignedOut()
            },
        )
    }
    val toast = LocalToastCenter.current
    val scope = rememberCoroutineScope()
    YouSheet(onDismiss = onDismiss, presentAsDialogOnWide = true, canDismiss = { !form.isSending }, dismissOnScrimTap = false) { close ->
        SendFeedbackContent(form, onClose = { if (!form.isSending) close() }) {
            scope.launch {
                when (form.send()) {
                    SendFeedbackForm.Outcome.Sent -> {
                        toast.show("Thank you. Your feedback is with the Yard team.", Toast.Style.Success)
                        close()
                    }
                    SendFeedbackForm.Outcome.Unavailable -> {
                        FeedbackAvailability.isAvailable = false
                        toast.show("Your feedback wasn't sent. Message Yard Support instead.", Toast.Style.Error)
                        onDismiss()
                    }
                    null -> Unit
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SendFeedbackContent(form: SendFeedbackForm, onClose: () -> Unit, onSend: () -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding()) {
        YardSheetHeader(
            "Send feedback",
            subtitle = "This goes to the Yard team. Need help or an answer? Message Yard Support instead.",
            onClose = onClose,
        )
        Column(
            Modifier
                .padding(horizontal = Spacing.gutter)
                .padding(top = Spacing.s, bottom = Spacing.xl)
                .navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(Spacing.l),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                FlowRow(
                    Modifier.semantics { contentDescription = "Kind of feedback" },
                    horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                    verticalArrangement = Arrangement.spacedBy(Spacing.s),
                ) {
                    FeedbackKind.entries.forEach { kind ->
                        Chip(kind.title, isSelected = form.kind == kind, isEnabled = true) { form.choose(kind) }
                    }
                }
                form.errors["kind"]?.let {
                    Text(it, style = YardFonts.caption, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
            }
            YardTextArea(
                form.kind?.question ?: "Your feedback",
                form.message,
                form::write,
                limit = SendFeedbackForm.MAX_MESSAGE,
                countFrom = SendFeedbackForm.COUNT_FROM,
                error = form.errors["message"],
                enabled = !form.isSending,
                minLines = 5,
            )
            if (form.asksEmail) {
                Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
                    YouTextField(
                        "Email (optional)", form.email, form::writeEmail,
                        error = form.errors["email"],
                        keyboardType = KeyboardType.Email,
                        enabled = !form.isSending,
                    )
                    if (form.errors["email"] == null) {
                        Text("Only if we may write back about this.", style = YardFonts.caption, color = Color.yard.ink3)
                    }
                }
            }
            form.errors["form"]?.let {
                Text(it, style = YardFonts.callout, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }
            YardButton("Send", isLoading = form.isSending, onClick = onSend)
        }
    }
}

@Composable
private fun SendFeedbackPreview() {
    val form = remember { SendFeedbackForm(FeedbackSender.SignedOut()).apply { choose(FeedbackKind.Idea) } }
    SendFeedbackContent(form, onClose = {}, onSend = {})
}

@Preview(name = "Send feedback: dark")
@Composable
private fun SendFeedbackDarkPreview() = YardPreview(darkTheme = true, signedIn = false) { SendFeedbackPreview() }

@Preview(name = "Send feedback: light")
@Composable
private fun SendFeedbackLightPreview() = YardPreview(darkTheme = false, signedIn = false) { SendFeedbackPreview() }
