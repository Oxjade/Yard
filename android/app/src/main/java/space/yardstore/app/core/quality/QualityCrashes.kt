package space.yardstore.app.core.quality

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.system.OsConstants
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import space.yardstore.app.BuildConfig

/** A problem that ended a run of the app, with the version it happened in. */
@Serializable
data class QualityEnding(val app: String, val problem: QualityProblem)

/** The screen in front in a run of the app, when it came there, and the version. */
data class LastScreen(val path: String, val app: String, val at: Long)

/**
 * What must outlive the app: a crash can't be sent by an app that is dying, so the next start tells it.
 * On disk are only the path of the screen in front with the app's version, and problems that ended the
 * app until they are sent. Android's own backups leave this folder out.
 */
class QualityCrashes internal constructor(
    private val folder: File,
    internal val app: String,
    /** How the run that last showed this screen ended, as Android tells it. */
    private val endOf: (LastScreen) -> QualityProblem?,
) {
    private val screenFile = File(folder, "screen")
    private val endingsFile = File(folder, "endings")
    private val crashed = AtomicBoolean()

    /** The screen in front now, or the last one that was. */
    @Volatile var screen: String? = null
    /** The person is looking at the app (its visit isn't sent yet). */
    @Volatile var isInFront = false

    /**
     * Hears about an uncaught error on any thread and always passes it on, so Android (and anything
     * else that listens) does what it would have done.
     */
    fun install() {
        val next = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                crashed(error)
            } catch (_: Throwable) {
                // Nothing here may stand in the way of the crash itself.
            } finally {
                next?.uncaughtException(thread, error)
            }
        }
    }

    internal fun crashed(error: Throwable) {
        // A second thread going down with the first is the same crash.
        if (!crashed.compareAndSet(false, true)) return
        val root = QualityWords.root(error)
        val problem = QualityProblem(
            QualityKind.Crash,
            // Before the first screen: the app opens on Home.
            path = screen ?: "/",
            code = QualityWords.code(root),
            message = QualityWords.message(root),
            where = QualityWords.where(error),
            killed = isInFront,
        )
        write(QualityEnding(app, problem))
    }

    private fun write(ending: QualityEnding) {
        folder.mkdirs()
        if (endingsFile.length() < MAX_BYTES) endingsFile.appendText(json.encodeToString(ending) + "\n")
    }

    // Everything below: on a background thread.

    /** Puts [path] on disk, for a crash that only Android sees. */
    internal fun keepScreen(path: String) {
        folder.mkdirs()
        screenFile.writeText("$app\n$path")
    }

    /** What ended earlier runs and wasn't sent yet, the run before this one included. Once a start, before [keepScreen]. */
    internal fun endings(): List<QualityEnding> {
        lastScreen()?.let { last ->
            screenFile.delete()
            endOf(last)?.let { write(QualityEnding(last.app, it)) }
        }
        if (!endingsFile.exists()) return emptyList()
        return endingsFile.readLines().mapNotNull { runCatching { json.decodeFromString<QualityEnding>(it) }.getOrNull() }
    }

    internal fun forgetEndings() {
        endingsFile.delete()
    }

    private fun lastScreen(): LastScreen? {
        if (!screenFile.exists()) return null
        val (app, path) = screenFile.readLines().takeIf { it.size == 2 } ?: return null
        return LastScreen(path, app, screenFile.lastModified())
    }

    companion object {
        private const val MAX_BYTES = 8 * 1024L
        private val json = Json { ignoreUnknownKeys = true }

        /** Starts listening. First thing at every start of the app. */
        fun install(context: Context): QualityCrashes = QualityCrashes(
            File(context.noBackupFilesDir, "quality"),
            QualityWords.app(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
            endOf = { QualityExits.problem(context, it) },
        ).also { it.install() }
    }
}

/** The two endings an app can't see itself, from Android's own list (Android 11 and later). */
internal object QualityExits {
    fun problem(context: Context, last: LastScreen): QualityProblem? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val manager = context.getSystemService(ActivityManager::class.java) ?: return null
        // The first end after that screen came to the front is the end of its run.
        val end = manager.getHistoricalProcessExitReasons(context.packageName, 0, 0)
            .filter { it.processName == context.packageName && it.timestamp >= last.at }
            .minByOrNull { it.timestamp } ?: return null
        return problem(end.reason, end.status, end.importance, last.path) {
            end.traceInputStream?.bufferedReader()?.useLines { QualityWords.whereInTrace(it.take(MAX_LINES)) }
        }
    }

    fun problem(reason: Int, status: Int, importance: Int, path: String, where: () -> String?): QualityProblem? {
        val seen = importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
        return when {
            // Nobody waits for an app that isn't on screen.
            reason == ApplicationExitInfo.REASON_ANR && seen ->
                QualityProblem(QualityKind.Frozen, path, where = runCatching(where).getOrNull(), killed = true)
            reason == ApplicationExitInfo.REASON_CRASH_NATIVE ->
                QualityProblem(QualityKind.Crash, path, code = signals[status] ?: "native", killed = seen)
            // An ordinary crash was written down by the app itself (crashed).
            else -> null
        }
    }

    private val signals: Map<Int, String> = mapOf(
        OsConstants.SIGILL to "sigill", OsConstants.SIGTRAP to "sigtrap", OsConstants.SIGABRT to "sigabrt",
        OsConstants.SIGBUS to "sigbus", OsConstants.SIGFPE to "sigfpe", OsConstants.SIGSEGV to "sigsegv",
        OsConstants.SIGSYS to "sigsys",
    )
    private const val MAX_LINES = 20_000
}
