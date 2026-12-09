package space.yardstore.app.designsystem.components

import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountBalance
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import space.yardstore.app.designsystem.YardPreview
import space.yardstore.app.designsystem.yard

/**
 * Which bundled logo a bank gets. Banks come from Paystack (`StudioPayoutBank`, the payout
 * account), so the [match] order is: the bank code, then the exact name, then a few everyday
 * short names ("GTBank", "UBA", "OPay"), then the name normalised ([normalize]).
 */
object BankLogos {
    val entries: List<BankLogoEntry> get() = BankLogoIndex.entries

    /** The asset a logo is bundled at (app/src/main/assets/banks/<slug>.png). */
    fun assetPath(entry: BankLogoEntry): String = "banks/${entry.slug}.png"

    private val stopWords = setOf("plc", "limited", "ltd", "bank", "nigeria", "microfinance", "mfb", "of", "the", "for", "and")

    /**
     * "Guaranty Trust Bank Plc" → "guarantytrust", "GTBank" → "gt", "First Bank of Nigeria" →
     * "first": lowercase, punctuation out, the words plc/limited/ltd/bank/nigeria/microfinance/mfb
     * (and of/the/for/and) out, the rest joined, and a trailing "bank" glued to a word dropped
     * ("Ecobank" → "eco", the same as "Ecobank Nigeria").
     */
    fun normalize(name: String): String {
        val words = name.lowercase().replace("&", " and ").replace(Regex("[^a-z0-9]+"), " ").trim().split(' ')
        val joined = words.filter { it.isNotEmpty() && it !in stopWords }.joinToString("")
        return if (joined.length > 4 && joined.endsWith("bank")) joined.dropLast(4) else joined
    }

    /** Everyday short names Paystack doesn't use, normalised → the logo's slug. */
    private val aliases = mapOf(
        "gt" to "guaranty-trust-bank",
        "gtb" to "guaranty-trust-bank",
        "gtco" to "guaranty-trust-bank",
        "uba" to "united-bank-for-africa",
        "fcmb" to "first-city-monument-bank",
        "opay" to "paycom",
        "opaydigitalservices" to "paycom",
        "diamond" to "access-bank-diamond",
        "stanbic" to "stanbic-ibtc-bank",
        "titantrust" to "titan-trust-bank",
        "alat" to "alat-by-wema",
        "piggyvest" to "pocket-app",
    )

    private val byCode: Map<String, List<BankLogoEntry>> by lazy { entries.groupBy { it.code.trim().lowercase() } }
    private val bySlug: Map<String, BankLogoEntry> by lazy { entries.associateBy { it.slug } }
    private val byExactName: Map<String, BankLogoEntry> by lazy {
        LinkedHashMap<String, BankLogoEntry>().apply { BankLogoIndex.entries.forEach { putIfAbsent(it.name.trim().lowercase(), it) } }
    }
    private val byNormalName: Map<String, BankLogoEntry> by lazy {
        LinkedHashMap<String, BankLogoEntry>().apply {
            BankLogoIndex.entries.forEach { e -> normalize(e.name).takeIf { it.isNotEmpty() }?.let { putIfAbsent(it, e) } }
        }
    }

    /** The logo for a bank, by [code] first, then by [name]; null → show the generic bank tile. */
    fun match(code: String?, name: String?): BankLogoEntry? {
        val raw = name?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val normal = name?.let(::normalize).orEmpty()
        code?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }?.let { c ->
            val hits = byCode[c].orEmpty()
            if (hits.size == 1) return hits[0]
            if (hits.size > 1) {
                return hits.firstOrNull { raw != null && it.name.trim().lowercase() == raw }
                    ?: hits.firstOrNull { normal.isNotEmpty() && normalize(it.name) == normal }
                    ?: hits[0]
            }
        }
        if (raw == null) return null
        byExactName[raw]?.let { return it }
        if (normal.isEmpty()) return null
        aliases[normal]?.let { slug -> bySlug[slug]?.let { return it } }
        return byNormalName[normal]
    }
}

/** Decoded logos (128px PNGs, ~64 KB each as bitmaps), shared by every [BankLogo]. */
private object BankLogoBitmaps {
    private val cache = LruCache<String, ImageBitmap>(48)
    private val missing = HashSet<String>()

    fun load(context: Context, path: String): ImageBitmap? {
        cache.get(path)?.let { return it }
        synchronized(missing) { if (path in missing) return null }
        val bitmap = runCatching { context.assets.open(path).use { BitmapFactory.decodeStream(it) } }.getOrNull()
        if (bitmap == null) {
            synchronized(missing) { missing += path }
            return null
        }
        return bitmap.asImageBitmap().also { cache.put(path, it) }
    }
}

/** The tile's corner for a logo of [size]: the same squircle-ish ratio as [BrandLogo]. */
internal fun logoTileShape(size: Dp) = RoundedCornerShape(size * 0.24f)

/**
 * A bank's logo on a rounded-square tile: matched by bank [code], then [name] ([BankLogos.match]),
 * else the bank glyph on a neutral tile. The logos are square artwork that fills the tile. Read as the
 * bank's name unless [contentDescription] says otherwise (pass null when the row already says it).
 *
 *   BankLogo(code = bank.code, name = bank.name, size = 40.dp)
 */
@Composable
fun BankLogo(
    code: String?,
    name: String?,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    contentDescription: String? = name?.trim()?.ifEmpty { null } ?: "Bank",
) {
    val entry = remember(code, name) { BankLogos.match(code, name) }
    val context = LocalContext.current
    val image = remember(entry) { entry?.let { BankLogoBitmaps.load(context, BankLogos.assetPath(it)) } }
    val shape = logoTileShape(size)
    val semantics = if (contentDescription != null) Modifier.clearAndSetSemantics { this.contentDescription = contentDescription } else Modifier.clearAndSetSemantics { }
    Box(
        modifier
            .size(size)
            .then(semantics)
            .clip(shape)
            .background(Color.yard.surface2, shape)
            .border(androidx.compose.foundation.BorderStroke(Dp.Hairline, Color.yard.line), shape),
        contentAlignment = Alignment.Center,
    ) {
        if (image != null) {
            Image(image, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(size))
        } else {
            Icon(Icons.Outlined.AccountBalance, contentDescription = null, tint = Color.yard.ink, modifier = Modifier.size(size * 0.5f))
        }
    }
}

/**
 * A few banks' logos overlapping (checkout's bank transfer and USSD: "from any bank"). Decorative.
 */
@Composable
fun BankLogoStack(codes: List<String>, modifier: Modifier = Modifier, size: Dp = 20.dp) {
    Row(modifier.clearAndSetSemantics { }, horizontalArrangement = Arrangement.spacedBy(-(size * 0.25f))) {
        codes.forEach { code ->
            BankLogo(
                code,
                null,
                Modifier.border(androidx.compose.foundation.BorderStroke(1.5.dp, Color.yard.surface2), logoTileShape(size + 3.dp)).padding(1.5.dp),
                size = size,
                contentDescription = null,
            )
        }
    }
}

/** The banks checkout shows for "Bank transfer" / "USSD" in Nigeria: GTBank, Access, Zenith, UBA, First Bank. */
val NigeriaEverydayBankCodes = listOf("058", "044", "057", "033", "011")

@Preview(name = "BankLogo — dark")
@Composable
private fun BankLogoDarkPreview() = YardPreview(darkTheme = true) {
    Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        BankLogo("058", "GTBank")
        BankLogo(null, "Kuda Bank", size = 28.dp)
        BankLogo("999", "Unknown Bank")
        BankLogoStack(NigeriaEverydayBankCodes, Modifier.offset(x = 4.dp))
    }
}

@Preview(name = "BankLogo — light")
@Composable
private fun BankLogoLightPreview() = YardPreview(darkTheme = false) {
    Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        BankLogo("057", "Zenith Bank")
        BankLogo(null, null)
    }
}
