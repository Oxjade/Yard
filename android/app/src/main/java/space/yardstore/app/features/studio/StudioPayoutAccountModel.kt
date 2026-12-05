package space.yardstore.app.features.studio

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import space.yardstore.app.core.Formatters
import space.yardstore.app.core.models.YardDate
import space.yardstore.app.core.networking.APIError
import java.text.Normalizer
import java.time.Instant
import java.time.ZoneId
import kotlin.coroutines.cancellation.CancellationException

// Studio › Me › Payout account: pick the bank, type the 10-digit account number, the bank says
// whose account it is, save (docs/APP.md › Payout account). Endpoints:
//   GET  /api/studio/payouts/banks             → StudioPayoutBanks (lookup on/off, the banks)
//   POST /api/studio/payouts/account/lookup    → StudioPayoutLookup (the bank's name; rate limited)
//   PUT  /api/studio/payouts/account           → { account } (owner only; 403 reauth → confirm it's you, retry)

/** The two screens of the flow. */
enum class PayoutAccountStep(val index: Int) {
    Bank(0),
    Number(1);

    companion object {
        const val COUNT = 2
    }
}

/** The bank check for the bank + number on screen. */
sealed interface PayoutLookupState {
    data object Idle : PayoutLookupState
    data class Checking(val bankName: String) : PayoutLookupState
    data class Confirmed(val account: StudioPayoutLookup) : PayoutLookupState
    /** [canRetry]: a passing problem (the bank didn't answer, too many checks) → "Try again". */
    data class Failed(val message: String, val canRetry: Boolean) : PayoutLookupState
}

/** What a failed bank check means for the screen. */
sealed interface PayoutLookupFailure {
    val message: String

    /** 400: no such account at that bank (`fields.accountNumber`). Remembered for that bank + number. */
    data class NotFound(override val message: String) : PayoutLookupFailure

    /** 409 `conflict`: this deployment can't check accounts → the owner types the name instead. */
    data class Unavailable(override val message: String) : PayoutLookupFailure

    /** 429: too many checks. Automatic checks stop until the owner taps "Try again". */
    data class RateLimited(override val message: String) : PayoutLookupFailure

    /** 503 / no connection: try again. */
    data class Retry(override val message: String) : PayoutLookupFailure

    /** 403 (not the owner) and anything else: the server's message, as is. */
    data class Refused(override val message: String) : PayoutLookupFailure
}

/** Where a failed save's message goes. */
sealed interface PayoutSaveFailure {
    /** 403 `fields.reauth = "required"`: confirm it's you (password or sign-in provider), then save again. */
    data class Reauth(val methods: List<String>) : PayoutSaveFailure
    data class Number(val message: String) : PayoutSaveFailure
    data class Name(val message: String) : PayoutSaveFailure
    data class General(val message: String) : PayoutSaveFailure
}

/** The payout account flow's pure rules (unit-tested). */
object StudioPayoutAccountRules {
    /** Nigerian account numbers (NUBAN) have exactly 10 digits. */
    const val DIGITS = 10
    /** Wait this long after the 10th digit (or a bank change) before asking the bank. */
    const val DEBOUNCE_MS = 300L
    /** The typed name on the account (when Yard can't check accounts). */
    const val MIN_NAME = 2

    /** Typed or pasted text → digits only, at most [DIGITS] ("0123 456-789" → "0123456789"). */
    fun digits(input: String): String = input.filter { it in '0'..'9' }.take(DIGITS)

    fun isComplete(number: String): Boolean = number.length == DIGITS && number.all { it in '0'..'9' }

    /** The key a bank check is remembered by. */
    fun key(bankCode: String, number: String): String = "$bankCode:$number"

    /**
     * Ask the bank now? Only with checks on, a bank picked and all 10 digits; never for a bank +
     * number already answered ([answered]) or being checked ([inFlight]); never while automatic
     * checks are [paused] (after a 429). Each check counts against 10 per 10 minutes / 30 a day.
     */
    fun shouldLookUp(bankCode: String?, number: String, lookup: Boolean, answered: Set<String>, inFlight: String?, paused: Boolean = false): Boolean {
        if (!lookup || paused || bankCode.isNullOrBlank() || !isComplete(number)) return false
        val k = key(bankCode, number)
        return k !in answered && k != inFlight
    }

    fun lookupFailure(error: Throwable): PayoutLookupFailure {
        val e = error as? APIError ?: return PayoutLookupFailure.Retry(APIError.network(error).message)
        return when {
            e.status == 400 || e.code == "validation" ->
                PayoutLookupFailure.NotFound(e.fields["accountNumber"]?.ifBlank { null } ?: e.fields["bankCode"]?.ifBlank { null } ?: e.message)
            e.status == 409 || e.code == "conflict" -> PayoutLookupFailure.Unavailable(e.message)
            e.status == 429 || e.code == "rate_limited" -> PayoutLookupFailure.RateLimited(e.message)
            e.status == 0 || e.status >= 500 -> PayoutLookupFailure.Retry(e.message)
            else -> PayoutLookupFailure.Refused(e.message)
        }
    }

    fun saveFailure(error: Throwable): PayoutSaveFailure {
        StudioReauth.methods(error)?.let { return PayoutSaveFailure.Reauth(it) }
        val e = error as? APIError ?: return PayoutSaveFailure.General(APIError.network(error).message)
        if (e.status == 400 || e.code == "validation") {
            e.fields["accountNumber"]?.ifBlank { null }?.let { return PayoutSaveFailure.Number(it) }
            e.fields["accountName"]?.ifBlank { null }?.let { return PayoutSaveFailure.Name(it) }
            e.fields["bankCode"]?.ifBlank { null }?.let { return PayoutSaveFailure.General(it) }
        }
        return PayoutSaveFailure.General(e.message)
    }

    /**
     * Save is on once the bank confirmed the name for exactly this bank + number, or — when Yard
     * can't check accounts — once the owner typed a name (2+ characters).
     */
    fun canSave(bank: StudioPayoutBank?, number: String, lookup: Boolean, state: PayoutLookupState, typedName: String): Boolean {
        if (bank == null || bank.code.isBlank() || !isComplete(number)) return false
        if (!lookup) return typedName.trim().length >= MIN_NAME
        val confirmed = (state as? PayoutLookupState.Confirmed)?.account ?: return false
        val sameBank = confirmed.bankCode.isBlank() || confirmed.bankCode == bank.code
        val sameNumber = confirmed.accountLast4.isBlank() || number.endsWith(confirmed.accountLast4)
        return sameBank && sameNumber && confirmed.accountName.isNotBlank()
    }

    /** The PUT body, or null when it can't be saved yet. The name is sent only when the owner typed it. */
    fun body(country: String, currency: String, bank: StudioPayoutBank?, number: String, lookup: Boolean, state: PayoutLookupState, typedName: String): StudioPayoutAccountBody? {
        if (bank == null || !canSave(bank, number, lookup, state, typedName)) return null
        return StudioPayoutAccountBody(
            country = country,
            currency = currency,
            bankCode = bank.code,
            bankName = bank.name,
            accountNumber = number,
            accountName = if (lookup) null else typedName.trim().take(100),
        )
    }

    /** "GTBank •••• 6789". */
    fun accountLine(bankName: String?, last4: String?): String =
        listOfNotNull(bankName?.trim()?.ifEmpty { null } ?: "Bank account", last4?.trim()?.ifEmpty { null }?.let { "•••• $it" }).joinToString(" ")

    /** The same line read aloud: "GTBank, account ending 6789". */
    fun spokenLine(bankName: String?, last4: String?): String =
        listOfNotNull(bankName?.trim()?.ifEmpty { null } ?: "Bank account", last4?.trim()?.ifEmpty { null }?.let { "account ending ${it.toCharArray().joinToString(" ")}" }).joinToString(", ")

    private val marks = Regex("\\p{M}+")
    private val nonWord = Regex("[^a-z0-9]+")

    private fun normalize(s: String): String =
        Normalizer.normalize(s, Normalizer.Form.NFD).replace(marks, "").lowercase().replace(nonWord, " ").trim()

    /** Banks whose name has every word of [query] (any case, any order), or whose code is [query]. */
    fun filter(banks: List<StudioPayoutBank>, query: String): List<StudioPayoutBank> {
        val words = normalize(query).split(' ').filter { it.isNotEmpty() }
        if (words.isEmpty()) return banks
        val code = query.trim()
        return banks.filter { b ->
            val name = normalize(b.name)
            b.code == code || words.all { w -> name.contains(w) || name.replace(" ", "").contains(w) }
        }
    }

    /** The bank's monogram for the list: "GTBank" → "GT", "Access Bank" → "AB". */
    fun monogram(name: String): String {
        val words = name.split(' ', '-', '/').map { w -> w.filter { it.isLetterOrDigit() } }.filter { it.isNotEmpty() }
        return when {
            words.isEmpty() -> "?"
            words.size == 1 -> words[0].take(2).uppercase()
            else -> words.take(2).joinToString("") { it.take(1) }.uppercase()
        }
    }

    /** Only the brand owner changes where payouts go (the server refuses everyone else too). */
    fun canEdit(role: String?): Boolean = role == "owner"

    /** While payout requests are paused after a change: "Payout requests pause for 24 hours after a change, until Thu 12 Nov, 18:00." */
    fun cooldownNote(cooldownUntil: String?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String? {
        val until = YardDate.parse(cooldownUntil) ?: return null
        if (!until.isAfter(now)) return null
        return "Payout requests pause for 24 hours after a change, until ${Formatters.dateTime(until, zone)}."
    }

    /** Sorted by name (the server sorts too), without rows that can't be saved. */
    fun cleaned(banks: List<StudioPayoutBank>): List<StudioPayoutBank> =
        banks.filter { it.code.isNotBlank() && it.name.isNotBlank() }.distinctBy { it.code }.sortedBy { it.name.lowercase() }
}

/**
 * The payout account flow. Bank checks run [StudioPayoutAccountRules.DEBOUNCE_MS] after the 10th
 * digit (or a bank change) on [scope] (the ViewModel's by default); a change cancels a check in
 * flight; a bank + number already answered is never asked again.
 */
class StudioPayoutAccountModel(
    private val store: StudioStore?,
    /** The account there now (Change), or null (Add). */
    val current: StudioPayoutAccount? = null,
    private val scope: CoroutineScope? = null,
    private val debounceMs: Long = StudioPayoutAccountRules.DEBOUNCE_MS,
) : ViewModel() {
    private val work: CoroutineScope get() = scope ?: viewModelScope

    var step by mutableStateOf(PayoutAccountStep.Bank)
        private set
    var movingBack by mutableStateOf(false)
        private set

    var banks by mutableStateOf<List<StudioPayoutBank>>(emptyList())
        private set
    var banksLoading by mutableStateOf(false)
        private set
    var banksError by mutableStateOf<String?>(null)
        private set
    var country by mutableStateOf("NG")
        private set
    var currency by mutableStateOf("NGN")
        private set
    /** Yard checks the account with the bank. False (the banks answer, or a 409 check) → the owner types the name. */
    var lookupEnabled by mutableStateOf(true)
        private set
    /** Why the name is typed after a 409 check (the server's words). */
    var lookupNote by mutableStateOf<String?>(null)
        private set

    var query by mutableStateOf("")
    var bank by mutableStateOf<StudioPayoutBank?>(null)
        private set
    var number by mutableStateOf("")
        private set
    var lookup by mutableStateOf<PayoutLookupState>(PayoutLookupState.Idle)
        private set
    var typedName by mutableStateOf("")
        private set
    var nameError by mutableStateOf<String?>(null)
        private set
    /** A save problem for the whole form (shown over the button). */
    var problem by mutableStateOf<String?>(null)
        private set
    var saving by mutableStateOf(false)
        private set
    var saved by mutableStateOf<StudioPayoutAccount?>(null)
        private set
    /** Save answered 403 reauth: the "Confirm it's you" sheet, then the save again. */
    var reauth by mutableStateOf<StudioReauthRequest?>(null)

    val filteredBanks: List<StudioPayoutBank> get() = StudioPayoutAccountRules.filter(banks, query)
    val canSave: Boolean get() = !saving && StudioPayoutAccountRules.canSave(bank, number, lookupEnabled, lookup, typedName)
    val progress: Float get() = (step.index + 1f) / PayoutAccountStep.COUNT

    /** Bank checks actually sent (tests: no check twice, none per keystroke). */
    var lookupsSent = 0
        private set

    private val answers = mutableMapOf<String, StudioPayoutLookup>()
    private val refusals = mutableMapOf<String, String>()
    private var lookupJob: Job? = null
    private var inFlightKey: String? = null
    private var lookupSeq = 0
    private var paused = false
    private var pausedMessage: String? = null

    suspend fun loadBanks() {
        val store = store ?: return
        if (banksLoading || banks.isNotEmpty()) return
        banksLoading = true
        banksError = null
        try {
            val r = store.payoutBanks()
            country = r.country.ifBlank { "NG" }
            currency = r.currency.ifBlank { "NGN" }
            lookupEnabled = r.lookup
            banks = StudioPayoutAccountRules.cleaned(r.banks)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            banksError = if (e is APIError && e.status == 403) {
                "Payout details are for the owner, admins and finance."
            } else {
                APIError.messageFor(APIError.network(e))
            }
        } finally {
            banksLoading = false
        }
    }

    fun choose(next: StudioPayoutBank) {
        val changed = bank?.code != next.code
        bank = next
        problem = null
        movingBack = false
        step = PayoutAccountStep.Number
        if (changed) reevaluate()
    }

    fun updateNumber(text: String) {
        val d = StudioPayoutAccountRules.digits(text)
        if (d == number) return
        number = d
        problem = null
        reevaluate()
    }

    fun updateName(text: String) {
        typedName = text.take(100)
        nameError = null
        problem = null
    }

    /** Back a screen; false on the first (close the flow). */
    fun back(): Boolean {
        if (step == PayoutAccountStep.Bank) return false
        movingBack = true
        problem = null
        step = PayoutAccountStep.Bank
        return true
    }

    /** "Try again" after a passing failure: check now (no wait); resumes automatic checks after a 429. */
    fun retryLookup() {
        paused = false
        pausedMessage = null
        val b = bank ?: return
        if (!lookupEnabled || !StudioPayoutAccountRules.isComplete(number)) return
        cancelLookup()
        start(b, number, delayMs = 0)
    }

    fun cancelLookup() {
        lookupJob?.cancel()
        lookupJob = null
        inFlightKey = null
        lookupSeq += 1
    }

    /** Joins the check in flight (tests). */
    internal suspend fun awaitLookup() {
        lookupJob?.join()
    }

    private fun isCurrent(k: String): Boolean = bank?.let { StudioPayoutAccountRules.key(it.code, number) } == k

    /** Bank or number changed: show what's known, or start a check (after the debounce). */
    private fun reevaluate() {
        val b = bank
        val n = number
        val k = b?.let { StudioPayoutAccountRules.key(it.code, n) }
        // The same check already running (the same bank picked again): let it finish.
        if (k != null && k == inFlightKey && lookupJob?.isActive == true) return
        cancelLookup()
        if (b == null || k == null || !lookupEnabled || !StudioPayoutAccountRules.isComplete(n)) {
            lookup = PayoutLookupState.Idle
            return
        }
        answers[k]?.let {
            lookup = PayoutLookupState.Confirmed(it)
            return
        }
        refusals[k]?.let {
            lookup = PayoutLookupState.Failed(it, canRetry = false)
            return
        }
        if (paused) {
            lookup = PayoutLookupState.Failed(pausedMessage ?: "Too many checks. Wait a few minutes, then try again.", canRetry = true)
            return
        }
        lookup = PayoutLookupState.Idle
        if (StudioPayoutAccountRules.shouldLookUp(b.code, n, lookupEnabled, answers.keys + refusals.keys, inFlightKey, paused)) {
            start(b, n, debounceMs)
        }
    }

    private fun start(b: StudioPayoutBank, n: String, delayMs: Long) {
        val store = store ?: return
        val k = StudioPayoutAccountRules.key(b.code, n)
        val seq = ++lookupSeq
        inFlightKey = k
        lookupJob = work.launch {
            try {
                if (delayMs > 0) delay(delayMs)
                lookup = PayoutLookupState.Checking(b.name)
                lookupsSent += 1
                val r = store.lookupPayoutAccount(b.code, n)
                answers[k] = r
                if (isCurrent(k)) lookup = PayoutLookupState.Confirmed(r)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is APIError && e.isCancelled) return@launch
                val failure = StudioPayoutAccountRules.lookupFailure(e)
                val current = isCurrent(k)
                when (failure) {
                    is PayoutLookupFailure.NotFound -> {
                        refusals[k] = failure.message
                        if (current) lookup = PayoutLookupState.Failed(failure.message, canRetry = false)
                    }
                    is PayoutLookupFailure.Unavailable -> {
                        lookupEnabled = false
                        lookupNote = failure.message
                        lookup = PayoutLookupState.Idle
                    }
                    is PayoutLookupFailure.RateLimited -> {
                        paused = true
                        pausedMessage = failure.message
                        if (current) lookup = PayoutLookupState.Failed(failure.message, canRetry = true)
                    }
                    is PayoutLookupFailure.Retry -> if (current) lookup = PayoutLookupState.Failed(failure.message, canRetry = true)
                    is PayoutLookupFailure.Refused -> if (current) lookup = PayoutLookupState.Failed(failure.message, canRetry = false)
                }
            } finally {
                if (lookupSeq == seq) inFlightKey = null
            }
        }
    }

    /**
     * PUT /api/studio/payouts/account. True when saved ([saved] set, Me and Payouts told to
     * reload). A re-confirmation request opens [reauth] (its retry saves the same body again).
     */
    suspend fun save(): Boolean {
        val store = store ?: return false
        val b = bank ?: return false
        val body = StudioPayoutAccountRules.body(country, currency, b, number, lookupEnabled, lookup, typedName) ?: return false
        val k = StudioPayoutAccountRules.key(b.code, number)
        saving = true
        problem = null
        nameError = null
        try {
            done(store.savePayoutAccount(body))
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is APIError && e.isCancelled) return false
            when (val failure = StudioPayoutAccountRules.saveFailure(e)) {
                is PayoutSaveFailure.Reauth -> reauth = StudioReauthRequest(
                    failure.methods,
                    "Payouts will go to ${StudioPayoutAccountRules.accountLine(b.name, number.takeLast(4))}.",
                ) { done(store.savePayoutAccount(body)) }
                is PayoutSaveFailure.Number -> {
                    answers.remove(k)
                    refusals[k] = failure.message
                    lookup = PayoutLookupState.Failed(failure.message, canRetry = false)
                }
                is PayoutSaveFailure.Name -> nameError = failure.message
                is PayoutSaveFailure.General -> problem = failure.message
            }
            return false
        } finally {
            saving = false
        }
    }

    private fun done(account: StudioPayoutAccount) {
        saved = account
        store?.payoutAccountSaved(account)
    }

    override fun onCleared() {
        cancelLookup()
        super.onCleared()
    }

    companion object {
        /** Previews and screenshots: a model in a given state, no network. */
        fun preview(
            step: PayoutAccountStep,
            banks: List<StudioPayoutBank>,
            bank: StudioPayoutBank? = null,
            number: String = "",
            lookup: PayoutLookupState = PayoutLookupState.Idle,
            lookupEnabled: Boolean = true,
            typedName: String = "",
            current: StudioPayoutAccount? = null,
            query: String = "",
        ): StudioPayoutAccountModel = StudioPayoutAccountModel(null, current).also { m ->
            m.banks = StudioPayoutAccountRules.cleaned(banks)
            m.bank = bank
            m.number = number
            m.lookup = lookup
            m.lookupEnabled = lookupEnabled
            m.typedName = typedName
            m.query = query
            m.step = step
        }
    }
}
