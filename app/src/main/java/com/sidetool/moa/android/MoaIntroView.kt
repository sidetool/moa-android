package com.sidetool.moa.android

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
import android.view.Choreographer
import android.view.View
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.PathParser
import kotlin.math.min

/** A single pass from the system splash dot to the same outlines used by the launcher. */
internal class MoaIntroView(context: Context, play: Boolean) : View(context), Choreographer.FrameCallback {
    private fun path(id: Int) = PathParser.createPathFromPathData(resources.getString(id))
    private val letters = arrayOf(path(R.string.moa_path_m), path(R.string.moa_path_o), path(R.string.moa_path_a))
    private val dot = RectF().also { path(R.string.moa_path_dot).computeBounds(it, true) }
    private val accent = context.getColor(R.color.moa_accent)
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG)
    private val trail = Path()
    private val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(0f, 0f, 1f, accent, accent and 0x00ffffff, Shader.TileMode.CLAMP)
    }
    private val clock = Choreographer.getInstance()
    private val speed = if (Build.VERSION.SDK_INT >= 33) ValueAnimator.getDurationScale() else 1f
    private var time = if (play && ValueAnimator.areAnimatorsEnabled()) 0f else DURATION
    private var lastFrame = 0L
    private var exitTime = 0f
    private var onExit: (() -> Unit)? = null

    init {
        setBackgroundColor(context.getColor(R.color.moa_icon_background))
        isClickable = true
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (time < DURATION) clock.postFrameCallback(this)
    }

    override fun onDetachedFromWindow() {
        clock.removeFrameCallback(this)
        onExit = null
        super.onDetachedFromWindow()
    }

    fun revealHome(finish: () -> Unit) {
        if (!ValueAnimator.areAnimatorsEnabled() || !isShown) return finish()
        onExit = finish
        if (time >= DURATION) {
            lastFrame = 0L
            clock.postFrameCallback(this)
        }
    }

    override fun doFrame(frameTimeNanos: Long) {
        // WebView's first GPU frame can take several vsyncs. Don't skip the whole
        // sweep or fade if it stalls. The page already accepts input during exit.
        val dt = if (lastFrame == 0L) 0f else min(34f, (frameTimeNanos - lastFrame) / 1_000_000f)
        lastFrame = frameTimeNanos
        if (time < DURATION) {
            time = min(DURATION, time + dt / speed.coerceAtLeast(.01f))
            invalidate()
        }
        onExit?.let { finish ->
            exitTime += dt
            if (exitTime >= 165f) return finish()
            val remaining = 1f - exitTime / 165f
            alpha = remaining * remaining
        }
        if (time < DURATION || onExit != null) clock.postFrameCallback(this)
    }

    private fun ease(t: Float): Float {
        val u = t.coerceIn(0f, 1f)
        return u * u * (3f - 2f * u)
    }

    // A shallow quadratic arc under the lettering, ending exactly on the logo's dot.
    private fun x(t: Float) = LEFT + (dot.centerX() - LEFT) * t
    private fun y(t: Float) = CENTER + (dot.centerY() - CENTER) * t + ARC * t * (1f - t)

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val density = resources.displayMetrics.density
        val scale = min(156f * density, min(width, height) * .41f) / 48f
        if (scale <= 0f) return
        canvas.save()
        canvas.translate(width / 2f, height / 2f)
        canvas.scale(scale, scale)
        canvas.translate(-CENTER, -CENTER)

        val windup = ease(time / 210f)
        val travel = ease((time - 210f) / 540f)
        val tail = ease((time - 345f) / 540f)
        val px = x(travel) + (CENTER - LEFT) * (1f - windup)
        val py = y(travel) - 9f * windup * (1f - windup)
        val light = (.4f + .6f * ease(time / 180f)) * (1f - ease((time - 665f) / (DURATION - 665f)))
        if (light > 0f) {
            canvas.save()
            canvas.translate(px, py)
            canvas.scale(21f, 15f)
            glow.alpha = (light * 84).toInt()
            canvas.drawCircle(0f, 0f, 1f, glow)
            canvas.restore()
        }
        if (travel > tail) {
            // The control point follows the tangent of the same arc as the dot.
            val mid = (x(tail) + px) / 2f
            val control = (y(tail) + py + ARC * (travel - tail) * (travel - tail)) / 2f
            trail.rewind()
            trail.moveTo(x(tail), y(tail))
            trail.quadTo(mid, control, px, py - .8f)
            trail.lineTo(px, py + .8f)
            trail.quadTo(mid, control, x(tail), y(tail))
            ink.color = accent
            ink.alpha = (light * 180).toInt()
            canvas.drawPath(trail, ink)
        }
        for (i in letters.indices) {
            val start = 250f + i * 122f
            val reveal = ease((time - start) / 305f)
            if (reveal == 0f) continue
            val rest = 1f - ease((time - start) / 435f)
            ink.color = ColorUtils.blendARGB(Color.WHITE, accent, rest * .64f)
            ink.alpha = (255f * reveal).toInt()
            canvas.save()
            canvas.translate(0f, 2.8f * rest * rest)
            canvas.scale(1f, 1f - .19f * rest, CENTER, CENTER)
            canvas.drawPath(letters[i], ink)
            canvas.restore()
        }
        val settle = ease((time - 672f) / 300f)
        val radius = 7f * density / scale * (1f - windup) + dot.width() / 2f * windup
        ink.color = ColorUtils.blendARGB(accent, Color.WHITE, light * .28f * windup)
        canvas.drawCircle(px, py, radius * (1f + .48f * settle * (1f - settle)), ink)
        canvas.restore()
    }

    private companion object {
        const val LEFT = 30f
        const val CENTER = 54f
        const val ARC = 27f
        const val DURATION = 1160f
    }
}
