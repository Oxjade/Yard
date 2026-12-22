/**
 * Writes the apps' icon set (Phosphor Icons, MIT: the same family the website uses) from
 * icons.json, so iOS and Android draw exactly the same glyphs.
 *
 *   npm pack @phosphor-icons/core@2.1.1 && tar xzf phosphor-icons-core-2.1.1.tgz
 *   node scripts/app-icons/generate.mjs ./package
 *
 * iOS: ios/Yard/Resources/Assets.xcassets/Icons/ph-*.imageset (template SVGs) and
 *      ios/Yard/DesignSystem/YardIcon.swift
 * Android: android/app/src/main/java/space/yardstore/app/designsystem/YardIcons.kt
 *
 * icons.json lists "name" (regular), "name:bold" (small glyphs: chevrons, close, plus) and
 * "name:fill" (selected or status). Never edit the written files by hand.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkg = process.argv[2]
if (!pkg) throw new Error("Usage: node scripts/app-icons/generate.mjs <path to @phosphor-icons/core>")
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "../..")
const only = process.argv[3] // "ios" | "android" (default both)

const camel = (s) => s.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())
const entries = JSON.parse(fs.readFileSync(path.join(here, "icons.json"), "utf8")).map((entry) => {
  const [name, weight = "regular"] = entry.split(":")
  const file = weight === "regular" ? name : `${name}-${weight}`
  const svg = fs.readFileSync(path.join(pkg, "assets", weight, `${file}.svg`), "utf8")
  const paths = [...svg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1])
  if (!paths.length || /<(circle|rect|line|poly)/.test(svg)) throw new Error(`${file}: expected paths only`)
  return { file, id: camel(file), d: paths.join("") }
})
const seen = new Set()
for (const e of entries) {
  if (seen.has(e.id)) throw new Error(`${e.file} is listed twice`)
  seen.add(e.id)
}

if (only !== "android") {
  const dir = path.join(root, "ios/Yard/Resources/Assets.xcassets/Icons")
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const info = { author: "xcode", version: 1 }
  const json = (v) => JSON.stringify(v, null, 2) + "\n"
  fs.writeFileSync(path.join(dir, "Contents.json"), json({ info }))
  for (const { file, d } of entries) {
    const set = path.join(dir, `ph-${file}.imageset`)
    fs.mkdirSync(set)
    fs.writeFileSync(path.join(set, `ph-${file}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 256 256"><path fill="#000000" d="${d}"/></svg>\n`)
    fs.writeFileSync(path.join(set, "Contents.json"), json({
      images: [{ filename: `ph-${file}.svg`, idiom: "universal" }],
      info,
      properties: { "preserves-vector-representation": true, "template-rendering-intent": "template" },
    }))
  }
  fs.writeFileSync(path.join(root, "ios/Yard/DesignSystem/YardIcon.swift"), `import SwiftUI

// Written by scripts/app-icons/generate.mjs from icons.json. Don't edit by hand.

/// Studio's and Admin's icon set: Phosphor Icons (MIT, Resources/LICENSE-phosphor-icons.txt), the
/// family the website uses, as template images in Assets.xcassets/Icons. Draw one with \`YardIconView\`.
enum YardIcon: String, CaseIterable, Hashable, Sendable {
${entries.map((e) => (e.id === e.file ? `    case ${e.id}` : `    case ${e.id} = "${e.file}"`)).join("\n")}

    /// The image set's name.
    var assetName: String { "ph-" + rawValue }

    /// The glyph as a template image (takes the foreground style).
    var image: Image { Image(assetName).renderingMode(.template) }
}

/// One icon at \`size\` points, in the foreground style. Decorative: the control around it carries
/// the label. A \`scalesWithText\` icon grows with Dynamic Type, for a glyph set beside body text.
/// On a text baseline (a \`Label\`, a baseline-aligned row) it sits centred on the capitals, as a symbol does.
struct YardIconView: View {
    let icon: YardIcon
    var size: CGFloat
    var scalesWithText: Bool
    @ScaledMetric(relativeTo: .body) private var textScale: CGFloat = 1

    init(_ icon: YardIcon, size: CGFloat = 20, scalesWithText: Bool = false) {
        self.icon = icon
        self.size = size
        self.scalesWithText = scalesWithText
    }

    var body: some View {
        let side = scalesWithText ? size * min(textScale, 1.8) : size
        icon.image
            .resizable()
            .scaledToFit()
            .frame(width: side, height: side)
            .alignmentGuide(.firstTextBaseline) { dimensions in dimensions.height * 0.8 }
            .alignmentGuide(.lastTextBaseline) { dimensions in dimensions.height * 0.8 }
            .accessibilityHidden(true)
    }
}
`)
  fs.copyFileSync(path.join(pkg, "LICENSE"), path.join(root, "ios/Yard/Resources/LICENSE-phosphor-icons.txt"))
}

if (only !== "ios") {
  const cap = (s) => s[0].toUpperCase() + s.slice(1)
  fs.writeFileSync(path.join(root, "android/app/src/main/java/space/yardstore/app/designsystem/YardIcons.kt"), `package space.yardstore.app.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

// Written by scripts/app-icons/generate.mjs from icons.json. Don't edit by hand.

/**
 * Studio's and Admin's icon set: Phosphor Icons (MIT, assets/icons/LICENSE-phosphor-icons.txt), the
 * family the website uses. Each is a 24dp vector tinted by \`Icon\`, built the first time it's drawn.
 */
object YardIcons {
${entries.map((e) => `    val ${cap(e.id)}: ImageVector by icon("${e.file}", "${e.d}")`).join("\n")}

    private fun icon(name: String, path: String): Lazy<ImageVector> = lazy(LazyThreadSafetyMode.PUBLICATION) {
        ImageVector.Builder(name = "ph-$name", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 256f, viewportHeight = 256f)
            .addPath(pathData = addPathNodes(path), fill = SolidColor(Color.Black))
            .build()
    }
}
`)
  const lic = path.join(root, "android/app/src/main/assets/icons")
  fs.mkdirSync(lic, { recursive: true })
  fs.copyFileSync(path.join(pkg, "LICENSE"), path.join(lic, "LICENSE-phosphor-icons.txt"))
}
console.log(`${entries.length} icons written`)
