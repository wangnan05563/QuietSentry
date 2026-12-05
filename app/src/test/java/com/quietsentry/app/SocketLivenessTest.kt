package com.quietsentry.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import java.net.Socket

class SocketLivenessTest {

    @Test
    fun reportsAliveWhilePeerKeepsConnection() {
        ServerSocket(0).use { server ->
            Socket("127.0.0.1", server.localPort).use { client ->
                server.accept().use { peer ->
                    assertFalse(isPeerClosed(peer, probeTimeoutMs = 30))
                    client.getOutputStream().write(1)
                    client.getOutputStream().flush()
                    // 有数据时读取会拿到字节而不是 EOF，仍视为在线
                    assertFalse(isPeerClosed(peer, probeTimeoutMs = 200))
                }
            }
        }
    }

    @Test
    fun detectsPeerFinAsClosed() {
        ServerSocket(0).use { server ->
            val client = Socket("127.0.0.1", server.localPort)
            server.accept().use { peer ->
                client.close()
                val deadline = System.currentTimeMillis() + 2_000
                var closed = false
                while (!closed && System.currentTimeMillis() < deadline) {
                    closed = isPeerClosed(peer, probeTimeoutMs = 100)
                }
                assertTrue("对端 FIN 后应探测到 EOF", closed)
            }
        }
    }
}
