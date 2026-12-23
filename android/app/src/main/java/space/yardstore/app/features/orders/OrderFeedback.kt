package space.yardstore.app.features.orders

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.components.Chip
import space.yardstore.app.designsystem.components.RemoteImage
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.YardDivider
import space.yardstore.app.designsystem.components.YardTextArea
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.components.yardCard
import space.yardstore.app.designsystem.yard

// "How is it?" on a delivered order (the website's order-feedback.tsx): three answers for each
// piece, saved as they are tapped, then optional chips and a short note. Only Yard sees it.

/** The three answers (`answer`). */
enum class OrderAnswerChoice(val wire: String, val label: String) {
    Love("love", "Love it"),
    Okay("okay", "It's okay"),
    NotForMe("not_for_me", "Not for me");

    companion object {
        fun of(wire: String): OrderAnswerChoice? = entries.firstOrNull { it.wire == wire }
    }
}

/** What stood out (`about`). */
enum class OrderAnswerAbout(val wire: String, val label: String) {
    Quality("quality", "Quality"),
    Fit("fit", "Fit"),
    Photos("photos", "Looks like the photos"),
    Delivery("delivery", "Delivery"),
    Packaging("packaging", "Packaging"),
}

@Serializable
data class OrderAnswer(
    val answer: String,
    val about: List<String> = emptyList(),
    val note: String = "",
    val answeredAt: String? = null,
)

/** One delivered piece: what was said about it, and whether it can (still) be said. */
@Serializable
data class OrderFeedbackItem(
    val lineId: String,
    val productId: String = "",
    val title: String = "",
    val variantLabel: String = "",
    val image: OrderLineImage? = null,
    val answer: OrderAnswer? = null,
    val canAnswer: Boolean = false,
    val until: String? = null,
)

/** GET /api/orders/{id}/feedback. */
@Serializable
data class OrderFeedbackResult(val items: List<OrderFeedbackItem> = emptyList())

/** PUT /api/orders/{id}/feedback. Always the whole answer: what is left out is emptied. */
@Serializable
data class OrderFeedbackBody(val lineId: String, val answer: String, val about: List<String>, val note: String)

@Serializable
data class OrderFeedbackSaved(val item: OrderFeedbackItem)

/**
 * The question about one piece. What is being typed lives only here, in memory (never in saved
 * state, which Android writes to disk).
 */
@Stable
class OrderQuestion(
    item: OrderFeedbackItem,
    /** Not the screen's own: going back straight after the tap doesn't stop the save. */
    private val scope: CoroutineScope,
    /** Hears why an answer wasn't saved. */
    private val onFailure: (String) -> Unit = {},
    private val save: suspend (OrderFeedbackBody) -> OrderFeedbackItem,
) {
    var item: OrderFeedbackItem by mutableStateOf(item)
        private set
    /** The answer just tapped, shown as chosen while it saves. */
    private var tapped: OrderAnswerChoice? by mutableStateOf(null)
    /** The chips, the note and Save are open. */
    var isOpen: Boolean by mutableStateOf(false)
        private set
    var about: List<String> by mutableStateOf(item.answer?.about.orEmpty())
        private set
    var note: String by mutableStateOf(item.answer?.note.orEmpty())
        private set
    var isSaving: Boolean by mutableStateOf(false)
        private set
    var error: String? by mutableStateOf(null)
        private set

    val answer: OrderAnswerChoice? get() = tapped ?: item.answer?.let { OrderAnswerChoice.of(it.answer) }
    /** Save was pressed (and not an answer), so the button shows that it is working. */
    val isSavingDetails: Boolean get() = isSaving && tapped == null
    /** "Saved. Thank you." shows between a saved answer and closing the details. */
    val saysThanks: Boolean get() = item.answer != null && isOpen && !isSaving && error == null
    /** What they added, a line each: the chips, then the note. */
    val added: List<String>
        get() = item.answer?.let { given ->
            val labels = given.about.mapNotNull { wire -> OrderAnswerAbout.entries.firstOrNull { it.wire == wire }?.label }
            listOf(labels.joinToString(", "), given.note).filter { it.isNotEmpty() }
        }.orEmpty()

    /** Taps an answer: saved at once, with the chips and note already saved. What is still being typed waits for Save. */
    fun choose(choice: OrderAnswerChoice): Job? {
        if (isSaving || choice == answer) return null
        tapped = choice
        val given = item.answer
        return send(choice, given?.about.orEmpty(), given?.note.orEmpty(), opens = true)
    }

    fun toggle(chip: OrderAnswerAbout) {
        about = if (chip.wire in about) about - chip.wire else about + chip.wire
    }

    fun write(note: String) {
        this.note = note.take(MAX_NOTE)
    }

    /** Edit, or Say more. */
    fun open() {
        isOpen = true
    }

    fun saveDetails(): Job? {
        val choice = answer
        if (isSaving || choice == null) return null
        return send(choice, about, note.trim(), opens = false)
    }

    /** The order was loaded again. */
    fun refresh(fresh: OrderFeedbackItem) {
        if (isSaving) return
        item = fresh
        if (!isOpen) {
            about = fresh.answer?.about.orEmpty()
            note = fresh.answer?.note.orEmpty()
        }
    }

    private fun send(choice: OrderAnswerChoice, about: List<String>, note: String, opens: Boolean): Job {
        isSaving = true
        error = null
        return scope.launch {
            try {
                item = save(OrderFeedbackBody(item.lineId, choice.wire, about, note))
                isOpen = opens
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val why = (e as? APIError)?.message
                val notSaved = "That wasn't saved. ${why ?: "Check your connection and try again."}"
                error = why ?: notSaved
                onFailure(notSaved)
            } finally {
                isSaving = false
                tapped = null
            }
        }
    }

    companion object {
        const val MAX_NOTE = 300
        const val COUNT_FROM = 240
    }
}

/** The questions of one order. Nothing shows until the server answers, and nothing at all when it can't (an older server, offline). */
class OrderFeedbackModel(
    private val orderId: String,
    private val api: APIClient = APIClient.shared,
    /** Says that an answer wasn't saved once the order is no longer open. */
    private val onLateFailure: (String) -> Unit = {},
) : ViewModel() {
    var questions: List<OrderQuestion> by mutableStateOf(emptyList())
        private set
    /** For an answer that must be saved, and say when it isn't, after the order has gone from the screen. */
    private val saveScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var isLeft = false

    override fun onCleared() {
        isLeft = true
    }

    fun load(): Job = viewModelScope.launch {
        val items = try {
            oneAtATime.withLock { OrdersAPI.feedback(orderId, api) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if ((e as? APIError)?.isNotFound == true) questions = emptyList()
            return@launch
        }
        val before = questions.associateBy { it.item.lineId }
        questions = items.map { item ->
            before[item.lineId]?.apply { refresh(item) }
                ?: OrderQuestion(item, saveScope, onFailure = { if (isLeft) onLateFailure(it) }) { answer ->
                    oneAtATime.withLock { OrdersAPI.saveFeedback(orderId, answer, api) }
                }
        }
    }

    private companion object {
        /** An order opened again while an answer is still on its way waits for it, and never shows the piece as not answered. */
        val oneAtATime = Mutex()
    }
}

/** The card under the order's items; nothing without a question to ask or an answer to show. */
@Composable
internal fun OrderFeedbackCard(questions: List<OrderQuestion>, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxWidth().yardCard().padding(Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.l),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
            Text("How is it?", style = YardFonts.headline, color = Color.yard.ink, modifier = Modifier.semantics { heading() })
            Text("Only Yard sees this.", style = YardFonts.callout, color = Color.yard.ink2)
        }
        questions.forEachIndexed { i, question ->
            if (i > 0) YardDivider()
            OrderQuestionView(question, named = questions.size > 1)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OrderQuestionView(question: OrderQuestion, named: Boolean) {
    val item = question.item
    val given = item.answer
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
        if (named) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
                RemoteImage(
                    item.image?.src,
                    Modifier.size(width = 44.dp, height = 56.dp).clip(RoundedCornerShape(10.dp)),
                    maxPixelSize = 200,
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        item.title,
                        style = YardFonts.callout.copy(fontWeight = FontWeight.SemiBold),
                        color = Color.yard.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (item.variantLabel.isNotEmpty()) {
                        Text(item.variantLabel, style = YardFonts.caption, color = Color.yard.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        if (item.canAnswer) {
            FlowRow(
                Modifier.semantics { contentDescription = "How is ${item.title}?" },
                horizontalArrangement = Arrangement.spacedBy(Spacing.s),
                verticalArrangement = Arrangement.spacedBy(Spacing.s),
            ) {
                OrderAnswerChoice.entries.forEach { choice ->
                    Chip(choice.label, isSelected = question.answer == choice) { question.choose(choice) }
                }
            }
        } else if (given != null) {
            Text("You said: ${OrderAnswerChoice.of(given.answer)?.label.orEmpty()}", style = YardFonts.callout, color = Color.yard.ink)
        }

        if (question.saysThanks) {
            Row(
                Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
            ) {
                Icon(Icons.Outlined.Check, contentDescription = null, tint = Color.yard.ink3, modifier = Modifier.size(14.dp))
                Text("Saved. Thank you.", style = YardFonts.caption, color = Color.yard.ink3)
            }
        }

        if (given != null && item.canAnswer && question.isOpen) {
            Column(Modifier.padding(top = Spacing.xs), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
                Column(verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                    Text("What stood out? (optional)", style = YardFonts.captionEmphasis, color = Color.yard.ink2)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(Spacing.s), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                        OrderAnswerAbout.entries.forEach { chip ->
                            Chip(chip.label, isSelected = chip.wire in question.about) { question.toggle(chip) }
                        }
                    }
                }
                YardTextArea(
                    "Note (optional)",
                    question.note,
                    question::write,
                    limit = OrderQuestion.MAX_NOTE,
                    countFrom = OrderQuestion.COUNT_FROM,
                    minLines = 2,
                )
                YardButton(
                    "Save",
                    style = YardButtonStyle.Secondary,
                    size = YardButtonSize.Medium,
                    fullWidth = false,
                    isLoading = question.isSavingDetails,
                ) { question.saveDetails() }
            }
        } else if (given != null) {
            val added = question.added
            Column {
                if (added.isNotEmpty()) Text(added.joinToString("\n"), style = YardFonts.callout, color = Color.yard.ink2)
                if (item.canAnswer) {
                    // 48 dp to tap, with the words on the card's own edge.
                    Box(Modifier.pressableClick { question.open() }.defaultMinSize(48.dp, 48.dp), contentAlignment = Alignment.CenterStart) {
                        Text(
                            if (added.isEmpty()) "Say more" else "Edit",
                            style = YardFonts.callout.copy(fontWeight = FontWeight.SemiBold),
                            color = Color.yard.violet,
                        )
                    }
                }
            }
        }

        question.error?.let {
            Text(it, style = YardFonts.caption, color = Color.yard.danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        }
    }
}

/** Fixtures for previews and pictures. */
internal object OrderFeedbackPreviewData {
    private fun item(id: String, title: String, variant: String, answer: OrderAnswer? = null, canAnswer: Boolean = true) =
        OrderFeedbackItem(id, "p_$id", title, variant, OrderLineImage("/media/missing.svg"), answer, canAnswer, "2027-01-22T17:00:00.000Z")

    val asked = item("l1", "Boxy tee", "Size M")
    val answered = item("l1", "Boxy tee", "Size M", OrderAnswer("love"))
    val saidMore = item("l2", "Cargo pant", "Size 32", OrderAnswer("okay", listOf("quality", "photos"), "The waist runs a little big."))
    val closed = item("l3", "Bucket hat", "One size", OrderAnswer("love"), canAnswer = false)

    fun question(item: OrderFeedbackItem, open: Boolean = false): OrderQuestion =
        OrderQuestion(item, CoroutineScope(Job())) { item }.apply { if (open) open() }
}

@Composable
private fun OrderFeedbackPreviews() {
    val data = OrderFeedbackPreviewData
    Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.l)) {
        OrderFeedbackCard(listOf(data.question(data.asked)))
        OrderFeedbackCard(listOf(data.question(data.answered, open = true), data.question(data.saidMore), data.question(data.closed)))
    }
}

@Preview(name = "How is it?: dark", heightDp = 1000)
@Composable
private fun OrderFeedbackDarkPreview() = YardPreview(darkTheme = true) { OrderFeedbackPreviews() }

@Preview(name = "How is it?: light", heightDp = 1000)
@Composable
private fun OrderFeedbackLightPreview() = YardPreview(darkTheme = false) { OrderFeedbackPreviews() }
