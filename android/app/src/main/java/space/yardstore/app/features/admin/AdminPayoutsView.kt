package space.yardstore.app.features.admin

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.YardDate
import space.yardstore.app.designsystem.Motion
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.monospacedDigits
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.components.EmptyState
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.SegmentedPill
import space.yardstore.app.designsystem.components.Skeleton
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.components.pressableClick
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.StudioPill
import space.yardstore.app.features.studio.StudioPillStyle
import space.yardstore.app.features.studio.StudioTextField
import space.yardstore.app.features.studio.studioMoney
import kotlin.coroutines.cancellation.CancellationException

/**
 * Admin › Finance › Payouts, as the website has it: a payout needs two approvals from two
 * different admins, or is rejected with a reason (the held amount returns to the brand's
 * available balance). Approving records an approval; it sends no money (Yard's batch run does,
 * on the website). Pure rules, unit-tested.
 */
object AdminPayoutRules {
    enum class Filter(val title: String, val statuses: List<String>) {
        Waiting("Waiting", listOf("requested", "awaiting_second_approval")),
        Approved("Approved", listOf("approved", "sending", "processing")),
        All("All", emptyList()),
    }

    fun statusLabel(s: String): String = when (s) {
        "requested" -> "Awaiting first approval"
        "awaiting_second_approval" -> "Awaiting second approval"
        "approved" -> "Approved"
        "sending" -> "Sending"
        "processing" -> "Processing"
        "paid" -> "Paid"
        "failed" -> "Failed"
        "rejected" -> "Rejected"
        "cancelled" -> "Cancelled"
        else -> s.replace('_', ' ').replaceFirstChar { it.uppercase() }
    }

    fun statusStyle(s: String): StudioPillStyle = when (s) {
        "requested", "awaiting_second_approval" -> StudioPillStyle.Acid
        "approved", "sending", "processing" -> StudioPillStyle.Violet
        "paid" -> StudioPillStyle.Success
        "failed", "rejected" -> StudioPillStyle.Danger
        else -> StudioPillStyle.Neutral
    }

    fun canApprove(p: AdminPayout): Boolean = p.status == "requested" || p.status == "awaiting_second_approval"
    fun canReject(p: AdminPayout): Boolean = p.status in setOf("requested", "awaiting_second_approval", "approved")
    /** The second approval must come from a different admin. */
    fun approvedBy(p: AdminPayout, adminId: String?): Boolean = adminId != null && p.approvals.any { it.adminId == adminId }
}

class AdminPayoutsModel(private val store: AdminStore?, preview: List<AdminPayout>? = null) : ViewModel() {
    var filter by mutableStateOf(AdminPayoutRules.Filter.Waiting)
    var items by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun pick(f: AdminPayoutRules.Filter) {
        if (f == filter) return
        filter = f
        items = null
        viewModelScope.launch { load() }
    }

    suspend fun load() {
        val store = store ?: return
        try {
            items = store.payouts(filter.statuses).payouts
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }
}

@Composable
fun AdminPayoutsView() {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val model: AdminPayoutsModel = viewModel(key = adminModelKey("admin-payouts", admin)) { AdminPayoutsModel(admin) }
    val depth = nav.stack.size
    LaunchedEffect(model, depth) { model.load() }
    AdminPayoutsScreen(model)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdminPayoutsScreen(model: AdminPayoutsModel) {
    val nav = LocalAdminNav.current
    val haptics = rememberYardHaptics()
    var refreshing by remember { mutableStateOf(false) }
    AdminScreen("Payouts") {
        SegmentedPill(model.filter, AdminPayoutRules.Filter.entries, { model.pick(it) }, Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.s)) { it.title }
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                refreshing = true
                haptics.tick()
                model.viewModelScope.launch { model.load(); refreshing = false }
            },
            modifier = Modifier.weight(1f),
        ) {
            val list = model.items
            AnimatedContent(model.filter to (list != null), transitionSpec = { fadeIn(Motion.crossfade()) togetherWith fadeOut(Motion.crossfade()) }, label = "payouts") { (_, loaded) ->
                when {
                    !loaded && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.fillMaxSize()) { model.load() }
                    !loaded -> Column(Modifier.fillMaxSize().padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) { repeat(4) { Skeleton(Modifier.fillMaxWidth().height(88.dp)) } }
                    list.isNullOrEmpty() -> EmptyState(
                        if (model.filter == AdminPayoutRules.Filter.Waiting) "No payouts waiting" else "No payouts here",
                        Modifier.fillMaxSize(),
                        message = "New requests from approved brands appear here.",
                        icon = Icons.Outlined.AccountBalanceWallet,
                    )
                    else -> LazyColumn(Modifier.fillMaxSize().navigationBarsPadding(), contentPadding = PaddingValues(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                        items(list, key = { it.id }) { p -> PayoutRow(p) { nav.push(AdminRoute.Payout(p.id)) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun PayoutRow(p: AdminPayout, onClick: () -> Unit) {
    val haptics = rememberYardHaptics()
    Column(
        Modifier.fillMaxWidth().background(Color.yard.surface, YardShapes.card)
            .pressableClick(onClickLabel = "Payout for ${p.brandName ?: p.brandId}") { haptics.click(); onClick() }
            .padding(Spacing.l),
        verticalArrangement = Arrangement.spacedBy(Spacing.s),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(p.brandName ?: p.brandId, style = YardFonts.headline, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text(studioMoney(p.amountMinor, p.currency), style = YardFonts.bodyEmphasis.monospacedDigits(), color = Color.yard.ink)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                listOfNotNull(Formatters.relative(p.requestedAt).ifBlank { null }, p.approvals.firstOrNull { it.step == 1 }?.let { "1st: ${it.adminName}" }).joinToString(" · "),
                style = YardFonts.caption,
                color = Color.yard.ink3,
                modifier = Modifier.weight(1f),
            )
            StudioPill(AdminPayoutRules.statusLabel(p.status), AdminPayoutRules.statusStyle(p.status))
        }
    }
}

// region Detail

class AdminPayoutDetailModel(private val store: AdminStore?, val id: String, preview: AdminPayoutDetail? = null) : ViewModel() {
    var detail by mutableStateOf(preview)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf<String?>(null)
        private set
    var code by mutableStateOf<AdminCodeRequest?>(null)

    suspend fun load() {
        val store = store ?: return
        try {
            detail = store.payout(id)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = adminMessage(e)
        }
    }

    /** Runs [work]; a re-confirm answer opens the code sheet (then retries). "" = waiting on the code. */
    private suspend fun run(label: String, reason: String, work: suspend () -> Unit): String? {
        busy = label
        try {
            work()
            load()
            return null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (adminNeedsCode(e)) {
                code = AdminCodeRequest(reason) { work(); load() }
                return ""
            }
            // The payout moved on (another admin decided it): show its current state.
            if (e is space.yardstore.app.core.networking.APIError && (e.status == 409 || e.status == 422)) load()
            return adminMessage(e)
        } finally {
            busy = null
        }
    }

    suspend fun approve(note: String): String? = run("approve", "Payout decisions need your authenticator code.") { store?.approvePayout(id, note) }

    suspend fun reject(reason: String): String? {
        if (reason.trim().length < 3) return "Say why, in a few words."
        return run("reject", "Payout decisions need your authenticator code.") { store?.rejectPayout(id, reason) }
    }
}

@Composable
fun AdminPayoutDetailView(id: String) {
    val admin = LocalAdminStore.current
    val model: AdminPayoutDetailModel = viewModel(key = adminModelKey("admin-payout-$id", admin)) { AdminPayoutDetailModel(admin, id) }
    LaunchedEffect(model) { model.load() }
    AdminPayoutDetailScreen(model)
}

private val payoutKinds = mapOf("approve" to "Approval recorded", "reject" to "Payout rejected")

@Composable
internal fun AdminPayoutDetailScreen(model: AdminPayoutDetailModel) {
    val admin = LocalAdminStore.current
    val toast = LocalToastCenter.current
    AdminScreen("Payout") {
        val d = model.detail
        when {
            d == null && model.error != null -> EmptyState.Error(model.error.orEmpty(), Modifier.weight(1f)) { model.load() }
            d == null -> Column(Modifier.padding(Spacing.gutter), verticalArrangement = Arrangement.spacedBy(Spacing.m)) {
                Skeleton(Modifier.fillMaxWidth().height(150.dp))
                Skeleton(Modifier.fillMaxWidth().height(180.dp))
            }
            else -> AdminForm(Modifier.weight(1f)) {
                val p = d.payout
                AdminCard(null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(p.brandName ?: p.brandId, style = YardFonts.headline, color = Color.yard.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        StudioPill(AdminPayoutRules.statusLabel(p.status), AdminPayoutRules.statusStyle(p.status))
                    }
                    Text(studioMoney(p.amountMinor, p.currency), style = YardFonts.number(34.sp), color = Color.yard.ink)
                    Text("Requested ${YardDate.parse(p.requestedAt)?.let { Formatters.dateTime(it) } ?: p.requestedAt}", style = YardFonts.caption, color = Color.yard.ink3)
                    p.rejectReason?.let { Text("Rejection reason: $it", style = YardFonts.callout, color = Color.yard.danger) }
                    p.lastError?.let { Text("Provider note: $it", style = YardFonts.callout, color = Color.yard.danger) }
                }
                AdminCard("Approvals") {
                    if (p.approvals.isEmpty()) Text("No approvals recorded yet. Each payout needs two, from two different admins.", style = YardFonts.callout, color = Color.yard.ink3)
                    p.approvals.sortedBy { it.step }.forEach { a ->
                        Column {
                            Text("${if (a.step == 1) "First" else "Second"} approval by ${a.adminName}", style = YardFonts.body, color = Color.yard.ink)
                            Text(listOfNotNull(Formatters.relative(a.at), a.note).joinToString(" · "), style = YardFonts.caption, color = Color.yard.ink3)
                        }
                    }
                }
                // The brand's recent ledger lines (sales, fees, refunds), as the website lists them.
                val lines = d.entries.take(20)
                if (lines.isNotEmpty()) {
                    AdminCard("Orders and ledger") {
                        lines.forEach { e ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(e.memo ?: e.kind.replace('_', ' ').replaceFirstChar { it.uppercase() }, style = YardFonts.callout, color = Color.yard.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(listOfNotNull(e.memo?.let { e.kind.replace('_', ' ').replaceFirstChar { c -> c.uppercase() } }, Formatters.relative(e.at)).joinToString(" · "), style = YardFonts.caption, color = Color.yard.ink3)
                                }
                                Text((if (e.signedMinor < 0) "−" else "+") + studioMoney(kotlin.math.abs(e.signedMinor), e.currency), style = YardFonts.callout.monospacedDigits(), color = if (e.signedMinor < 0) Color.yard.danger else Color.yard.ink2)
                            }
                        }
                    }
                }
                if (AdminPayoutRules.canApprove(p)) ApproveComposer(model, p, AdminPayoutRules.approvedBy(p, admin.profile?.id))
                if (AdminPayoutRules.canReject(p)) RejectComposer(model, p)
            }
        }
    }
    model.code?.let { request ->
        AdminCodeSheet(request) { ok ->
            model.code = null
            if (ok) toast.show("Saved", Toast.Style.Success)
        }
    }
}

/** "Approve" → the confirmation in place: amount and brand, an optional note, "Record approval". */
@Composable
private fun ApproveComposer(model: AdminPayoutDetailModel, p: AdminPayout, approvedByMe: Boolean) {
    val haptics = rememberYardHaptics()
    val toast = LocalToastCenter.current
    val scope = rememberCoroutineScope()
    var open by rememberSaveable { mutableStateOf(false) }
    var note by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    if (approvedByMe) {
        Text("You approved this payout. A different admin must give the second approval.", style = YardFonts.callout, color = Color.yard.ink3)
        return
    }
    if (!open) {
        YardButton("Approve") { haptics.click(); open = true }
        return
    }
    AdminCard("Record payout approval") {
        Text(
            "${studioMoney(p.amountMinor, p.currency)} for ${p.brandName ?: p.brandId}. " +
                if (p.status == "requested") "A second, different admin must approve before this payout can be batched." else "This is the second approval: the payout can then be batched and sent.",
            style = YardFonts.callout,
            color = Color.yard.ink2,
        )
        StudioTextField(note, { note = it.take(500); problem = null }, "Note (optional)", singleLine = false, error = problem)
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            YardButton("Not now", style = YardButtonStyle.Secondary, modifier = Modifier.weight(1f)) { haptics.click(); open = false }
            YardButton("Record approval", isLoading = model.busy == "approve", modifier = Modifier.weight(1f)) {
                haptics.click()
                scope.launch {
                    val r = model.approve(note)
                    when {
                        r == null -> { haptics.success(); open = false; toast.show(payoutKinds.getValue("approve"), Toast.Style.Success) }
                        r.isEmpty() -> Unit
                        else -> { haptics.reject(); problem = r }
                    }
                }
            }
        }
    }
}

@Composable
private fun RejectComposer(model: AdminPayoutDetailModel, p: AdminPayout) {
    val haptics = rememberYardHaptics()
    val toast = LocalToastCenter.current
    val scope = rememberCoroutineScope()
    var open by rememberSaveable { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    if (!open) {
        YardButton("Reject", style = YardButtonStyle.Destructive) { haptics.click(); open = true }
        return
    }
    AdminCard("Reject payout") {
        Text("${studioMoney(p.amountMinor, p.currency)} for ${p.brandName ?: p.brandId}. The held amount returns to the brand's available balance.", style = YardFonts.callout, color = Color.yard.ink2)
        StudioTextField(reason, { reason = it.take(500); problem = null }, "Reason", singleLine = false, error = problem)
        Row(horizontalArrangement = Arrangement.spacedBy(Spacing.s)) {
            YardButton("Keep it", style = YardButtonStyle.Secondary, modifier = Modifier.weight(1f)) { haptics.click(); open = false }
            YardButton("Reject payout", style = YardButtonStyle.Destructive, isLoading = model.busy == "reject", enabled = reason.trim().length >= 3, modifier = Modifier.weight(1f)) {
                haptics.click()
                scope.launch {
                    val r = model.reject(reason)
                    when {
                        r == null -> { haptics.success(); open = false; toast.show(payoutKinds.getValue("reject"), Toast.Style.Success) }
                        r.isEmpty() -> Unit
                        else -> { haptics.reject(); problem = r }
                    }
                }
            }
        }
    }
}

// endregion
