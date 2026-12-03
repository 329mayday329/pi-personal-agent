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
		const { reply } = await post(`/v1/sessions/${encodeURIComponent(session.value.trim())}/messages`, {
			message: prompt,
			taskKind: taskKind.value,
			sourcePaths: taskKind.value === "java-research"
				? sources.value.split(/\r?\n/).map((path) => path.trim()).filter(Boolean)
				: [],
		});
		append("你", prompt);
		append("Pi", reply);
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

async function post(path, value) {
	const response = await fetch(path, {
		method: "POST",
		headers: { authorization: `Bearer ${token.value}`, "content-type": "application/json" },
		body: JSON.stringify(value),
	});
	const result = await response.json();
	if (!response.ok) throw new Error(errors[result.error] ?? "请求失败。");
	return result;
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
