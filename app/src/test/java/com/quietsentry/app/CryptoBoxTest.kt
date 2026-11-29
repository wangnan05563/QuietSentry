package com.quietsentry.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 配对密码学（PRD §4.2）：ECDH 共享密钥必须双方一致，AES-GCM 必须能识别篡改。
 * 这里只测不依赖 android.util.Base64 的部分（对方是桩实现，JVM 下不可用）；
 * 密钥编解码与令牌生成留给 Robolectric/真机。
 */
class CryptoBoxTest {

    @Test
    fun `双方用同一份盐算出相同会话密钥`() {
        val alice = CryptoBox.generateKeyPair()
        val bob = CryptoBox.generateKeyPair()
        val salt = byteArrayOf(1, 2, 3, 4)

        val aliceSecret = CryptoBox.sharedSecret(alice.private, bob.public, salt)
        val bobSecret = CryptoBox.sharedSecret(bob.private, alice.public, salt)

        assertArrayEquals(aliceSecret, bobSecret)
        assertEquals(32, aliceSecret.size)
    }

    @Test
    fun `盐不同则密钥不同`() {
        val alice = CryptoBox.generateKeyPair()
        val bob = CryptoBox.generateKeyPair()

        val first = CryptoBox.sharedSecret(alice.private, bob.public, byteArrayOf(1))
        val second = CryptoBox.sharedSecret(alice.private, bob.public, byteArrayOf(2))

        // 同一对设备反复配对不应复用会话密钥，salt 由双方公钥哈希提供
        assertFalse(first.contentEquals(second))
    }

    @Test
    fun `对端不同则密钥不同`() {
        val alice = CryptoBox.generateKeyPair()
        val bob = CryptoBox.generateKeyPair()
        val eve = CryptoBox.generateKeyPair()
        val salt = byteArrayOf(9)

        val withBob = CryptoBox.sharedSecret(alice.private, bob.public, salt)
        val withEve = CryptoBox.sharedSecret(alice.private, eve.public, salt)

        assertFalse(withBob.contentEquals(withEve))
    }

    @Test
    fun `加密解密可还原原文`() {
        val key = ByteArray(32) { it.toByte() }
        val plain = "静哨 QuietSentry 对讲".toByteArray(Charsets.UTF_8)

        val packet = CryptoBox.encrypt(key, plain)
        val restored = CryptoBox.decrypt(key, packet)

        assertNotNull(restored)
        assertArrayEquals(plain, restored)
    }

    @Test
    fun `密文长度等于四字节 IV 加明文加十六字节认证标签`() {
        val key = ByteArray(32) { 7 }
        val plain = ByteArray(10) { 3 }

        val packet = CryptoBox.encrypt(key, plain)

        // IV 12B + 密文 10B + GCM tag 16B
        assertEquals(12 + plain.size + 16, packet.size)
    }

    @Test
    fun `同明文两次加密产生不同密文`() {
        val key = ByteArray(32) { 5 }
        val plain = ByteArray(4) { 1 }

        val first = CryptoBox.encrypt(key, plain)
        val second = CryptoBox.encrypt(key, plain)

        // 每次随机 IV；若两次相同说明 IV 复用了，GCM 下会直接破坏机密性
        assertFalse(first.contentEquals(second))
    }

    @Test
    fun `换错密钥解密返回空`() {
        val packet = CryptoBox.encrypt(ByteArray(32) { 1 }, "hello".toByteArray())

        assertNull(CryptoBox.decrypt(ByteArray(32) { 2 }, packet))
    }

    @Test
    fun `密文被篡改后解密返回空`() {
        val key = ByteArray(32) { 4 }
        val packet = CryptoBox.encrypt(key, "tamper".toByteArray())
        val broken = packet.copyOf().also { it[it.lastIndex] = (it[it.lastIndex] + 1).toByte() }

        // GCM 的认证标签必须让篡改在解密阶段暴露，而不是返回一段乱码
        assertNull(CryptoBox.decrypt(key, broken))
    }

    @Test
    fun `长度不足一包的输入直接返回空`() {
        val key = ByteArray(32)

        assertNull(CryptoBox.decrypt(key, ByteArray(0)))
        assertNull(CryptoBox.decrypt(key, ByteArray(12)))
        // 恰好 13 字节：有 1 字节密文但没有完整标签，必须失败
        assertNull(CryptoBox.decrypt(key, ByteArray(13)))
    }

    @Test
    fun `公钥指纹稳定且为八段十六进制`() {
        val key = CryptoBox.generateKeyPair().public

        val first = CryptoBox.fingerprint(key)
        val second = CryptoBox.fingerprint(key)

        assertEquals(first, second)
        val groups = first.split(":")
        assertEquals(8, groups.size)
        assertTrue(groups.all { it.length == 2 && it.all { ch -> ch.isDigit() || ch in 'A'..'F' } })
    }

    @Test
    fun `不同公钥的指纹不同`() {
        val a = CryptoBox.fingerprint(CryptoBox.generateKeyPair().public)
        val b = CryptoBox.fingerprint(CryptoBox.generateKeyPair().public)

        assertFalse(a == b)
    }

    @Test
    fun `配对码为六位数字`() {
        repeat(20) {
            val code = CryptoBox.randomCode()
            assertEquals(6, code.length)
            assertTrue(code.all(Char::isDigit))
        }
    }
}
