// Sends local text turns and keeps credentials out of browser storage.

const form = document.getElementById("chat");
const token = form.elements.namedItem("token");
const session = form.elements.namedItem("session");
const message = form.elements.namedItem("message");
const taskKind = form.elements.namedItem("taskKind");
const sources = form.elements.namedItem("sources");
const sourcePicker = document.getElementById("source-picker");
const send = form.querySelector("button");
const status = document.getElementById("status");
const history = document.getElementById("history");
const approvals = document.getElementById("approvals");

const errors = {
	unauthorized: "令牌无效。",
	session_not_found: "会话不存在。清空会话 ID 可新建会话。",
	session_busy: "会话正在处理另一条消息。",
	invalid_message: "请输入消息。",
	message_too_large: "消息超过长度限制。",
	turn_failed: "本轮执行失败。请检查网关和 Pi 的模型配置。",
	repository_not_configured: "网关启动时需通过 --repository 指定仓库。",
	invalid_source: "请使用仓库内的 Java 文件相对路径。",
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
	token.readOnly = session.readOnly = message.readOnly = sources.readOnly = true;
	status.textContent = "正在处理…";
	try {
		if (!session.value.trim()) {
			session.value = (await post("/v1/sessions")).sessionId;
		}
		const result = await post(`/v1/sessions/${encodeURIComponent(session.value.trim())}/messages`, {
			message: prompt,
			taskKind: taskKind.value,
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
		token.readOnly = session.readOnly = message.readOnly = sources.readOnly = false;
		taskKind.disabled = false;
		send.disabled = false;
	}
});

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
