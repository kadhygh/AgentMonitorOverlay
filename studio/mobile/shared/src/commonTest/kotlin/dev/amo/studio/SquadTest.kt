package dev.amo.studio

import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse

class SquadTest {
    private val peer = Peer("我", "a", "电脑", true)

    @Test fun summaryAndDetailAreSeparate() = runBlocking {
        val squads = readSquads(peer) { ask ->
            assertFalse(ask.has("squadId"))
            if (!ask.has("after")) JSONObject("""{"squads":[{"id":"x","name":"甲","revision":"1","stuck":1,"members":2,"mode":"半自动"}],"after":"x"}""")
            else JSONObject("""{"squads":[{"id":"y","name":"乙","revision":"2","waiting":1}]}""")
        }
        assertEquals(listOf("我/a/x", "我/a/y"), squads.map { it.key })
        assertEquals(listOf(Tone.Error, Tone.Attention), squads.map { it.tone })
        assertEquals("1 卡住 · 2 名队员 · 半自动", squads.first().summary)
        val detail = readSquadDetail("x") { ask ->
            assertEquals("x", ask.str("squadId"))
            if (!ask.has("after")) JSONObject("""{"people":[{"sessionId":"a","role":"lead","item":null,"state":"running"}],"told":[{"item":"事项 1","text":"第一段已合"}],"after":"a"}""")
            else JSONObject("""{"people":[{"sessionId":"b","role":"member","state":"stuck","item":"核对","stuck":"缺截图","mail":1,"preset":"复验"}]}""")
        }
        assertEquals(listOf("领队", "队员"), detail.people.map { it.roleLabel })
        assertEquals("", detail.people.first().item)
        assertEquals("缺截图", detail.people.last().stuck)
        assertEquals(1, detail.people.last().mail)
        assertEquals("第一段已合", detail.told.single().text)
    }

    @Test fun repeatedCursorStops() = runBlocking {
        assertFailsWith<IllegalStateException> { readSquads(peer) { JSONObject("""{"after":"a"}""") } }
        Unit
    }
}
