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
let editingMemory;

const errors = {
	unauthorized: "令牌无效。",
	session_not_found: "会话不存在。清空会话 ID 可新建会话。",
	session_busy: "会话正在处理另一条消息。",
	project_mismatch: "此会话已绑定其他项目。请创建新会话。",
	invalid_message: "请输入消息。",
	message_too_large: "消息超过长度限制。",
	turn_failed: "本轮执行失败。请检查网关和 Pi 的模型配置。",
	repository_not_configured: "网关启动时需通过 --repository 指定仓库。",
	invalid_source: "请使用仓库内的 Java 文件相对路径。",
	invalid_memory: "请填写标题和内容。项目知识、进度和已交付结果需要项目 ID。",
	memory_version_conflict: "记忆已被其他操作修改。请刷新后重新编辑。",
	source_unavailable: "读取文件失败。请检查路径和读取权限。",
	source_too_large: "单个 Java 文件不能超过 32 KiB。",
};

taskKind.addEventListener("change", () => {
	sourcePicker.hidden = taskKind.value !== "java-research";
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
			sourcePaths: taskKind.value === "java-research"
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
	const draft = { ...fields, projectId: fields.projectId.trim() || null, taskKind: fields.taskKind || null };
	try {
		if (editingMemory === undefined) await post("/v1/memories", draft);
		else await request(`/v1/memories/${editingMemory.id}`, "PUT", { ...draft, version: editingMemory.version });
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

async function refreshMemories() {
	const result = await request("/v1/memories", "GET");
	memoryList.replaceChildren(...result.memories.map(memoryRow));
}

function memoryRow(entry) {
	const row = document.createElement("li");
	const title = document.createElement("strong");
	title.textContent = entry.title;
	const detail = document.createElement("p");
	detail.textContent = `项目：${entry.projectId ?? "全部"} · 版本 ${entry.version}\n${entry.content}${entry.source ? `\n来源：${entry.source}` : ""}`;
	const edit = document.createElement("button");
	const remove = document.createElement("button");
	edit.textContent = "编辑";
	remove.textContent = "删除";
	edit.addEventListener("click", () => {
		editingMemory = entry;
		for (const key of ["kind", "projectId", "taskKind", "title", "content", "source"]) {
			memoryEditor.elements.namedItem(key).value = entry[key] ?? "";
		}
		memoryEditor.elements.namedItem("title").focus();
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
	row.append(title, detail, edit, remove);
	return row;
}

session.addEventListener("change", () => history.replaceChildren());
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
