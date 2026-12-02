package com.quietsentry.app

import android.app.Activity
import android.app.Application
import android.app.Dialog
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * T06838：targetSdk 35 起 Android 15 强制 edge-to-edge，窗口不再自动为状态栏/
 * 导航栏让位；各页面根布局没有统一处理 insets，导致“最近事件”、设备列表、
 * 时间线等页面顶部按钮压到状态栏，底部操作区压到手势条。这里在
 * Application 的生命周期入口统一给每个普通 Activity 的 content 根加
 * systemBars + displayCutout + IME 内边距，避免逐页漏改。
 *
 * LiveView 是刻意隐藏系统栏的全屏播放页，BlackScreen 是黑屏取景页，
 * 两者已有自己的取景/挖孔策略，不由全局规则二次压缩画面。
 */
class QuietSentryApp : Application() {
    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                SafeAreaInsets.applyTo(activity)
            }

            override fun onActivityStarted(activity: Activity) = Unit
            override fun onActivityResumed(activity: Activity) = Unit
            override fun onActivityPaused(activity: Activity) = Unit
            override fun onActivityStopped(activity: Activity) = Unit
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
            override fun onActivityDestroyed(activity: Activity) = Unit
        })
    }
}

object SafeAreaInsets {

    data class Padding(val left: Int, val top: Int, val right: Int, val bottom: Int)

    /** 系统栏、挖孔、输入法三类 insets 取各边最大值；纯函数，便于 JVM 单测 */
    fun merge(first: Padding, second: Padding, third: Padding): Padding = Padding(
        left = maxOf(first.left, second.left, third.left),
        top = maxOf(first.top, second.top, third.top),
        right = maxOf(first.right, second.right, third.right),
        bottom = maxOf(first.bottom, second.bottom, third.bottom),
    )

    fun applyTo(activity: Activity) {
        if (activity is LiveViewActivity || activity is BlackScreenActivity) return
        val window = activity.window ?: return
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return
        apply(content, includeTop = true)
    }

    /**
     * 底部弹层是独立 Dialog 窗口，Activity 的 content 内边距管不到它。
     * 它只贴底部，所以只补左右/底部，绝不能补 top——否则弹层内部会凭空多出一条
     * 状态栏高度的空白，把标题推离圆角顶部。
     */
    fun applyTo(dialog: Dialog) {
        val window = dialog.window ?: return
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val content = dialog.findViewById<ViewGroup>(android.R.id.content) ?: return
        apply(content, includeTop = false)
    }

    private fun apply(content: View, includeTop: Boolean) {
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val padding = merge(
                insets.getInsets(WindowInsetsCompat.Type.systemBars()).toPadding(),
                insets.getInsets(WindowInsetsCompat.Type.displayCutout()).toPadding(),
                insets.getInsets(WindowInsetsCompat.Type.ime()).toPadding(),
            )
            view.setPadding(
                padding.left,
                if (includeTop) padding.top else 0,
                padding.right,
                padding.bottom,
            )
            // 已被根 content 消费，避免子 View 的 fitsSystemWindows 再叠一次
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }

    private fun Insets.toPadding(): Padding =
        Padding(left, top, right, bottom)
}
