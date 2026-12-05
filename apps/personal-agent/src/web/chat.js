// Sends local text turns and keeps credentials out of browser storage.

const form = document.getElementById("chat");
const token = form.elements.namedItem("token");
const session = form.elements.namedItem("session");
const projectId = form.elements.namedItem("projectId");
const message = form.elements.namedItem("message");
const taskKind = form.elements.namedItem("taskKind");
const sources = form.elements.namedItem("sources");
const sourcePicker = document.getElementById("source-picker");
const send = form.querySelector("button");
const status = document.getElementById("status");
const history = document.getElementById("history");
const approvals = document.getElementById("approvals");
const memoryEditor = document.getElementById("memory-editor");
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

taskKind.addEventListener("change", () => {
	sourcePicker.hidden = taskKind.value !== "java-research" && taskKind.value !== "repo-research";
});

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const prompt = message.value;
	if (!prompt.trim()) {
		status.textContent = errors.invalid_message;
		return;
	}
	send.disabled = true;
	taskKind.disabled = true;
	token.readOnly = session.readOnly = projectId.readOnly = message.readOnly = sources.readOnly = true;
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
			approvals.prepend(approvalRow(result.approval));
		} else {
			append("Pi", result.reply);
		}
		message.value = "";
		status.textContent = "消息已完成。复制会话 ID 可在下次续接。";
	} catch (error) {
		status.textContent = error.message;
	} finally {
		token.readOnly = session.readOnly = projectId.readOnly = message.readOnly = sources.readOnly = false;
		taskKind.disabled = false;
		send.disabled = false;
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
		status.textContent = "记忆已保存。";
	} catch (error) {
		status.textContent = error.message;
	}
});
document.getElementById("refresh-memories").addEventListener("click", async () => {
	try {
		await refreshMemories();
	} catch (error) {
		status.textContent = error.message;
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
			status.textContent = error.message;
		}
	});
	remove.addEventListener("click", async () => {
		try {
			await request(`/v1/memories/${entry.id}`, "DELETE");
			if (editingMemory?.id === entry.id) memoryEditor.reset();
			row.remove();
			status.textContent = "记忆已删除。";
		} catch (error) {
			status.textContent = error.message;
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

session.addEventListener("change", () => history.replaceChildren());
token.addEventListener("change", async () => {
	if (!token.value.trim()) return;
	try {
		await refreshDailyIntelligence();
	} catch (error) {
		dailyStatus.textContent = error.message;
	}
});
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
document.getElementById("save-video-threshold").addEventListener("click", async () => {
	try {
		const result = await request("/v1/daily-intelligence/settings", "PUT", { threshold: Number(videoThreshold.value) });
		videoThreshold.value = result.threshold;
		dailyStatus.textContent = `观看提醒阈值已保存为 ${result.threshold} 分。`;
	} catch (error) {
		dailyStatus.textContent = error.message;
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

async function refreshDailyIntelligence() {
	const [settings] = await Promise.all([
		request("/v1/daily-intelligence/settings", "GET"),
		refreshDailyReports(),
	]);
	videoThreshold.value = settings.threshold;
}

async function refreshDailyReports() {
	const result = await request("/v1/daily-intelligence/reports?limit=30", "GET");
	dailyReports.replaceChildren(...result.reports.map(dailyReportRow));
}

function dailyReportRow(report) {
	const row = document.createElement("li");
	const details = document.createElement("details");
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
		const result = await request("/v1/approvals", "GET");
		approvals.replaceChildren(...result.approvals.map(approvalRow));
		if (result.approvals.length === 0) status.textContent = "暂无日历审批。";
	} catch (error) {
		status.textContent = error.message;
	}
});

function post(path, value) {
	return request(path, "POST", value);
}

async function request(path, method, value) {
	const response = await fetch(path, {
		method,
		headers: { authorization: `Bearer ${token.value}`, "content-type": "application/json" },
		body: JSON.stringify(value),
	});
	const result = await response.json();
	if (!response.ok) throw new Error(errors[result.error] ?? "请求失败。");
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
			status.textContent = error.message;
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
	name.textContent = author;
	content.textContent = text;
	row.append(name, content);
	history.append(row);
}

function localDateTimeValue(timestamp) {
	const date = new Date(timestamp);
	return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
