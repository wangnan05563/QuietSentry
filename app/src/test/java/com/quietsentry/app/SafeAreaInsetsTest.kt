package com.quietsentry.app

import org.junit.Assert.assertEquals
import org.junit.Test

/** T06838：系统栏、刘海、IME 三类 insets 合并时必须逐边取最大值 */
class SafeAreaInsetsTest {

    private fun padding(left: Int, top: Int, right: Int, bottom: Int) =
        SafeAreaInsets.Padding(left, top, right, bottom)

    @Test
    fun systemBarsAndCutoutTakeLargerEdge() {
        val merged = SafeAreaInsets.merge(
            padding(0, 63, 0, 34),
            padding(44, 80, 0, 0),
            padding(0, 0, 0, 0),
        )
        assertEquals(44, merged.left)
        assertEquals(80, merged.top)
        assertEquals(0, merged.right)
        assertEquals(34, merged.bottom)
    }

    @Test
    fun keyboardWinsBottomWhenImeVisible() {
        val merged = SafeAreaInsets.merge(
            padding(0, 63, 0, 34),
            padding(0, 0, 0, 0),
            padding(0, 0, 0, 320),
        )
        assertEquals(320, merged.bottom)
        assertEquals(63, merged.top)
    }

    @Test
    fun zeroInsetsKeepOriginalLayout() {
        val merged = SafeAreaInsets.merge(
            padding(0, 0, 0, 0),
            padding(0, 0, 0, 0),
            padding(0, 0, 0, 0),
        )
        assertEquals(SafeAreaInsets.Padding(0, 0, 0, 0), merged)
    }
}
