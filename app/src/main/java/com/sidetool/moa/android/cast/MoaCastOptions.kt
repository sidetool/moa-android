package com.sidetool.moa.android.cast

import android.content.Context
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions

/** Discover Google Cast receivers only during an explicit TV streaming request.
 * A transfer is tied to the original player, its relay and the selected peer. */
class MoaCastOptions : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions = CastOptions.Builder()
        .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
        .setStopReceiverApplicationWhenEndingSession(true)
        .setResumeSavedSession(false)
        .setSessionTransferEnabled(false)
        .setEnableReconnectionService(false)
        .setCastMediaOptions(CastMediaOptions.Builder()
            .setNotificationOptions(null) // Our foreground notification owns the disconnect action.
            .build())
        .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}
