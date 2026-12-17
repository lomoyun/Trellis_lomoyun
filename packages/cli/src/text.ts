import { object, type JsonObject } from "@pinni/core";

function rows(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function taskLine(meta: JsonObject): string {
  const statuses: Record<string, string> = { draft: "草稿", doing: "进行中", blocked: "阻塞", done: "已完成", cancelled: "已取消" };
  return `${meta.id}  ${statuses[String(meta.status)]}  ${meta.title}`;
}

function sessionLine(session: JsonObject): string {
  return `${session.id}  ${object(session.actor).human}  ${session.task ?? "未绑定"}  ${session.view ?? "execute"}`;
}

function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join("、") || "无";
  if (value === undefined || value === null) return "无";
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${key}: ${show(item)}`).join("  ");
  return String(value);
}

function traceLines(content: string): string[] {
  const trace = object(JSON.parse(content));
  const evidence = trace.evidence ? object(trace.evidence) : trace;
  const lines = [`版本：${trace.revision}`];
  if (trace.type) lines.unshift(`${trace.type} · ${trace.at} · ${show(trace.actor)}\n${trace.summary}`);
  if (trace.collected) lines.push(`基线：${show(object(trace.collected).baseCommit)}`);
  if (evidence.files) lines.push(`申报文件：${show(evidence.files)}`);
  if (evidence.unverified) lines.push(`未验证：${show(evidence.unverified)}`);
  if (Array.isArray(evidence.reportedChecks) && evidence.reportedChecks.length) {
    lines.push("报告的检查：", ...evidence.reportedChecks.map((item) => `  - ${show(item)}`));
  }
  return lines;
}

export function formatText(data: JsonObject): string {
  const lines: string[] = [];
  if (data.error) {
    const error = object(data.error);
    return `错误 ${error.code}：${error.message}` + (error.currentRevision ? `\n当前版本：${error.currentRevision}` : "");
  }
  if (data.topic) return String(data.content);
  if (data.activeTasks) {
    lines.push(`登记用户：${data.user ?? "未登记"}`, `本地状态已被 Git 忽略：${data.localIgnored === null ? "无法确认" : data.localIgnored ? "是" : "否"}`,
      `提交授权：${show(data.policy)}`, `锁：${show(data.locks)}  未完成事务：${show(data.pendingTransactions)}`,
      `活动任务：${rows(data.activeTasks).length}`, ...rows(data.activeTasks).map(taskLine));
  }
  if (data.sessions) lines.push(`本地会话：${rows(data.sessions).length}`, ...rows(data.sessions).map(sessionLine));
  else if (data.actor) lines.push(sessionLine(data));
  else if (data.tasks) {
    lines.push(`任务：${rows(data.tasks).length}`, ...rows(data.tasks).map((task) => taskLine(object(task.meta))));
  } else if (data.sections) {
    if (data.task) lines.push(taskLine(object(data.task)), `版本：${object(data.task).revision}`);
    if (data.candidates) lines.push("候选任务", ...rows(data.candidates).map((item) => `${item.id}  ${item.title}`));
    for (const item of rows(data.sections)) {
      lines.push(`\n${item.path}`);
      if (item.content && /\.jsonl#\d+$/.test(String(item.path))) lines.push(...traceLines(String(item.content)));
      else lines.push(String(item.content ?? item.omitted));
    }
  } else if (data.meta || data.task) {
    const task = data.meta ? data : object(data.task);
    lines.push(taskLine(object(task.meta)), `版本：${task.revision}`);
    if (data.session) lines.push(`会话：${sessionLine(object(data.session))}`);
    else lines.push(String(task.prd), String(task.plan));
  } else if (data.event) {
    const event = object(data.event);
    lines.push(`已记录 ${event.task} / ${event.type}：${event.summary}`, `版本：${event.revision}`, `Git：${show(data.git)}`);
  } else if (data.results) {
    if (!rows(data.results).length) lines.push("没有找到匹配的资料。");
    for (const item of rows(data.results)) {
      lines.push(String(item.ref));
      if (item.superseded) lines.push(`已废弃，后继文档：${item.superseded_by ?? "未找到"}`);
      lines.push(item.stale ? "引用已过期，请重新检索。" : String(item.content));
      if (item.truncated) lines.push("已达字符预算。");
    }
    if (data.incomplete) lines.push("扫描达到上限，结果不完整。");
  } else if (data.changed || data.changes) {
    lines.push(data.changed ? `已更新：${show(data.changed)}` : `预览：${show(rows(data.changes).map((item) => item.path))}`);
    if (data.user) lines.push(`登记用户：${data.user}`);
    for (const conflict of (data.conflicts ?? []) as string[]) lines.push(`冲突：${conflict}`);
  } else if ("policy" in data) lines.push(`提交授权：${show(data.policy)}`);
  else if (data.revoked) lines.push("本地提交授权已撤销。");
  else if (data.platforms) lines.push(`可用平台：${rows(data.platforms).map((item) => item.id).join("、")}`);
  else if (data.state) lines.push(`事务 ${data.id}：${data.state}`);
  else lines.push(`计划：${data.plan}\n目标：${data.goal}`);
  for (const warning of (data.warnings ?? []) as string[]) lines.push(`提示：${warning}`);
  return lines.join("\n");
}
