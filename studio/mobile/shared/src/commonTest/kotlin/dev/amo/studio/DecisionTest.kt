package dev.amo.studio

import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

class DecisionTest {
    @Test fun pagesAndActions() = runBlocking {
        val peer = Peer("我", "pc", "电脑", true)
        val pages = mutableListOf<String>()
        val cards = readDecisions(peer) { ask ->
            pages += ask.str("after")
            if (!ask.has("after")) JSONObject("""{"cards":[{"id":"a","revision":"1","source":"小队 · 领队","questions":[{"text":"用哪个？","options":["甲","乙"],"recommend":"乙","detail":"背景"},{"text":"理由？"}]}],"after":"a"}""")
            else JSONObject("""{"cards":[{"id":"b","revision":"2","notice":true,"questions":[{"text":"知会"}]}]}""")
        }
        assertEquals(listOf("", "a"), pages)
        val (question, notice) = cards
        assertEquals("小队 · 领队", question.source)
        assertEquals("乙", question.questions.first().recommend)
        assertEquals("背景", question.questions.first().detail)
        assertFailsWith<IllegalArgumentException> { question.reply("answer", listOf("甲"), "") }
        val reply = question.reply("answer", listOf("乙", " 说明 "), "")
        assertEquals("说明", reply.getJSONArray("answers").getString(1))
        assertEquals("1", reply.getString("revision"))
        assertEquals("暂缓", question.reply("decline", emptyList(), "暂缓").str("reason"))
        assertFalse(notice.reply("seen", emptyList(), "").has("answers"))
    }
}
