package space.yardstore.app.features.admin

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.outlined.FactCheck
import androidx.compose.material.icons.outlined.ManageAccounts
import androidx.compose.material.icons.outlined.SupportAgent
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.YardDate
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.BrandLogo
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.SegmentedPill
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.inbox.InboxMessage
import space.yardstore.app.features.studio.StudioBrandMark
import space.yardstore.app.features.studio.StudioPill
import space.yardstore.app.features.studio.StudioPillStyle
import space.yardstore.app.features.studio.StudioTextField
import space.yardstore.app.features.studio.StudioThread
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException

// Brand review, Support and Users.

// region Brand review

/** One application as the queue shows it (from the application's own data; pure, unit-tested). */
data class AdminApplicationRow(val id: String, val brandName: String, val handle: String, val place: String, val submittedAt: String?, val risky: Boolean, val logoSrc: String?, val waiting: Boolean) {
    companion object {
        private fun JsonObject.str(vararg path: String): String? {
            var o: JsonObject = this
            path.dropLast(1).forEach { k -> o = (o[k] as? JsonObject) ?: return null }
            return runCatching { o[path.last()]?.jsonPrimitive?.contentOrNull }.getOrNull()?.trim()?.ifEmpty { null }
        }

        fun of(a: AdminOnboardings.Application) = AdminApplicationRow(
            id = a.id,
            brandName = a.data.str("brand", "name") ?: "Brand application",
            handle = a.data.str("brand", "handle").orEmpty(),
            place = listOfNotNull(a.data.str("business", "city"), a.data.str("business", "country")).joinToString(", "),
            submittedAt = a.submittedAt ?: a.updatedAt,
            risky = a.risk?.level == "high",
            logoSrc = a.brandLogoSrc,
            waiting = a.status == "submitted",
        )
    }
}

class AdminReviewModel(private val store: AdminStore?, preview: List<AdminOnboardings.Application>? = null) : ViewModel() {
    var items by mutableStateOf(preview?.filter { it.status == "submitted" })
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf<String?>(null)
        private set

    suspend fun load() {
        val store = store ?: return
        try {
            items = store.onboardings().onboardings.filter { it.status == "submitted" }
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }

    /** Approve (the brand becomes verified), or ask for changes (reject with a note the applicant reads). */
    suspend fun decide(id: String, approve: Boolean, note: String): String? {
        val store = store ?: return null
        if (!approve && note.trim().length < 3) return "Tell them what to change."
        busy = id + approve
        return try {
            store.reviewOnboarding(id, approve, note)
            load()
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            adminMessage(e)
        } finally {
            busy = null
        }
    }
}

@Composable
fun AdminBrandReviewView() {
    val admin = LocalAdminStore.current
    val model: AdminReviewModel = viewModel(key = adminModelKey("admin-review", admin)) { AdminReviewModel(admin) }
    LaunchedEffect(model) { model.load() }
    AdminBrandReviewScreen(model)
}

@Composable
internal fun AdminBrandReviewScreen(model: AdminReviewModel) {
    AdminScreen("Brand review") {
        val list = model.items
        when {
            list == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            list == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) { repeat(3) { Skeleton(Modifier.fillMaxWidth().height(110.dp)) } }
            list.isEmpty() -> EmptyState("No brands waiting", Modifier.weight(1f), message = "New applications from Studio and the app land here.", icon = Icons.Outlined.FactCheck)
            else -> LazyColumn(Modifier.weight(1f).adminNavigationBarsPadding().imePadding(), contentPadding = adminListPadding(), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                items(list, key = { it.id }) { a -> ApplicationCard(model, AdminApplicationRow.of(a)) }
            }
        }
    }
}

@Composable
private fun ApplicationCard(model: AdminReviewModel, row: AdminApplicationRow) {
    val haptics = rememberYardHaptics()
    val toast = LocalToastCenter.current
    val scope = rememberCoroutineScope()
    var asking by rememberSaveable(row.id) { mutableStateOf(false) }
    var note by rememberSaveable(row.id) { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    fun decide(approve: Boolean) {
        haptics.click()
        scope.launch {
            val p = model.decide(row.id, approve, note)
            if (p == null) {
                haptics.success()
                toast.show(if (approve) "${row.brandName} approved" else "Sent back to ${row.brandName}", Toast.Style.Success)
            } else {
                haptics.reject()
                problem = p
            }
        }
    }
    AdminCard(null) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            StudioBrandMark(row.brandName, row.brandName.take(2).uppercase(), row.logoSrc, size = 44.dp)
            Column(Modifier.weight(1f)) {
                Text(row.brandName, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(row.handle.ifEmpty { null }?.let { "@$it" }, row.place.ifEmpty { null }, Formatters.relative(row.submittedAt).ifBlank { null }).joinToString(" · "), style = YardFonts.caption, color = Color.yard.ink3, maxLines = 2)
            }
            if (row.risky) StudioPill("Risky", StudioPillStyle.Danger)
        }
        if (asking) {
            StudioTextField(note, { note = it.take(1000); problem = null }, "What should they change?", label = "Changes to ask for", singleLine = false, error = problem)
            Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                YardButton("Not now", style = YardButtonStyle.Secondary, size = YardButtonSize.Medium, modifier = Modifier.weight(1f)) { haptics.click(); asking = false }
                YardButton("Send back", size = YardButtonSize.Medium, isLoading = model.busy == row.id + false, modifier = Modifier.weight(1f)) { decide(false) }
            }
        } else {
            problem?.let { Text(it, style = YardFonts.callout, color = Color.yard.danger) }
            Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
                YardButton("Send back", style = YardButtonStyle.Secondary, size = YardButtonSize.Medium, modifier = Modifier.weight(1f)) { haptics.click(); asking = true }
                YardButton("Approve", size = YardButtonSize.Medium, isLoading = model.busy == row.id + true, modifier = Modifier.weight(1f)) { decide(true) }
            }
        }
    }
}

// endregion

// region Support

class AdminSupportModel(private val store: AdminStore?, preview: SupportList? = null) : ViewModel() {
    var filter by mutableStateOf("open")
    var list by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun pick(f: String) {
        if (f == filter) return
        filter = f
        list = null
        viewModelScope.launch { load() }
    }

    suspend fun load() {
        val store = store ?: return
        try {
            list = store.supportCases(filter)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }
}

@Composable
fun AdminSupportView() {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val model: AdminSupportModel = viewModel(key = adminModelKey("admin-support", admin)) { AdminSupportModel(admin) }
    val depth = nav.depthHere()
    LaunchedEffect(model, depth) { model.load() }
    AdminSupportScreen(model)
}

@Composable
internal fun AdminSupportScreen(model: AdminSupportModel) {
    val nav = LocalAdminNav.current
    val haptics = rememberYardHaptics()
    AdminScreen("Support") {
        SegmentedPill(model.filter, listOf("open", "resolved"), { model.pick(it) }, Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.s)) {
            if (it == "open") "Open" else "Closed"
        }
        val l = model.list
        when {
            l == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            l == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) { repeat(4) { Skeleton(Modifier.fillMaxWidth().height(64.dp)) } }
            l.items.isEmpty() -> EmptyState(if (model.filter == "open") "No open tickets" else "Nothing closed yet", Modifier.weight(1f), message = "Shoppers and brands write to Yard Support from the app and Studio.", icon = Icons.Outlined.SupportAgent)
            else -> LazyColumn(Modifier.weight(1f).adminNavigationBarsPadding(), contentPadding = adminListPadding(), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                items(l.items, key = { it.id }) { c ->
                    val unread = c.unread > 0
                    Row(
                        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card)
                            .pressableClick(onClickLabel = c.party.name) { haptics.click(); nav.push(AdminRoute.SupportThread(c.id)) }
                            .padding(Spacing.m),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                    ) {
                        if (c.party.kind == "brand") {
                            BrandLogo(c.party.name, null, size = 44.dp, contentDescription = null)
                        } else {
                            Box(Modifier.size(44.dp).background(Color.yard.surface2, CircleShape), contentAlignment = Alignment.Center) {
                                Text(c.party.name.take(1).uppercase(), style = YardFonts.headline, color = Color.yard.ink)
                            }
                        }
                        Column(Modifier.weight(1f)) {
                            Text(c.party.name.ifBlank { "Unknown" }, style = if (unread) YardFonts.headline else YardFonts.body, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                listOfNotNull(if (c.party.kind == "brand") "Brand" else "Shopper", c.lastMessage?.preview).joinToString(" · "),
                                style = YardFonts.caption,
                                color = if (unread) Color.yard.ink else Color.yard.ink3,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(Formatters.relative(c.lastMessage?.at ?: c.createdAt), style = YardFonts.micro, color = Color.yard.ink3)
                            if (unread) Box(Modifier.padding(top = 4.dp).size(10.dp).background(Color.yard.acid, CircleShape).border(1.dp, Color.yard.line, CircleShape))
                        }
                    }
                }
            }
        }
    }
}

/** One Yard Support conversation as Yard sees it: read, reply (text), close or reopen. */
@Composable
fun AdminSupportThreadView(id: String) {
    val admin = LocalAdminStore.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    var case by remember { mutableStateOf<SupportCase?>(null) }
    var thread by remember { mutableStateOf<StudioThread?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var closing by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()

    suspend fun load() {
        try {
            case = admin.supportCase(id)
            thread = admin.supportThread(id)
            error = null
            val last = thread?.messages?.maxOfOrNull { it.seq } ?: 0
            if (last > 0) runCatching { admin.supportRead(id, last) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        } finally {
            loaded = true
        }
    }
    LaunchedEffect(id) {
        load()
        // Light polling while the thread is open (Studio's thread does the same).
        while (true) {
            delay(15_000)
            load()
        }
    }
    val messages = thread?.messages.orEmpty().sortedBy { it.seq }
    LaunchedEffect(messages.size) { if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex) }
    val c = case

    AdminScreen(c?.party?.name?.ifBlank { null } ?: "Support") {
        if (c != null) {
            Row(Modifier.fillMaxWidth().padding(horizontal = Spacing.gutter, vertical = Spacing.xs), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    listOfNotNull(if (c.party.kind == "brand") "Brand" else "Shopper", c.party.email ?: c.party.handle?.let { "@$it" }, c.assignee?.let { "with ${it.name}" }).joinToString(" · "),
                    style = YardFonts.caption,
                    color = Color.yard.ink3,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val resolved = c.status == "resolved"
                Text(
                    if (resolved) "Reopen" else "Close",
                    style = YardFonts.callout.copy(fontWeight = FontWeight.SemiBold),
                    color = Color.yard.ink2,
                    modifier = Modifier.pressableClick(enabled = !closing, onClickLabel = if (resolved) "Reopen" else "Close") {
                        haptics.click()
                        closing = true
                        scope.launch {
                            try {
                                case = admin.setSupportStatus(id, resolved = !resolved)
                                haptics.success()
                                toast.show(if (resolved) "Reopened" else "Closed", Toast.Style.Success)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                haptics.reject()
                                toast.show(adminMessage(e), Toast.Style.Error)
                            } finally {
                                closing = false
                            }
                        }
                    }.padding(Spacing.xs),
                )
            }
        }
        Box(Modifier.weight(1f)) {
            when {
                !loaded -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) { repeat(3) { Skeleton(Modifier.fillMaxWidth(0.7f).height(44.dp)) } }
                thread == null && error != null -> EmptyState.Error(error.orEmpty(), Modifier.fillMaxSize()) { load() }
                messages.isEmpty() -> EmptyState("No messages", Modifier.fillMaxSize(), icon = Icons.Outlined.SupportAgent)
                else -> LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                    items(messages, key = { it.id }) { m -> SupportBubble(m) }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().imePadding().navigationBarsPadding().padding(Spacing.s),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(Spacing.s),
        ) {
            Box(Modifier.weight(1f).background(Color.yard.surface2, YardShapes.card).padding(horizontal = 16.dp, vertical = 12.dp)) {
                if (draft.isEmpty()) Text("Reply as Yard Support…", style = YardFonts.body, color = Color.yard.ink3)
                BasicTextField(
                    draft,
                    { draft = it.take(2000) },
                    textStyle = YardFonts.body.copy(color = Color.yard.ink),
                    cursorBrush = SolidColor(Color.yard.ink),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Default),
                    maxLines = 5,
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Reply" },
                )
            }
            Box(
                Modifier.size(48.dp).background(if (draft.isBlank()) Color.yard.surface2 else Color.yard.acid, CircleShape)
                    .pressableClick(enabled = draft.isNotBlank() && !sending, onClickLabel = "Send") {
                        val text = draft.trim()
                        haptics.click()
                        sending = true
                        scope.launch {
                            try {
                                admin.supportReply(id, text, UUID.randomUUID().toString())
                                draft = ""
                                haptics.confirm()
                                load()
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                haptics.reject()
                                toast.show(adminMessage(e), Toast.Style.Error)
                            } finally {
                                sending = false
                            }
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                if (sending) {
                    CircularProgressIndicator(color = Color.yard.onAcid, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                } else {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, tint = if (draft.isBlank()) Color.yard.ink3 else Color.yard.onAcid)
                }
            }
        }
    }
}

@Composable
private fun SupportBubble(m: InboxMessage) {
    // Yard's own replies are side "support"; the shopper is "customer", a brand "brand".
    val mine = m.side == "support"
    if (m.isSystem) {
        Text(m.body.orEmpty(), style = YardFonts.caption, color = Color.yard.ink3, modifier = Modifier.fillMaxWidth().padding(vertical = Spacing.xs))
        return
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
        Column(
            Modifier.widthIn(max = 300.dp).background(if (mine) Color.yard.acid else Color.yard.surface2, YardShapes.card).padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(Spacing.xs),
        ) {
            val body = if (m.isRemoved) "This message was removed." else m.body ?: m.order?.reference?.let { "Order $it" } ?: if (m.attachments.isNotEmpty()) "Photo" else null
            if (!body.isNullOrBlank()) Text(body, style = YardFonts.body, color = if (mine) Color.yard.onAcid else Color.yard.ink)
            Text(Formatters.relative(m.createdAt), style = YardFonts.micro, color = if (mine) Color.yard.onAcid.copy(alpha = 0.6f) else Color.yard.ink3)
        }
    }
}

// endregion

// region Users

class AdminUsersModel(private val store: AdminStore?, preview: List<AdminUser>? = null) : ViewModel() {
    var query by mutableStateOf("")
    var items by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var searching by mutableStateOf(false)
        private set

    suspend fun search() {
        val store = store ?: return
        val q = query.trim()
        if (q.length < 2) { items = null; return }
        searching = true
        try {
            items = store.users(q).items
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        } finally {
            searching = false
        }
    }
}

@Composable
fun AdminUsersView() {
    val admin = LocalAdminStore.current
    val model: AdminUsersModel = viewModel(key = adminModelKey("admin-users", admin)) { AdminUsersModel(admin) }
    LaunchedEffect(model.query) { delay(350); model.search() }
    AdminUsersScreen(model)
}

@Composable
internal fun AdminUsersScreen(model: AdminUsersModel) {
    val nav = LocalAdminNav.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    AdminScreen("Users") {
        StudioTextField(
            model.query,
            { model.query = it.take(120) },
            "Name or email",
            label = "Search users",
            modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.s),
            capitalization = KeyboardCapitalization.None,
            keyboardType = KeyboardType.Email,
            imeAction = ImeAction.Search,
            onImeAction = { scope.launch { model.search() } },
        )
        val list = model.items
        when {
            model.query.trim().length < 2 -> EmptyState("Find an account", Modifier.weight(1f), message = "Search by name or email to see how they sign in, or send a password reset email.", icon = Icons.Outlined.ManageAccounts)
            list == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.search() }
            list == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.s)) { repeat(3) { Skeleton(Modifier.fillMaxWidth().height(64.dp)) } }
            list.isEmpty() -> EmptyState("No one matches", Modifier.weight(1f), message = "Try part of their email.", icon = Icons.Outlined.ManageAccounts)
            else -> LazyColumn(Modifier.weight(1f).adminNavigationBarsPadding().imePadding(), contentPadding = adminListPadding(), verticalArrangement = Arrangement.spacedBy(Spacing.s)) {
                items(list, key = { it.id }) { u ->
                    Row(
                        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card)
                            .pressableClick(onClickLabel = u.name.ifBlank { u.email }) { haptics.click(); nav.push(AdminRoute.User(u.id)) }
                            .padding(Spacing.m),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(u.name.ifBlank { u.email }, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(u.email, style = YardFonts.caption, color = Color.yard.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        when {
                            u.adminRole != null -> StudioPill("Admin", StudioPillStyle.Violet)
                            u.status != "active" -> StudioPill(u.status.replaceFirstChar { it.uppercase() }, StudioPillStyle.Danger)
                        }
                    }
                }
            }
        }
    }
}

class AdminUserModel(private val store: AdminStore?, val id: String, preview: SignInHelp? = null) : ViewModel() {
    var help by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var sending by mutableStateOf(false)
        private set
    private var key: String? = null

    suspend fun load() {
        val store = store ?: return
        try {
            help = store.signInHelp(id)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }

    /** Emails the same reset link Forgot password sends; returns the success line, or throws. */
    suspend fun sendReset(): PasswordResetResult {
        val store = store ?: throw IllegalStateException()
        val k = key ?: AdminRules.idempotencyKey().also { key = it }
        sending = true
        try {
            val r = store.sendPasswordReset(id, k)
            help = r.help
            key = null
            return r
        } finally {
            sending = false
        }
    }
}

@Composable
fun AdminUserView(id: String) {
    val admin = LocalAdminStore.current
    val model: AdminUserModel = viewModel(key = adminModelKey("admin-user-$id", admin)) { AdminUserModel(admin, id) }
    LaunchedEffect(model) { model.load() }
    AdminUserScreen(model)
}

@Composable
internal fun AdminUserScreen(model: AdminUserModel) {
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    AdminScreen(model.help?.name?.ifBlank { null } ?: "Account") {
        val h = model.help
        when {
            h == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            h == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Skeleton(Modifier.fillMaxWidth().height(90.dp))
                Skeleton(Modifier.fillMaxWidth().height(200.dp))
            }
            else -> AdminForm(Modifier.weight(1f)) {
                val tone = when (h.summary.tone) { "danger" -> Color.yard.danger; "warn" -> Color.yard.acid; else -> Color.yard.success }
                Row(
                    Modifier.fillMaxWidth().background(tone.copy(alpha = 0.12f), YardShapes.card).padding(Spacing.l),
                    horizontalArrangement = Arrangement.spacedBy(Spacing.m),
                ) {
                    Box(Modifier.padding(top = 6.dp).size(10.dp).background(tone, CircleShape))
                    Text(h.summary.text.ifBlank { "No sign-in problems found." }, style = YardFonts.body, color = Color.yard.ink)
                }
                AdminCard("How ${h.name.ifBlank { "they" }} sign${if (h.name.isBlank()) "" else "s"} in") {
                    Fact("Email", h.email + if (h.emailVerified) " (verified)" else " (not verified)")
                    Fact("Password", if (h.password.set) "Set${h.password.updatedAt?.let { ", changed ${Formatters.relative(it)}" } ?: ""}" else "None")
                    Fact("Other sign-in", h.providers.joinToString { it.label }.ifEmpty { "None" })
                    Fact("Last sign-in", h.lastSignInAt?.let { Formatters.relative(it) } ?: "Never")
                    h.lockedUntil?.let { Fact("Locked", "Until ${YardDate.parse(it)?.let { d -> Formatters.dateTime(d) } ?: it}") }
                    h.bounced?.let { Fact("Email bounced", it.reason) }
                }
                if (h.canSend.ok) {
                    Text("Emails the same link Forgot password sends. It works for ${h.ttlMinutes / 60} hours; older unused links stop working.", style = YardFonts.caption, color = Color.yard.ink3)
                    YardButton("Send password reset email", style = YardButtonStyle.Secondary, isLoading = model.sending) {
                        haptics.click()
                        scope.launch {
                            try {
                                val r = model.sendReset()
                                haptics.success()
                                toast.show("Reset email sent to ${r.sent.to}", Toast.Style.Success)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                haptics.reject()
                                toast.show(adminMessage(e), Toast.Style.Error)
                            }
                        }
                    }
                } else {
                    h.canSend.reason?.let { Text(it, style = YardFonts.callout, color = Color.yard.ink3) }
                }
            }
        }
    }
}

@Composable
private fun Fact(title: String, value: String) {
    Row {
        Text(title, style = YardFonts.callout, color = Color.yard.ink2, modifier = Modifier.weight(0.4f))
        Text(value, style = YardFonts.callout, color = Color.yard.ink, modifier = Modifier.weight(0.6f))
    }
}

// endregion
