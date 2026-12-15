package dev.amo.studio

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun SquadScreen(squad: RemoteSquad, repo: StudioRepository, back: () -> Unit) {
    // R6-17，用户 2026-12-15：只读。详情只在这个页面存活，收权、断开或离开页面就取消读取。
    var detail by remember { mutableStateOf<SquadDetail?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var tab by remember { mutableIntStateOf(0) }
    LaunchedEffect(squad.revision, retry) {
        failure = null
        try {
            detail = repo.squadDetail(squad)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            detail = null
            failure = e.message ?: "暂时无法读取小队"
        }
    }
    val data = detail
    TopBar(squad.name, "${squad.peer.name} · ${squad.mode}", back) {
        IconAction(AmoIcons.Refresh, "刷新", "squad-refresh") { retry++; repo.refresh(force = true) }
    }
    PrimaryTabRow(selectedTabIndex = tab) {
        Tab(tab == 0, { tab = 0 }, Modifier.testTag("squad-people"), text = { Text("队员状态") })
        Tab(tab == 1, { tab = 1 }, Modifier.testTag("squad-told"), text = { Text("领队告诉你 · ${data?.told?.size ?: squad.toldCount}") })
    }
    when {
        failure != null -> Empty(failure.orEmpty())
        data == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
        tab == 0 -> LazyColumn(Modifier.fillMaxSize().testTag("squad-members")) {
            if (data.people.isEmpty()) item { Empty("暂无在队的会话") }
            items(data.people, key = { it.id }) { person -> SquadMember(person) }
        }
        else -> LazyColumn(Modifier.fillMaxSize().testTag("squad-messages")) {
            if (data.told.isEmpty()) item { Empty("领队还没有发来消息") }
            items(data.told) { message ->
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(message.item, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                        Text(shortTime(message.at), color = LocalAmoColors.current.dim, style = MaterialTheme.typography.labelSmall)
                    }
                    SelectionContainer { Text(message.text, style = MaterialTheme.typography.bodyMedium) }
                }
                HorizontalDivider(color = LocalAmoColors.current.line, modifier = Modifier.padding(start = 16.dp))
            }
        }
    }
}

@Composable private fun SquadMember(person: SquadPerson) {
    val c = LocalAmoColors.current
    val title = person.title.ifBlank { person.item.ifBlank { "未命名会话" } }
    Column(Modifier.fillMaxWidth().padding(start = if (person.role == "sub") 36.dp else 16.dp, end = 16.dp, top = 14.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatusDot(person.tone)
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            Text(person.label, color = if (person.tone == Tone.Quiet) c.dim else toneColor(person.tone), style = MaterialTheme.typography.labelMedium)
        }
        Column(Modifier.padding(start = 18.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(listOf(person.roleLabel, person.preset, person.mode).filter { it.isNotBlank() }.joinToString(" · "), color = c.dim, style = MaterialTheme.typography.bodySmall)
            if (person.item.isNotBlank() && title != person.item) Text(person.item, style = MaterialTheme.typography.bodyMedium)
            if (person.stuck.isNotBlank()) Text(person.stuck, color = c.error, style = MaterialTheme.typography.bodyMedium)
            if (person.relay > 0) Text("${person.relay} 条中转消息等你点头", color = c.attention, style = MaterialTheme.typography.bodySmall)
            if (person.mail > 0) Text("${person.mail} 条留言等你放行", color = c.attention, style = MaterialTheme.typography.bodySmall)
        }
    }
    HorizontalDivider(color = c.line, modifier = Modifier.padding(start = 16.dp))
}
