package dev.amo.studio

data class RemoteSquad(
    val peer: Peer, val id: String, val name: String, val mode: String, val revision: String,
    val members: Int, val working: Int, val waiting: Int, val stuck: Int, val toldCount: Int,
) {
    val key get() = "${peer.identity}/$id"
    val tone get() = when {
        stuck > 0 -> Tone.Error
        waiting > 0 -> Tone.Attention
        working > 0 -> Tone.Running
        else -> Tone.Quiet
    }
    val summary get() = buildList {
        if (stuck > 0) add("$stuck 卡住")
        if (waiting > 0) add("$waiting 等你")
        if (working > 0) add("$working 在跑")
        add("$members 名队员")
        add(mode)
    }.joinToString(" · ")
}

internal data class SquadPerson(
    val id: String, val title: String, val role: String, val item: String, val state: String, val label: String,
    val mode: String, val preset: String, val stuck: String, val relay: Int, val mail: Int,
) {
    val tone get() = when (state) {
        "approval", "asking" -> Tone.Attention
        "running", "background" -> Tone.Running
        "stuck" -> Tone.Error
        else -> Tone.Quiet
    }
    val roleLabel get() = when (role) { "lead" -> "领队"; "member" -> "队员"; else -> "子会话" }
}

internal data class SquadTold(val item: String, val text: String, val at: String)
internal data class SquadDetail(val people: List<SquadPerson>, val told: List<SquadTold>)

private suspend fun squadPages(id: String?, fetch: suspend (JSONObject) -> JSONObject, take: (JSONObject) -> Unit) {
    var after: String? = null
    val cursors = mutableSetOf<String>()
    do {
        val page = fetch(JSONObject().put("squadId", id).put("after", after))
        take(page)
        after = page.str("after").ifBlank { null }
        check(after == null || cursors.add(after)) { "小队分页没有进展，请刷新" }
    } while (after != null)
}

internal suspend fun readSquads(peer: Peer, fetch: suspend (JSONObject) -> JSONObject): List<RemoteSquad> {
    val squads = linkedMapOf<String, RemoteSquad>()
    squadPages(null, fetch) { page ->
        for (s in page.objects("squads")) {
            val id = s.getString("id")
            squads[id] = RemoteSquad(peer, id, s.str("name"), s.str("mode"), s.getString("revision"), s.optInt("members"), s.optInt("working"), s.optInt("waiting"), s.optInt("stuck"), s.optInt("toldCount"))
        }
    }
    return squads.values.toList()
}

internal suspend fun readSquadDetail(id: String, fetch: suspend (JSONObject) -> JSONObject): SquadDetail {
    val people = linkedMapOf<String, SquadPerson>()
    val told = mutableListOf<SquadTold>()
    squadPages(id, fetch) { page ->
        for (p in page.objects("people")) {
            val session = p.getString("sessionId")
            people[session] = SquadPerson(session, p.str("title"), p.str("role"), p.str("item"), p.str("state"), p.str("stateLabel"), p.str("mode"), p.str("preset"), p.str("stuck"), p.optInt("relay"), p.optInt("mail"))
        }
        for (t in page.objects("told")) told += SquadTold(t.str("item"), t.str("text"), t.str("at"))
    }
    return SquadDetail(people.values.toList(), told)
}
