package com.quietsentry.app

import java.io.IOException
import java.net.Socket
import java.net.SocketTimeoutException

/**
 * 直播空闲时的对端存活探测。
 *
 * 客户端断开只会发 FIN，服务端不读就永远看不到 EOF，连接会停在 CLOSE_WAIT；
 * 热降载时子码流停帧，写失败也迟迟不会发生，工作线程会被一直占住（T07198）。
 * 这里用短超时读 1 字节：超时=仍在线，EOF/异常=已断开。
 *
 * 只用于直播空闲窗口：此时客户端不应再发送业务数据，读到的 1 字节可安全丢弃。
 */
internal fun isPeerClosed(socket: Socket, probeTimeoutMs: Int = 50): Boolean {
    val previous = socket.soTimeout
    return try {
        socket.soTimeout = probeTimeoutMs
        socket.getInputStream().read() < 0
    } catch (_: SocketTimeoutException) {
        false
    } catch (_: IOException) {
        true
    } finally {
        runCatching { socket.soTimeout = previous }
    }
}
