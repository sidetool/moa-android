buildscript {
    dependencies {
        // Cast 23 ships Kotlin 2.4 metadata. Override AGP's bundled Kotlin compiler.
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21")
    }
}

plugins {
    id("com.android.application") version "9.2.1" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.4.21" apply false
}
