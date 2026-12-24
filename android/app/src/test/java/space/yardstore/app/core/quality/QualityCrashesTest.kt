package space.yardstore.app.core.quality

import android.app.ActivityManager.RunningAppProcessInfo
import android.app.Application
import android.app.ApplicationExitInfo
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The handler never hides a crash, whatever goes wrong with telling it; and what Android's own list says. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class QualityCrashesTest {
    @get:Rule val folder = TemporaryFolder()

    private val original = Thread.getDefaultUncaughtExceptionHandler()
    private val passedOn = mutableListOf<Throwable>()

    @After fun tearDown() = Thread.setDefaultUncaughtExceptionHandler(original)

    private fun crash(crashes: QualityCrashes, error: Throwable) {
        Thread.setDefaultUncaughtExceptionHandler { _, e -> passedOn += e }
        crashes.install()
        Thread { throw error }.apply { start(); join() }
    }

    @Test fun aCrashIsWrittenDownAndPassedOn() {
        val crashes = QualityCrashes(folder.root, "1.4.0 (12)") { null }
        val error = IllegalArgumentException("No")
        crash(crashes, error)
        assertSame(error, passedOn.single())
        val ending = crashes.endings().single()
        assertEquals("1.4.0 (12)", ending.app)
        // Before any screen was there.
        assertEquals(listOf("/", "illegal_argument_exception", "No", false), ending.problem.run { listOf(path, code, message, killed) })
        assertTrue(ending.problem.where!!, ending.problem.where!!.startsWith("QualityCrashesTest"))
    }

    @Test fun itIsPassedOnEvenWhenItCannotBeWrittenDown() {
        val taken = folder.newFile("taken")
        val error = object : RuntimeException() {
            override val message: String get() = throw StackOverflowError()
        }
        crash(QualityCrashes(File(taken, "inside"), "1 (1)") { null }, IllegalStateException())
        crash(QualityCrashes(folder.root, "1 (1)") { null }, error)
        assertEquals(2, passedOn.size)
    }

    @Test fun oneCrashIsOneProblem() {
        val crashes = QualityCrashes(folder.root, "1 (1)") { null }
        crashes.crashed(IllegalStateException("a"))
        crashes.crashed(IllegalStateException("b"))
        assertEquals(listOf("a"), crashes.endings().map { it.problem.message })
    }

    @Test fun aBrokenFileIsNothing() {
        File(folder.root, "endings").writeText("{\"app\":\"1 (1)\",\"prob\nnot json\n")
        File(folder.root, "screen").writeText("")
        assertTrue(QualityCrashes(folder.root, "1 (1)") { error("Not asked") }.endings().isEmpty())
    }

    @Test fun onlyFreezesAndNativeCrashesComeFromAndroid() {
        val front = RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        fun end(reason: Int, status: Int = 0, importance: Int = front) = QualityExits.problem(reason, status, importance, "/bag") { "HomeModel.sort" }
        assertEquals(QualityProblem(QualityKind.Frozen, "/bag", where = "HomeModel.sort", killed = true), end(ApplicationExitInfo.REASON_ANR))
        assertNull(end(ApplicationExitInfo.REASON_ANR, importance = RunningAppProcessInfo.IMPORTANCE_CACHED))
        assertEquals("sigsegv", end(ApplicationExitInfo.REASON_CRASH_NATIVE, status = 11)!!.code)
        assertEquals("native", end(ApplicationExitInfo.REASON_CRASH_NATIVE, status = 99)!!.code)
        assertEquals(false, end(ApplicationExitInfo.REASON_CRASH_NATIVE, 6, RunningAppProcessInfo.IMPORTANCE_CACHED)!!.killed)
        for (other in listOf(ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_SIGNALED)) {
            assertNull(end(other))
        }
        // The trace can't be read: still a freeze.
        assertNull(QualityExits.problem(ApplicationExitInfo.REASON_ANR, 0, front, "/") { error("Gone") }!!.where)
    }
}
