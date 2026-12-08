// Presents the local Agent workspace and sends authenticated text turns.

const form = document.getElementById("chat");
const token = document.getElementById("token");
const connectForm = document.getElementById("connect-form");
const disconnect = document.getElementById("disconnect");
const connectionState = document.getElementById("connection-state");
const connectionFeedback = document.getElementById("connection-feedback");
const activity = document.getElementById("activity");
const attention = document.getElementById("attention");
const conversations = document.getElementById("conversations");
const newChat = document.getElementById("new-chat");
const quickForm = document.getElementById("quick-chat");
const quickMessage = document.getElementById("quick-message");
const quickStatus = document.getElementById("quick-status");
const shanghaiDateTime = new Intl.DateTimeFormat("zh-CN", {
	timeZone: "Asia/Shanghai", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const session = form.elements.namedItem("session");
const projectId = form.elements.namedItem("projectId");
const message = form.elements.namedItem("message");
const taskKind = form.elements.namedItem("taskKind");
const sources = form.elements.namedItem("sources");
const sourcePicker = document.getElementById("source-picker");
const send = form.querySelector("button[type=submit]");
const status = document.getElementById("status");
const history = document.getElementById("history");
const approvals = document.getElementById("approvals");
const approvalStatus = document.getElementById("approval-status");
const memoryEditor = document.getElementById("memory-editor");
const memoryStatus = document.getElementById("memory-status");
const memoryList = document.getElementById("memories");
const memoryCandidates = document.getElementById("memory-candidates");
const memoryCandidateStatus = document.getElementById("memory-candidate-status");
const memorySummaryStatus = document.getElementById("memory-summary-status");
const memorySummary = document.getElementById("memory-summary");
const dailyReports = document.getElementById("daily-reports");
const dailyStatus = document.getElementById("daily-status");
const videoThreshold = document.getElementById("video-threshold");
const bilibiliSession = document.getElementById("bilibili-session");
let editingMemory;
let currentView;
let connected = false;
let refreshing = false;
let connectionRevision = 0;

const memoryKindLabels = {
	profile: "用户画像",
	semantic: "知识记忆",
	episodic: "事件记忆",
	procedural: "程序性记忆",
};
const memorySourceTypeLabels = { user: "用户", source: "源码", answer: "回答", trajectory: "执行轨迹" };

const errors = {
	unauthorized: "令牌无效。",
	session_not_found: "会话不存在。清空会话 ID 可新建会话。",
	session_busy: "会话正在处理另一条消息。",
	project_mismatch: "此会话已绑定其他项目。请创建新会话。",
	invalid_message: "请输入消息。",
	message_too_large: "消息超过长度限制。",
	turn_failed: "本轮执行失败。请检查网关和 Pi 的模型配置。",
	daily_report_not_found: "未找到该日期的日报。",
	invalid_report_limit: "日报历史数量必须为 1 到 100。",
	invalid_video_threshold: "观看提醒阈值必须是 0 到 100 的整数。",
	bilibili_browser_unavailable: "无法启动 Chrome。请安装 Chrome，或设置 BILIBILI_CHROME_PATH。",
	repository_not_configured: "网关启动时需通过 --repository 指定仓库。",
	invalid_source: "请使用仓库内受支持的源码相对路径。",
	invalid_memory: "请填写标题和内容。知识记忆和事件记忆需要项目 ID。",
	invalid_memory_reason: "修改原因最多 200 个字符，且不能为空。",
	memory_not_found: "记忆不存在。",
	memory_candidate_not_found: "未找到该记忆候选。",
	memory_version_conflict: "记忆已被其他操作修改。请刷新后重新编辑。",
	source_unavailable: "读取文件失败。请检查路径和读取权限。",
	source_too_large: "单个源码文件不能超过 32 KiB。",
};

taskKind.addEventListener("change", updateSourcePicker);
newChat.addEventListener("click", () => {
	resetConversation();
	message.focus();
});
quickForm.addEventListener("submit", (event) => {
	event.preventDefault();
	if (!quickMessage.value.trim()) return;
	if (!connected) {
		openView("settings");
		token.focus();
		return;
	}
	if (send.disabled) {
		quickStatus.textContent = "上一条消息仍在处理。";
		return;
	}
	resetConversation();
	message.value = quickMessage.value;
	quickMessage.value = "";
	quickStatus.textContent = "";
	openView("chat");
	form.requestSubmit();
});

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const prompt = message.value;
	if (!prompt.trim()) {
		status.textContent = errors.invalid_message;
		return;
	}
	if (!connected) {
		openView("settings");
		token.focus();
		return;
	}
	send.disabled = true;
	newChat.disabled = true;
	disconnect.disabled = true;
	taskKind.disabled = true;
	session.readOnly = projectId.readOnly = message.readOnly = sources.readOnly = true;
	setConnection("working");
	status.textContent = "正在处理…";
	try {
		if (!session.value.trim()) {
			session.value = (await post("/v1/sessions")).sessionId;
		}
		const result = await post(`/v1/sessions/${encodeURIComponent(session.value.trim())}/messages`, {
			message: prompt,
			taskKind: taskKind.value,
			projectId: projectId.value.trim() || undefined,
			sourcePaths: taskKind.value === "java-research" || taskKind.value === "repo-research"
				? sources.value.split(/\r?\n/).map((path) => path.trim()).filter(Boolean)
				: [],
		});
		append("你", prompt);
		if (result.approval) {
			append("Pi", "日程已进入审批列表。");
			status.replaceChildren("日程已进入审批列表。 ", link("查看审批", openApprovals));
		} else {
			append("Pi", result.reply);
			status.textContent = "";
		}
		message.value = "";
		await refreshConversations();
	} catch (error) {
		status.textContent = error.message;
	} finally {
		session.readOnly = projectId.readOnly = message.readOnly = sources.readOnly = false;
		taskKind.disabled = false;
		send.disabled = false;
		newChat.disabled = false;
		disconnect.disabled = false;
		void refreshWorkspace();
	}
});
memoryEditor.addEventListener("reset", () => { editingMemory = undefined; });
memoryEditor.addEventListener("submit", async (event) => {
	event.preventDefault();
	const fields = Object.fromEntries(new FormData(memoryEditor));
	const expiration = fields.expiresAt.trim();
	const draft = {
		...fields,
		projectId: fields.projectId.trim() || null,
		taskKind: fields.taskKind || null,
		expiresAt: expiration === "" ? null : Date.parse(expiration),
	};
	try {
		if (editingMemory === undefined) await post("/v1/memories", draft);
		else await request(`/v1/memories/${editingMemory.id}`, "PUT", {
			...draft, sourceType: editingMemory.sourceType, sourceRef: editingMemory.sourceRef,
			sourceQuote: editingMemory.sourceQuote, sourceRevision: editingMemory.sourceRevision,
			version: editingMemory.version, reason: fields.reason.trim() || "用户编辑",
		});
		memoryEditor.reset();
		await refreshMemories();
		memoryStatus.textContent = "记忆已保存。";
	} catch (error) {
		memoryStatus.textContent = error.message;
	}
});
document.getElementById("refresh-memories").addEventListener("click", async () => {
	try {
		await refreshMemories();
	} catch (error) {
		memoryStatus.textContent = error.message;
	}
});
document.getElementById("generate-memory-summary").addEventListener("click", async () => {
	const query = new URLSearchParams({ taskKind: taskKind.value });
	if (projectId.value.trim() !== "") query.set("projectId", projectId.value.trim());
	try {
		const result = await request("/v1/memory-summary?" + query, "GET");
		memorySummary.textContent = result.summary.text;
		memorySummaryStatus.textContent = "摘要已生成，并缓存到当前记忆索引版本。";
	} catch (error) {
		memorySummaryStatus.textContent = error.message;
	}
});
document.getElementById("refresh-memory-candidates").addEventListener("click", async () => {
	try {
		const { candidates } = await request("/v1/memory-candidates", "GET");
		memoryCandidates.replaceChildren(...candidates.map(memoryCandidateRow));
		memoryCandidateStatus.textContent = candidates.length === 0 ? "暂无待确认的记忆。" : `${candidates.length} 条记忆待确认。`;
	} catch (error) {
		memoryCandidateStatus.textContent = error.message;
	}
});

function memoryCandidateRow(candidate) {
	const row = document.createElement("li");
	const title = document.createElement("strong");
	const detail = document.createElement("p");
	const approve = document.createElement("button");
	const reject = document.createElement("button");
	const { draft, evidence } = candidate;
	title.textContent = draft.title;
	const conflicts = candidate.conflicts.map(({ kind, content }) =>
		(kind === "pending_candidate" ? "待确认候选" : "已批准记忆") + "：" + content);
	const skillEvidence = draft.kind === "procedural"
		? `\n验证记录：\n${(evidence.supportingRuns ?? []).map(({ traceId, quote }) => `轨迹 ${traceId}：${quote}`).join("\n")}`
		: "";
	detail.textContent = `${memoryKindLabels[draft.kind]} · 项目 ${draft.projectId}\n${draft.content}\n来源：${evidence.label}\n原文：${evidence.quote}\n轨迹：${candidate.traceId}${skillEvidence}` +
		(conflicts.length === 0 ? "" : `\n可能存在同范围内容冲突：\n${conflicts.join("\n")}`);
	approve.textContent = draft.kind === "procedural" ? "保存为技能记忆" : "保存为记忆";
	reject.textContent = "拒绝";
	const decide = async (decision) => {
		approve.disabled = reject.disabled = true;
		try {
			const updated = await request(`/v1/memory-candidates/${encodeURIComponent(candidate.id)}`, "PUT", { decision });
			row.remove();
			memoryCandidateStatus.textContent = updated.status === "approved"
				? draft.kind === "procedural" ? "已保存为技能记忆。" : "已保存为长期记忆。"
				: "已拒绝该候选。";
			if (updated.status === "approved") await refreshMemories();
		} catch (error) {
			memoryCandidateStatus.textContent = error.message;
			approve.disabled = reject.disabled = false;
		}
	};
	approve.addEventListener("click", () => void decide("approve"));
	reject.addEventListener("click", () => void decide("reject"));
	row.append(title, detail, approve, reject);
	return row;
}

async function refreshMemories() {
	const [result, usageResult] = await Promise.all([
		request("/v1/memories", "GET"),
		request("/v1/memory-usage?limit=1000", "GET"),
	]);
	const usageByVersion = new Map(usageResult.usage.map((usage) => [`${usage.memoryId}\u0000${usage.version}`, usage]));
	memoryList.replaceChildren(...result.memories.map((entry) => memoryRow(entry,
		usageByVersion.get(`${entry.id}\u0000${entry.version}`))));
}

function memoryRow(entry, usage) {
	const row = document.createElement("li");
	const title = document.createElement("strong");
	title.textContent = entry.title;
	const detail = document.createElement("p");
	detail.textContent = `${memoryKindLabels[entry.kind]} · 项目：${entry.projectId ?? "全部"} · 版本 ${entry.version}\n${entry.content}` +
		`${entry.source ? `\n来源：${entry.source}` : ""}\n证据类型：${memorySourceTypeLabels[entry.sourceType]}` +
		`${entry.sourceQuote ? `\n证据摘录：${entry.sourceQuote}` : ""}` +
		`${entry.sourceRevision ? `\n仓库版本：${entry.sourceRevision}` : ""}` +
		`\n检索 ${usage?.retrievalCount ?? 0} 次 · 已评审 ${usage?.reviewedCount ?? 0} 次 · 接受 ${usage?.acceptedCount ?? 0} 次 · 需纠正 ${usage?.needsCorrectionCount ?? 0} 次 · 缺少证据 ${usage?.missingEvidenceCount ?? 0} 次`;
	const edit = document.createElement("button");
	const showHistory = document.createElement("button");
	const revisions = document.createElement("ol");
	const remove = document.createElement("button");
	edit.textContent = "编辑";
	showHistory.textContent = "查看版本历史";
	remove.textContent = "删除";
	edit.addEventListener("click", () => {
		editingMemory = entry;
		document.getElementById("memory-editor-options").open = true;
		for (const key of ["kind", "projectId", "taskKind", "title", "content", "source", "reason"]) {
			memoryEditor.elements.namedItem(key).value = entry[key] ?? "";
		}
		memoryEditor.elements.namedItem("expiresAt").value =
			entry.expiresAt === null ? "" : localDateTimeValue(entry.expiresAt);
		memoryEditor.elements.namedItem("title").focus();
	});
	showHistory.addEventListener("click", async () => {
		try {
			const result = await request(`/v1/memories/${encodeURIComponent(entry.id)}/revisions`, "GET");
			revisions.replaceChildren(...result.revisions.map(memoryRevisionRow));
			showHistory.after(revisions);
		} catch (error) {
			memoryStatus.textContent = error.message;
		}
	});
	remove.addEventListener("click", async () => {
		try {
			await request(`/v1/memories/${entry.id}`, "DELETE");
			if (editingMemory?.id === entry.id) memoryEditor.reset();
			row.remove();
			memoryStatus.textContent = "记忆已删除。";
		} catch (error) {
			memoryStatus.textContent = error.message;
		}
	});
	detail.textContent += entry.expiresAt === null
		? "\n过期时间：长期有效"
		: "\n过期时间：" + new Date(entry.expiresAt).toLocaleString("zh-CN");
	row.append(title, detail, edit, showHistory, remove);
	return row;
}

function memoryRevisionRow(revision) {
	const row = document.createElement("li");
	const title = document.createElement("strong");
	const detail = document.createElement("p");
	title.textContent = `v${revision.version} · ${memoryKindLabels[revision.kind]} · ${revision.reason}`;
	detail.textContent = `${revision.title}\n${revision.content}\n来源类型：${memorySourceTypeLabels[revision.sourceType]}` +
		`${revision.sourceQuote ? `\n证据摘录：${revision.sourceQuote}` : ""}` +
		`${revision.sourceRevision ? `\n仓库版本：${revision.sourceRevision}` : ""}` +
		`\n修改时间：${new Date(revision.changedAt).toLocaleString("zh-CN")}`;
	detail.textContent += revision.expiresAt === null
		? "\n过期时间：长期有效"
		: "\n过期时间：" + new Date(revision.expiresAt).toLocaleString("zh-CN");
	row.append(title, detail);
	return row;
}

session.addEventListener("change", () => void openConversation(session.value.trim()));
connectForm.addEventListener("submit", async (event) => {
	event.preventDefault();
	const button = connectForm.querySelector("button");
	button.disabled = true;
	connectionFeedback.textContent = "正在连接…";
	try {
		await request("/v1/web-connect", "POST", undefined, token.value.trim());
		token.value = "";
		connectionFeedback.textContent = "";
		openView("today");
		await refreshWorkspace();
	} catch (error) {
		connectionFeedback.textContent = error.message;
	} finally {
		button.disabled = false;
	}
});
disconnect.addEventListener("click", async () => {
	disconnect.disabled = true;
	try {
		await request("/v1/web-connect", "DELETE");
		setDisconnected("pair");
		token.focus();
	} catch (error) {
		connectionFeedback.textContent = error.message;
	} finally {
		disconnect.disabled = false;
	}
});

const navigation = [...document.querySelectorAll("[data-view]")];
window.addEventListener("hashchange", selectView);
document.addEventListener("visibilitychange", () => {
	if (!document.hidden) void refreshWorkspace();
});
setInterval(() => {
	if (!document.hidden) void refreshWorkspace();
}, 15_000);
selectView();
void refreshWorkspace();

function openView(view) {
	location.hash = view;
	selectView();
}

function selectView() {
	const selected = navigation.find((item) => item.hash === location.hash) ?? navigation[0];
	const view = selected.dataset.view;
	if (view === currentView) return;
	currentView = view;
	for (const item of navigation) {
		document.getElementById(`view-${item.dataset.view}`).hidden = item !== selected;
		if (item === selected) item.setAttribute("aria-current", "page");
		else item.removeAttribute("aria-current");
	}
	document.getElementById("connect-callout").hidden = connected || view === "settings";
	window.scrollTo(0, 0);
	if (connected && view === "today") void refreshWorkspace();
	else if (connected) void loadView(view);
}

async function loadView(view) {
	try {
		if (view === "chat") await refreshConversations();
		if (view === "tasks") await Promise.all([refreshDailyReports(), refreshApprovals()]);
		if (view === "settings") {
			const { threshold } = await request("/v1/daily-intelligence/settings", "GET");
			videoThreshold.value = threshold;
		}
	} catch (error) {
		const output = view === "tasks" ? dailyStatus : view === "chat" ? status : connectionFeedback;
		output.textContent = error.message;
	}
}

async function refreshWorkspace() {
	if (refreshing) return;
	refreshing = true;
	const revision = connectionRevision;
	const date = document.getElementById("workspace-date");
	date.textContent = new Date().toLocaleDateString("zh-CN", {
		timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "long",
	});
	try {
		const snapshot = await request("/v1/status", "GET", undefined, undefined, AbortSignal.timeout(4000));
		if (revision !== connectionRevision) return;
		const wasConnected = connected;
		connected = true;
		setConnection(snapshot.working || send.disabled ? "working" : snapshot.pendingApprovals > 0 ? "attention" : "idle");
		const next = snapshot.nextDailyAt === null ? "当前没有已启用的日报计划。" : `下次运行 · ${shanghaiDateTime.format(snapshot.nextDailyAt)}`;
		document.getElementById("next-daily").textContent = next;
		document.getElementById("daily-schedule").textContent = next;
		if (!wasConnected) void loadView(currentView);
		if (currentView !== "today") return;
		const [daily, calendar, notices] = await Promise.all([
			request("/v1/daily-intelligence/reports?limit=1", "GET"),
			request("/v1/approvals", "GET"),
			request("/v1/notifications", "GET"),
		]);
		if (revision === connectionRevision) renderOverview(snapshot, daily.reports, calendar.approvals, notices.notifications);
	} catch (error) {
		if (revision !== connectionRevision) return;
		if (error.status === 401) setDisconnected("pair");
		else setDisconnected("offline");
	} finally {
		refreshing = false;
	}
}

function setConnection(state) {
	const labels = { idle: "在线 · 待命", working: "在线 · 运行中", attention: "在线 · 待确认", pair: "待连接", offline: "服务离线" };
	if (connectionState.dataset.state !== state) {
		connectionState.dataset.state = state;
		connectionState.textContent = labels[state];
	}
	connectForm.hidden = connected;
	disconnect.hidden = !connected;
	document.getElementById("connection-detail").textContent = connected ? "当前浏览器已连接本机 Agent。" : "输入本机网关令牌以连接 Pi。";
	document.getElementById("connect-callout").hidden = connected || currentView === "settings";
	document.getElementById("connect-callout-text").textContent = state === "offline"
		? "本机后台服务暂时不可达。" : "连接 Pi 后可查看任务进展并发起对话。";
}

function setDisconnected(state) {
	if (connected || connectionState.dataset.state !== state) connectionRevision++;
	connected = false;
	setConnection(state);
	if (state !== "pair") return;
	resetConversation();
	for (const list of [activity, attention, conversations, approvals, dailyReports, memoryList, memoryCandidates, memorySummary]) list.replaceChildren();
	document.getElementById("conversations-empty").hidden = false;
	showEmpty("activity-empty", true, "连接后查看日报和后台任务结果。");
	showEmpty("attention-empty", true, "连接后查看待审批事项。");
}

function renderOverview(snapshot, reports, calendar, notifications) {
	const daily = reports[0];
	const rows = [];
	if (snapshot.lastDailyStatus === "queued" || snapshot.lastDailyStatus === "running" || snapshot.lastDailyStatus === "failed") {
		const labels = { queued: "排队中", running: "正在生成", failed: "最近一次运行失败" };
		rows.push(feedRow("AI / Agent 日报", labels[snapshot.lastDailyStatus], link("查看", () => openView("tasks"))));
	}
	if (daily) rows.push(feedRow("AI / Agent 日报已完成", shanghaiDateTime.format(daily.generatedAt), link("查看", () => void openReport(daily.date))));
	for (const item of notifications.filter(({ eventId }) => !eventId.startsWith("approval:")).slice(-3).reverse()) {
		if (daily && item.eventId === snapshot.lastDailyEventId) continue;
		const text = item.message.replace(/\s+/g, " ");
		rows.push(feedRow(text.length > 110 ? `${text.slice(0, 110)}…` : text, shanghaiDateTime.format(item.createdAt), link("标为已读", async () => {
			try {
				await post(`/v1/notifications/${encodeURIComponent(item.eventId)}/acknowledge`);
				await refreshWorkspace();
			} catch (error) {
				quickStatus.textContent = error.message;
			}
		})));
	}
	activity.replaceChildren(...rows);
	showEmpty("activity-empty", rows.length === 0, "还没有可以查看的任务结果。");
	const pending = calendar.filter((item) => item.status === "pending" && item.expiresAt > Date.now()).slice(0, 4);
	attention.replaceChildren(...pending.map((item) => feedRow(item.action.draft.title, "Outlook 日程待确认", link("审阅", openApprovals))));
	showEmpty("attention-empty", pending.length === 0, "没有待审批事项。");
}

function showEmpty(id, visible, text) {
	const element = document.getElementById(id);
	element.hidden = !visible;
	element.textContent = text;
}

function feedRow(title, detail, action) {
	const row = document.createElement("li");
	const copy = document.createElement("div");
	const heading = document.createElement("strong");
	const caption = document.createElement("p");
	heading.textContent = title;
	caption.textContent = detail;
	caption.className = "muted";
	copy.append(heading, caption);
	row.append(copy, action);
	return row;
}

function link(label, action) {
	const button = document.createElement("button");
	button.type = "button";
	button.textContent = label;
	button.addEventListener("click", action);
	return button;
}

function openApprovals() {
	openView("tasks");
	requestAnimationFrame(() => document.getElementById("calendar-approvals").scrollIntoView());
}

async function openReport(date) {
	openView("tasks");
	try {
		await refreshDailyReports();
		const report = document.getElementById(`report-${date}`);
		if (report !== null) {
			report.open = true;
			report.querySelector("summary").focus();
		}
	} catch (error) {
		dailyStatus.textContent = error.message;
	}
}

function updateSourcePicker() {
	sourcePicker.hidden = taskKind.value !== "java-research" && taskKind.value !== "repo-research";
}

function resetConversation() {
	form.reset();
	history.replaceChildren();
	status.textContent = "";
	updateSourcePicker();
	for (const row of conversations.querySelectorAll("button")) row.removeAttribute("aria-current");
}

async function refreshConversations() {
	const { conversations: recent } = await request("/v1/web-conversations", "GET");
	conversations.replaceChildren(...recent.map(({ id, title }) => {
		const row = document.createElement("li");
		const button = link(title.trim(), () => { if (!send.disabled) void openConversation(id); });
		if (id === session.value) button.setAttribute("aria-current", "true");
		row.append(button);
		return row;
	}));
	document.getElementById("conversations-empty").hidden = recent.length > 0;
}

async function openConversation(id) {
	if (id === session.value && id === "") {
		resetConversation();
		return;
	}
	session.value = id;
	projectId.value = "";
	sources.value = "";
	history.replaceChildren();
	try {
		const { turns } = await request(`/v1/web-conversations/${encodeURIComponent(id)}`, "GET");
		if (session.value !== id) return;
		for (const { prompt, reply } of turns) {
			append("你", prompt);
			append("Pi", reply);
		}
		status.textContent = "";
		await refreshConversations();
	} catch (error) {
		status.textContent = error.message;
	}
}

document.getElementById("run-daily-report").addEventListener("click", async (event) => {
	const button = event.currentTarget;
	button.disabled = true;
	dailyStatus.textContent = "已加入本地事件队列，等待日报完成…";
	try {
		const queued = await post("/v1/daily-intelligence/run");
		for (let attempt = 0; attempt < 180; attempt++) {
			const result = await request(`/v1/events/${encodeURIComponent(queued.id)}`, "GET");
			if (result.status === "completed") {
				await refreshDailyReports();
				dailyStatus.textContent = "日报已生成并进入本地 Outbox。";
				return;
			}
			if (result.status === "failed") {
				dailyStatus.textContent = `日报任务失败：${result.error ?? "未知错误"}`;
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		dailyStatus.textContent = "日报仍在生成；稍后刷新历史即可查看结果。";
	} catch (error) {
		dailyStatus.textContent = error.message;
	} finally {
		button.disabled = false;
	}
});
document.getElementById("refresh-daily-reports").addEventListener("click", async () => {
	try {
		await refreshDailyReports();
		dailyStatus.textContent = dailyReports.childElementCount === 0 ? "暂无日报记录。" : "日报历史已刷新。";
	} catch (error) {
		dailyStatus.textContent = error.message;
	}
});
document.getElementById("threshold-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const output = document.getElementById("threshold-status");
	try {
		const result = await request("/v1/daily-intelligence/settings", "PUT", { threshold: Number(videoThreshold.value) });
		videoThreshold.value = result.threshold;
		output.textContent = `观看提醒阈值已保存为 ${result.threshold} 分。`;
	} catch (error) {
		output.textContent = error.message;
	}
});
document.getElementById("open-bilibili-login").addEventListener("click", async () => {
	try {
		await post("/v1/daily-intelligence/bilibili/login");
		bilibiliSession.textContent = "登录窗口已打开，请在 Chrome 中手动登录。";
	} catch (error) {
		bilibiliSession.textContent = error.message;
	}
});
document.getElementById("check-bilibili-session").addEventListener("click", async () => {
	try {
		const result = await request("/v1/daily-intelligence/bilibili/session", "GET");
		bilibiliSession.textContent = result.loggedIn ? "已登录。" : "尚未登录。";
	} catch (error) {
		bilibiliSession.textContent = error.message;
	}
});

async function refreshDailyReports() {
	const result = await request("/v1/daily-intelligence/reports?limit=30", "GET");
	const open = new Set([...dailyReports.querySelectorAll("details[open]")].map((item) => item.id));
	dailyReports.replaceChildren(...result.reports.map(dailyReportRow));
	for (const details of dailyReports.querySelectorAll("details")) details.open = open.has(details.id);
	if (result.reports.length === 0) dailyStatus.textContent = "暂无日报记录。";
}

function dailyReportRow(report) {
	const row = document.createElement("li");
	const details = document.createElement("details");
	details.id = `report-${report.date}`;
	const summary = document.createElement("summary");
	const content = document.createElement("pre");
	summary.textContent = `${report.date} · ${new Date(report.generatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`;
	content.textContent = report.text;
	details.append(summary, content);
	row.append(details);
	return row;
}

document.getElementById("refresh-approvals").addEventListener("click", async () => {
	try {
		await refreshApprovals();
	} catch (error) {
		approvalStatus.textContent = error.message;
	}
});

async function refreshApprovals() {
	const result = await request("/v1/approvals", "GET");
	approvals.replaceChildren(...result.approvals.map(approvalRow));
	approvalStatus.textContent = result.approvals.length === 0 ? "暂无日历审批。" : "";
}

function post(path, value) {
	return request(path, "POST", value);
}

async function request(path, method, value, bearer, signal) {
	const response = await fetch(path, {
		method,
		headers: {
			...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
			"content-type": "application/json",
		},
		body: JSON.stringify(value),
		signal,
	});
	const result = await response.json();
	if (!response.ok) throw Object.assign(new Error(errors[result.error] ?? "请求失败。"), { status: response.status });
	return result;
}

function approvalRow(approval) {
	const row = document.createElement("li");
	const title = document.createElement("strong");
	title.textContent = approval.action.draft.title;
	const detail = document.createElement("p");
	const { draft, target } = approval.action;
	const states = {
		pending: "待审批", approved: "已批准，等待执行", executing: "写入中", completed: "已创建",
		rejected: "已拒绝", expired: "已过期", uncertain: "结果待确认", revoked: "授权已变化",
	};
	detail.textContent = `${draft.start.replace("T", " ")} 至 ${draft.end.replace("T", " ")}（北京时间） · ${target.label} · ${states[approval.status]}`;
	row.append(title, detail);
	if (approval.status !== "pending") return row;
	const approve = document.createElement("button");
	const reject = document.createElement("button");
	approve.textContent = "批准创建";
	reject.textContent = "拒绝";
	const decide = async (decision) => {
		approve.disabled = reject.disabled = true;
		try {
			const updated = await request(`/v1/approvals/${encodeURIComponent(approval.id)}`, "PUT", { decision });
			row.replaceWith(approvalRow(updated));
		} catch (error) {
			approvalStatus.textContent = error.message;
			approve.disabled = reject.disabled = false;
		}
	};
	approve.addEventListener("click", () => void decide("approve"));
	reject.addEventListener("click", () => void decide("reject"));
	row.append(approve, reject);
	return row;
}

function append(author, text) {
	const row = document.createElement("li");
	const name = document.createElement("strong");
	const content = document.createElement("p");
	row.dataset.author = author === "你" ? "user" : "agent";
	name.textContent = author;
	content.textContent = text;
	row.append(name, content);
	history.append(row);
}

function localDateTimeValue(timestamp) {
	const date = new Date(timestamp);
	return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
