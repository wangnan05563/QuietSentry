package com.quietsentry.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 电源与热策略（PRD FR-13）：过热优先于电量，充电中不按电量降载。
 * 判错会让设备在高温下继续满载，或把插着电的设备误降载。
 * 只测纯判定函数；snapshot/chargeOnly 依赖 Context，留给真机回归。
 */
class PowerGuardTest {

    @Test
    fun `过热优先于电量`() {
        // 3 = SEVERE：即使电量充足也必须停
        assertEquals(PowerGuard.Action.STOP, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 90, charging = false, thermal = 3)))
        assertEquals(PowerGuard.Action.THROTTLE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 90, charging = false, thermal = 2)))
        // 过热 + 低电仍按过热归因，修复提示才不会指向错误原因
        assertEquals(PowerGuard.Action.STOP, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 5, charging = false, thermal = 3)))
    }

    @Test
    fun `电量低于十停止值守`() {
        assertEquals(PowerGuard.Action.STOP, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 9, charging = false, thermal = 0)))
        assertEquals(PowerGuard.Action.STOP, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 1, charging = false, thermal = 0)))
    }

    @Test
    fun `电量十到十九降载`() {
        assertEquals(PowerGuard.Action.THROTTLE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 10, charging = false, thermal = 0)))
        assertEquals(PowerGuard.Action.THROTTLE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 19, charging = false, thermal = 0)))
        assertEquals(PowerGuard.Action.NONE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 20, charging = false, thermal = 0)))
    }

    @Test
    fun `充电中不按电量降载`() {
        assertEquals(PowerGuard.Action.NONE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 5, charging = true, thermal = 0)))
        assertEquals(PowerGuard.Action.NONE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 15, charging = true, thermal = 1)))
        // 充电也挡不住过热
        assertEquals(PowerGuard.Action.STOP, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 100, charging = true, thermal = 3)))
    }

    @Test
    fun `电量未知或为零不判定`() {
        // -1 表示系统没读到电量，0 表示读到了但已耗尽；两种情况都不能拿阈值硬套
        assertEquals(PowerGuard.Action.NONE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = -1, charging = false, thermal = 0)))
        assertEquals(PowerGuard.Action.NONE, PowerGuard.evaluate(PowerGuard.Snapshot(battery = 0, charging = false, thermal = 0)))
        assertFalse(PowerGuard.Snapshot(battery = -1, charging = false, thermal = 0).known)
        assertTrue(PowerGuard.Snapshot(battery = 0, charging = false, thermal = 0).known)
    }

    @Test
    fun `停止原因区分过热与低电`() {
        assertEquals(PowerGuard.Reason.HEAT_STOP, PowerGuard.reason(PowerGuard.Snapshot(80, false, 3), PowerGuard.Action.STOP))
        assertEquals(PowerGuard.Reason.LOW_BATTERY_STOP, PowerGuard.reason(PowerGuard.Snapshot(8, false, 0), PowerGuard.Action.STOP))
    }

    @Test
    fun `降载原因区分过热与低电`() {
        assertEquals(PowerGuard.Reason.HEAT, PowerGuard.reason(PowerGuard.Snapshot(80, false, 2), PowerGuard.Action.THROTTLE))
        assertEquals(PowerGuard.Reason.LOW_BATTERY, PowerGuard.reason(PowerGuard.Snapshot(15, false, 0), PowerGuard.Action.THROTTLE))
        assertEquals(PowerGuard.Reason.NONE, PowerGuard.reason(PowerGuard.Snapshot(80, true, 0), PowerGuard.Action.NONE))
    }

    @Test
    fun `未充电限时按两小时`() {
        assertEquals(2 * 60 * 60 * 1000L, PowerGuard.UNPLUGGED_LIMIT_MS)
    }
}
