package space.yardstore.app.core.quality

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** What can go wrong. (`error` is the website's only.) */
@Serializable
enum class QualityKind {
    @SerialName("crash") Crash,
    @SerialName("failed") Failed,
    @SerialName("slow") Slow,
    @SerialName("frozen") Frozen,
    @SerialName("stuck") Stuck,
    @SerialName("photo") Photo,
}

/** One visit to one screen, or one problem on it: a line of `POST /api/quality`. */
sealed interface QualityReport

@Serializable
data class QualityVisit(
    /** The website's path for the screen ([sitePath]). */
    val path: String,
    /** From opening the screen until its content was there; null when unknown. */
    val ms: Int?,
    /** Whole seconds in front. */
    val seconds: Int,
    val bad: List<QualityKind> = emptyList(),
) : QualityReport

@Serializable
data class QualityProblem(
    val kind: QualityKind,
    val path: String,
    val code: String? = null,
    /** `GET /api/bag`: never the query. */
    val api: String? = null,
    /** The program's own words ([QualityWords.message]), for a crash only. */
    val message: String? = null,
    /** Yard's own code, for a crash and a freeze only. */
    val where: String? = null,
    val killed: Boolean = false,
) : QualityReport

/** The request bodies for a list of reports: at most [MAX_EACH] visits, [MAX_EACH] problems and [MAX_BYTES] each. */
object QualityBatches {
    const val MAX_EACH = 20
    const val MAX_BYTES = 8 * 1024

    // Nulls are written out, unlike in the app's other requests: every field is always there.
    private val json = Json { encodeDefaults = true }

    /** [app]: the version the reports are from (a crash can be an older one's). */
    fun bodies(app: String, reports: List<QualityReport>): List<String> {
        val bodies = mutableListOf<String>()
        val visits = mutableListOf<String>()
        val problems = mutableListOf<String>()
        fun body() = """{"app":${json.encodeToString(app)},"visits":[${visits.joinToString(",")}],"problems":[${problems.joinToString(",")}]}"""
        val empty = body().toByteArray().size
        var bytes = empty
        for (report in reports) {
            val (list, one) = when (report) {
                is QualityVisit -> visits to json.encodeToString(report)
                is QualityProblem -> problems to json.encodeToString(report)
            }
            val size = one.toByteArray().size + 1
            if (empty + size > MAX_BYTES) continue
            if (list.size == MAX_EACH || bytes + size > MAX_BYTES) {
                bodies += body()
                visits.clear()
                problems.clear()
                bytes = empty
            }
            list += one
            bytes += size
        }
        if (visits.isNotEmpty() || problems.isNotEmpty()) bodies += body()
        return bodies
    }
}
