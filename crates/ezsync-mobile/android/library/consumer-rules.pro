# The engine is native code that calls these by name.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class org.ezkits.sync.ffi.** { *; }
# JNA's desktop parts, which Android does not have.
-dontwarn java.awt.**
