package space.yardstore.app.core.quality

import space.yardstore.app.core.networking.APIError

/** The words of a report: short, and with nothing in them that somebody typed or that names anyone. */
internal object QualityWords {
    private const val OWN = "space.yardstore.app."
    private const val GONE = "…"

    // region What the program said

    private val fields = Regex("""\b([A-Za-z_]\w*)=[^,)\]}]*""")
    private val braces = Regex("""\{.*""")
    private val doubleQuotes = Regex("""["“„«][^"”»]*(["”»]|$)|`[^`]*(`|$)""")
    // An apostrophe inside a word opens nothing, and one inside a quoted name doesn't close it.
    private val singleQuotes = Regex("""(?<![\p{L}\p{N}])['‘].*?(['’](?![\p{L}\p{N}])|$)""")
    private val files = Regex("""\b(file|content)://\S*|(?<![\w/])/(data|storage|sdcard|mnt)/\S*""")
    /** To the end of the line: a query can have spaces in it when it is what went wrong. */
    private val queries = Regex("""((?:https?://|/)[^\s?#]*)[?#].*""")
    private val emails = Regex("""[^\s@]+@[^\s@]+""")
    /** Four digits or more, a phone number written with spaces or dashes too. */
    private val numbers = Regex("""\+?\d(?:[ .,()_-]{0,2}\d){3,}""")
    private val tokens = Regex("""(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}|[A-Za-z0-9+/_=-]{40,}""")

    /**
     * An error's own text without anything that could be a person's: what is in quotes, the values of
     * fields, e-mail addresses, phone and other long numbers, queries, files and long tokens become
     * "…". Only the first line: the next ones quote what was being read. Null when nothing is left.
     */
    fun message(error: Throwable): String? {
        // The server's answer, not the program's words.
        if (error is APIError) return null
        val line = error.message?.lineSequence()?.firstOrNull { it.isNotBlank() }?.take(1_000) ?: return null
        val clean = line.substringBefore("JSON input")
            .replace(files, GONE)
            .replace(doubleQuotes, GONE)
            .replace(singleQuotes, GONE)
            .replace(queries, "$1$GONE")
            .replace(fields, "$1=$GONE")
            .replace(braces, GONE)
            .replace(emails, GONE)
            .replace(numbers, GONE)
            .replace(tokens, GONE)
            .replace(Regex("""\s+"""), " ")
            .trim()
        return clean.take(200).trim().takeIf { text -> text.any(Char::isLetter) }
    }

    // endregion

    // region What broke, and where

    /** What really broke: Android and libraries wrap an error in others of their own. */
    fun root(error: Throwable): Throwable {
        var one = error
        repeat(10) {
            val next = one.cause ?: return one
            if (next === one) return one
            one = next
        }
        return one
    }

    /** `NullPointerException` → `null_pointer_exception`. */
    fun code(error: Throwable): String? = snake(error.javaClass.name.substringAfterLast('.').substringAfterLast('$'))

    fun snake(name: String): String? = name
        .replace(Regex("([a-z0-9])([A-Z])"), "$1_$2")
        .replace(Regex("([A-Z]+)([A-Z][a-z])"), "$1_$2")
        .lowercase()
        .replace(Regex("[^a-z0-9]+"), "_")
        .trim('_')
        .take(40)
        .takeIf { it.isNotEmpty() }

    /** The first three places in Yard's own code, the innermost first; null when there is none. */
    fun where(frames: Iterable<StackTraceElement>): String? = frames
        .filter { it.className.startsWith(OWN) }
        .mapNotNull(::place)
        .distinct()
        .take(3)
        .joinToString(", ")
        .take(200)
        .takeIf { it.isNotEmpty() }

    /** From the innermost error outwards: a library's own error names no code of ours, the one around it can. */
    fun where(error: Throwable): String? {
        val chain = generateSequence(error) { e -> e.cause.takeIf { it !== e } }.take(10).toList()
        return chain.asReversed().firstNotNullOfOrNull { where(it.stackTrace.take(500)) }
    }

    /**
     * `Type.method`, the same in every build. A lambda counts as the function it is written in:
     * `CartStore$load$1.invokeSuspend` → `CartStore.load`. Null for the compiler's own classes and
     * functions between two of ours, whose names change with every build. In a release build those
     * are `a.invoke` and `RootViewKt.b`.
     */
    private fun place(frame: StackTraceElement): String? {
        val names = frame.className.substringAfterLast('.').removePrefix("ComposableSingletons$").split('$')
        if (names.first().firstOrNull()?.isUpperCase() != true) return null
        val inner = names.drop(1).filter { it.any(Char::isLetter) && !it.startsWith("lambda") && !it.startsWith("ExternalSynthetic") }
        val method = frame.methodName.removePrefix("access$").substringBefore('$').trim('<', '>')
            .takeIf { it.length > 1 && it !in lambdas && !it.startsWith("lambda") }
        if (inner.isEmpty() && method == null) return null
        return (listOf(names.first()) + inner + listOfNotNull(method)).joinToString(".")
    }

    private val lambdas = setOf("invoke", "invokeSuspend", "emit", "create")

    private val anrFrame = Regex("""^\s*at ([\w.$]+)\.([\w$<>-]+)\(""")

    /** Yard's own code in what the main thread was doing, from the text Android keeps when an app hangs. */
    fun whereInTrace(lines: Sequence<String>): String? = where(
        lines.dropWhile { !it.startsWith("\"main\"") }
            .drop(1)
            .takeWhile { it.isNotBlank() }
            .take(500)
            .mapNotNull { anrFrame.find(it) }
            .map { StackTraceElement(it.groupValues[1], it.groupValues[2], null, 0) }
            .toList(),
    )

    // endregion

    private val word = Regex("[a-z]{1,24}(-[a-z]{1,24})*")

    /** `GET /api/orders/[id]`: whose account or order it was isn't said. The server does the same once more. */
    fun api(method: String, path: String): String =
        "$method ${path.split("/").joinToString("/") { if (it.isEmpty() || word.matches(it)) it else "[id]" }}".take(160)

    /** `1.4.0 (12)`. */
    fun app(name: String, build: Int): String = "$name ($build)".replace(Regex("[^0-9A-Za-z .()_-]"), "").take(24)
}
