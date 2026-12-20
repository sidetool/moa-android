plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.serialization")
}
android {
    namespace = "com.sidetool.moa.android"
    compileSdk = 37
    buildToolsVersion = "36.0.0"
    ndkVersion = "28.2.13676358"
    defaultConfig {
        applicationId = namespace
        minSdk = 29
        targetSdk = 36
        versionCode = 7
        versionName = "0.1.6"
        ndk { abiFilters += providers.gradleProperty("moaAbi").orNull?.let { listOf(it) } ?: listOf("arm64-v8a", "x86_64") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildTypes {
        create("personal") {
            initWith(getByName("release"))
            isDebuggable = false
            isMinifyEnabled = false
            // tools/sign.ps1 signs the result without passing key material to Gradle.
            signingConfig = null
            matchingFallbacks += "release"
        }
    }
    buildFeatures { aidl = true; buildConfig = true }
    sourceSets["main"].apply {
        jniLibs.directories.add(rootProject.file(".generated/jniLibs").absolutePath)
        assets.directories.add(rootProject.file(".generated/assets").absolutePath)
        kotlin.directories.add(project.file("build/generated/apk/src").absolutePath)
    }
    packaging {
        jniLibs.useLegacyPackaging = true
        jniLibs.keepDebugSymbols += "**/*.so"
        resources.excludes += listOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    }
    androidResources { noCompress += "zip" }
}
dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    implementation("androidx.activity:activity-ktx:1.12.2")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.webkit:webkit:1.16.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("com.google.android.gms:play-services-cast-framework:23.0.0")
    implementation("androidx.mediarouter:mediarouter:1.9.1")
    implementation(files("build/generated/apk/injekt.jar"))
    implementation("io.insert-koin:koin-core:4.0.0")
    implementation("io.reactivex:rxjava:1.3.8")
    implementation("org.jsoup:jsoup:1.22.2")
    implementation("androidx.preference:preference-ktx:1.2.1")
    implementation("com.squareup.okhttp3:okhttp:5.3.2")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json-okio:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
}
