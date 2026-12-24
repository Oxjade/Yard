# kotlinx.serialization keeps its generated serializers via the bundled consumer rules.
# Navigation type-safe routes are @Serializable classes; keep their names stable.
-keep class space.yardstore.app.app.Route** { *; }
-keep class space.yardstore.app.app.TabRoot { *; }

# Crash and freeze reports say where Yard's own code broke (Docs/quality.md): the names of its types
# and functions stay readable. What isn't used still goes, and R8 still optimises the rest.
-keep,allowshrinking,allowoptimization class space.yardstore.app.** { <methods>; }
