// Covers recent GitHub repository selection and commit evidence with mocked REST responses.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubSource } from "../src/github-intelligence.ts";

const reportDate = "2026-12-04";

test("selects at most three recent non-fork projects and includes latest commit evidence", async () => {
	const requests: URL[] = [];
	const fetcher: typeof fetch = async (input) => {
		const url = new URL(input.toString());
		requests.push(url);
		if (url.pathname === "/search/repositories") {
			assert.equal(url.searchParams.get("sort"), "updated");
			assert.equal(url.searchParams.get("per_page"), "30");
			assert.match(url.searchParams.get("q") ?? "", /pushed:>=2026-11-27/);
			return Response.json({ items: [
				repository("alpha/agent", { description: "Agent memory engine", topics: ["agent", "memory"] }),
				repository("beta/mcp", { description: "MCP tool router", topics: ["mcp"] }),
				repository("gamma/workflow", { description: "LLM workflow runtime", topics: ["llm", "workflow"] }),
				repository("delta/agent", { description: "Another agent project", topics: ["agent"] }),
			] });
		}
		return Response.json([{
			commit: {
				message: `Add ${url.pathname.split("/")[3]} feature\nwith tests`,
				committer: { date: "2026-12-03T08:00:00Z" },
			},
		}]);
	};
	const result = await createGitHubSource(fetcher)(reportDate);
	assert.equal(result.kind, "ready");
	if (result.kind !== "ready") return;
	assert.deepEqual(result.items.map(({ name }) => name), ["alpha/agent", "beta/mcp", "gamma/workflow"]);
	assert.equal(result.items.length, 3);
	assert.match(result.items[0].recentChange, /2026-12-03：Add agent feature with tests/);
	assert.match(result.items[0].reference, /记忆/);
	assert.match(result.items[1].reference, /MCP/);
	assert.equal(requests.length, 4);
});

test("returns empty for old or fork-only matches", async () => {
	const fetcher: typeof fetch = async () => Response.json({ items: [
		repository("old/agent", { createdAt: "2026-01-01T00:00:00Z", pushedAt: "2026-11-01T00:00:00Z" }),
		repository("fork/agent", { fork: true }),
	] });
	assert.deepEqual(await createGitHubSource(fetcher)(reportDate), {
		kind: "empty",
		reason: "近 7 天没有符合主题的公开项目。",
	});
});

test("reports GitHub API failures without exposing response details", async () => {
	const result = await createGitHubSource(async () => new Response("private failure", { status: 403 }))(reportDate);
	assert.deepEqual(result, { kind: "failed", reason: "GitHub API 返回 HTTP 403。" });
});

function repository(
	fullName: string,
	overrides: {
		description?: string;
		topics?: string[];
		createdAt?: string;
		pushedAt?: string;
		fork?: boolean;
	} = {},
): object {
	return {
		full_name: fullName,
		html_url: `https://github.com/${fullName}`,
		created_at: overrides.createdAt ?? "2026-01-01T00:00:00Z",
		pushed_at: overrides.pushedAt ?? "2026-12-03T08:00:00Z",
		description: overrides.description ?? "AI agent",
		topics: overrides.topics ?? ["agent"],
		fork: overrides.fork ?? false,
	};
}
