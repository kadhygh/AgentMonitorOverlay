package dev.amo.studio

data class DecisionQuestion(val text: String, val options: List<String>, val recommend: String, val detail: String, val ifNoAnswer: String)

data class RemoteDecision(val peer: Peer, val id: String, val revision: String, val source: String, val notice: Boolean, val questions: List<DecisionQuestion>) {
    val key get() = "${peer.identity}/$id"

    internal fun reply(action: String, answers: List<String>, reason: String): JSONObject {
        val body = JSONObject().put("id", id).put("revision", revision).put("action", action)
        when (action) {
            "seen" -> require(notice)
            "decline" -> { require(!notice); body.put("reason", reason.trim()) }
            "answer" -> {
                require(answers.size == questions.size && answers.all { it.isNotBlank() && it.length <= 2000 }) { "请逐题回答，每题最多 2000 字" }
                body.put("answers", JSONArray(answers.map { it.trim() }))
            }
            else -> error("不支持的卡片操作")
        }
        return body
    }
}

internal suspend fun readDecisions(peer: Peer, fetch: suspend (JSONObject) -> JSONObject): List<RemoteDecision> {
    val cards = mutableListOf<RemoteDecision>()
    var after: String? = null
    do {
        val page = fetch(JSONObject().put("after", after))
        for (card in page.objects("cards")) {
            val questions = card.objects("questions").map { q ->
                val options = q.optJSONArray("options")
                DecisionQuestion(q.getString("text"), if (options == null) emptyList() else List(options.length()) { options.getString(it) }, q.str("recommend"), q.str("detail"), q.str("ifNoAnswer"))
            }
            check(questions.isNotEmpty()) { "决策卡缺少问题" }
            cards += RemoteDecision(peer, card.getString("id"), card.getString("revision"), card.str("source"), card.optBoolean("notice"), questions)
        }
        after = page.str("after").ifBlank { null }
    } while (after != null)
    return cards
}
