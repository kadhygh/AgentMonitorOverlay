package dev.amo.studio

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

@Composable
internal fun DecisionScreen(card: RemoteDecision, busy: Boolean, back: () -> Unit, send: (String, List<String>, String) -> Unit) {
    val written = remember { card.questions.map { "" }.toMutableStateList() }
    val picks = remember { mutableStateMapOf<Int, String>() }
    val values = written.mapIndexed { i, text -> picks[i] ?: text }
    var declining by remember { mutableStateOf(false) }
    var reason by remember { mutableStateOf("") }
    val c = LocalAmoColors.current
    TopBar(if (card.notice) "知会" else "等你决定", card.peer.name, back)
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(card.source, style = MaterialTheme.typography.labelMedium, color = c.dim)
        card.questions.forEachIndexed { i, q ->
            if (i > 0) HorizontalDivider(color = c.line)
            val number = if (card.questions.size > 1) "${i + 1}. " else ""
            Text(number + q.text, style = MaterialTheme.typography.titleMedium)
            if (q.detail.isNotBlank()) Text(q.detail, style = MaterialTheme.typography.bodyMedium)
            if (q.ifNoAnswer.isNotBlank()) Text("不答时：${q.ifNoAnswer}", style = MaterialTheme.typography.bodySmall, color = c.dim)
            q.options.forEach { option ->
                val selected = picks[i] == option
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected, enabled = !busy, role = Role.RadioButton) { picks[i] = option; written[i] = "" }, verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected, onClick = null, enabled = !busy)
                    Text(option + if (q.recommend == option) "（建议）" else "", modifier = Modifier.weight(1f).padding(start = 12.dp))
                }
            }
            val label = when { card.notice -> "回一句（可选）"; q.options.isNotEmpty() -> "或自己填写"; else -> "你的回答" }
            OutlinedTextField(written[i], { if (it.length <= 2000) { written[i] = it; picks.remove(i) } }, label = { Text(label) }, enabled = !busy, maxLines = 6, modifier = Modifier.fillMaxWidth().testTag("decision-text-$i"))
        }
        if (declining) {
            OutlinedTextField(reason, { if (it.length <= 500) reason = it }, label = { Text("不答的原因（可选）") }, enabled = !busy, maxLines = 4, modifier = Modifier.fillMaxWidth().testTag("decision-reason"))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SecondaryButton("取消", enabled = !busy) { declining = false }
                PrimaryButton("确认不答", enabled = !busy) { send("decline", emptyList(), reason) }
            }
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                if (!card.notice) SecondaryButton("不答了", enabled = !busy) { declining = true }
                val seen = card.notice && values.all { it.isBlank() }
                PrimaryButton(if (seen) "知道了" else "发送回答", "decision-send", !busy && (seen || values.all { it.isNotBlank() })) {
                    send(if (seen) "seen" else "answer", values.toList(), "")
                }
            }
        }
    }
}
