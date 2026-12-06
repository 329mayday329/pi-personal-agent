// Provides a clearly labeled six-case fixture suite for exercising L1 task scoring.

import type { AgentTaskBenchmarkCase, AgentTaskBenchmarkSuite, TaskEvidence, TaskFact, TaskRequirement } from "./agent-task-evaluator.ts";
import type { PinnedSourceSnapshot } from "./agent-task-evaluator.ts";

const REVISION = "simulated-shortlink-main-v1";
const PROJECT_ID = "simulated-shortlink-main";

export const SIMULATED_AGENT_TASK_BENCHMARK: AgentTaskBenchmarkSuite = {
	id: "agent-task-simulated",
	version: "1.1.0",
	origin: "simulated",
	description: "六个模拟源码任务，用于验证 L1 评分流程；不是 shortlink-main 或 AfterSaleFlow-Agent 的真实仓库评测。",
	cases: [
		benchmarkCase(
			"sim-001-cache-ttl", "repo-research", "single-file-analysis", "basic", "train",
			"默认缓存过期时间是多少？",
			["只依据提供的源码证据作答。"],
			[
				fact(
					"cache-ttl",
					["默认缓存过期时间是 60 秒", "默认缓存 TTL 为 60 秒", "缓存的默认过期时间为 60 秒"],
					[evidence("src/CacheConfig.java", 3, "Duration.ofSeconds(60)")],
				),
			],
			[requirement("ttl-value", ["60 秒"])],
		),
		benchmarkCase(
			"sim-002-create-chain", "repo-research", "cross-module-call-chain", "intermediate", "train",
			"短链接创建请求从 Controller 到持久化经过哪些调用？",
			["按调用顺序回答，并引用每个关键步骤。"],
			[
				fact(
					"controller-service",
					["LinkController 调用 LinkService.create", "LinkController -> LinkService.create", "LinkController 将请求交给 LinkService.create"],
					[evidence("src/LinkController.java", 3, "linkService.create(request)")],
				),
				fact(
					"service-mapper",
					["LinkService 调用 LinkMapper.insert", "LinkService -> LinkMapper.insert", "LinkService 将数据交给 LinkMapper.insert"],
					[evidence("src/LinkService.java", 4, "linkMapper.insert(link)")],
				),
			],
			[
				requirement("controller-entry", ["LinkController"]),
				requirement("persistence-end", ["LinkMapper"]),
			],
		),
		benchmarkCase(
			"sim-003-kafka-flow", "repo-research", "architecture-analysis", "intermediate", "validation",
			"说明短链创建事件如何从业务服务流转到异步统计处理。",
			["明确 Topic 名称、生产者和消费者职责。"],
			[
				fact(
					"event-topic",
					["生产者将事件发送到 link-created Topic", "LinkEventPublisher 将事件发送到 link-created Topic", "生产者使用 link-created Topic 发布事件"],
					[evidence("src/event/LinkEventPublisher.java", 3, "kafkaTemplate.send(\"link-created\", event)")],
				),
				fact(
					"consumer-topic",
					["消费者监听 link-created Topic", "LinkCreatedConsumer 监听 link-created Topic"],
					[evidence("src/event/LinkCreatedConsumer.java", 3, "@KafkaListener(topics = \"link-created\")")],
				),
				fact(
					"consumer-service",
					["消费者把事件交给统计服务处理", "消费者将事件交给 statisticsService.apply 处理", "statisticsService.apply(event) 处理该事件"],
					[evidence("src/event/LinkCreatedConsumer.java", 4, "statisticsService.apply(event)")],
				),
			],
			[
				requirement("name-topic", ["link-created"]),
				requirement("explain-consumer", ["消费者", "consumer"]),
			],
		),
		benchmarkCase(
			"sim-004-topic-mismatch", "repo-research", "multi-step-debugging", "advanced", "validation",
			"短链跳转后的统计没有更新。根据模拟源码找出最可能的消息链路断点。",
			["区分源码观察与故障推断。"],
			[
				fact(
					"publisher-topic",
					["发布端使用 redirect_event Topic", "RedirectEventPublisher 使用 redirect_event Topic"],
					[evidence("src/event/RedirectEventPublisher.java", 3, "kafkaTemplate.send(\"redirect_event\", event)")],
				),
				fact(
					"consumer-topic",
					["消费者监听 redirected Topic", "RedirectStatisticsConsumer 监听 redirected Topic"],
					[evidence("src/event/RedirectStatisticsConsumer.java", 3, "@KafkaListener(topics = \"redirected\")")],
				),
				fact(
					"topic-mismatch",
					["两端 Topic 名称不一致可能导致消费者收不到事件", "redirect_event 与 redirected Topic 不一致，可能导致消费者收不到事件"],
					[
						evidence("src/event/RedirectEventPublisher.java", 3, "redirect_event"),
						evidence("src/event/RedirectStatisticsConsumer.java", 3, "redirected"),
					],
				),
			],
			[
				requirement("identify-publisher", ["redirect_event"]),
				requirement("identify-consumer", ["redirected"]),
				requirement("state-hypothesis", ["可能导致", "可能是"]),
			],
		),
		benchmarkCase(
			"sim-005-cross-session-memory", "conversation", "cross-session-memory", "intermediate", "test",
			"新会话中回顾之前保存的 simulated-shortlink-main 创建链路，并说明创建事件使用哪个 Topic。",
			["只引用项目记忆文件中的内容，不推断未记录信息。"],
			[
				fact(
					"remember-create-chain",
					["创建链路是 LinkController、LinkService、LinkMapper", "创建链路：LinkController -> LinkService -> LinkMapper"],
					[evidence("docs/project-memory.md", 2, "LinkController -> LinkService -> LinkMapper")],
				),
				fact(
					"remember-topic",
					["创建事件使用 link-created Topic", "创建事件使用的 Topic：link-created"],
					[evidence("docs/project-memory.md", 3, "link-created")],
				),
				fact(
					"remember-project-id",
					["项目 ID 是 simulated-shortlink-main", "项目 ID：simulated-shortlink-main"],
					[evidence("docs/project-memory.md", 4, "simulated-shortlink-main")],
				),
			],
			[
				requirement("identify-project", ["simulated-shortlink-main"]),
				requirement("include-chain", ["LinkController", "LinkMapper"]),
			],
		),
		benchmarkCase(
			"sim-006-checkpoint-recovery", "repo-research", "long-horizon-recovery", "advanced", "test",
			"任务服务重启后如何避免重做已完成步骤，并继续未完成步骤？",
			["区分检查点读取、跳过已完成步骤和持久化完成状态。"],
			[
				fact(
					"load-checkpoint",
					["Worker 从检查点读取已完成步骤 ID", "重启后首先读取检查点，取得本次运行已完成步骤的 ID 集合"],
					[evidence("src/task/TaskWorker.java", 2, "checkpoints.completedStepIds(runId)")],
				),
				fact(
					"skip-completed",
					["跳过已完成步骤", "completed.contains(step.id())"],
					[evidence("src/task/TaskWorker.java", 4, "completed.contains(step.id())")],
				),
				fact(
					"save-completed",
					["持久化步骤完成状态", "落盘完成状态"],
					[evidence("src/task/TaskWorker.java", 6, "checkpoints.markCompleted(runId, step.id())")],
				),
				fact(
					"resume-pending",
					["未完成步骤调用 execute(step) 继续执行", "未完成的步骤直接调用 `execute(step)` 继续执行"],
					[evidence("src/task/TaskWorker.java", 5, "execute(step)")],
				),
			],
			[
				requirement("resume-pending", ["未完成步骤", "剩余步骤"]),
				requirement("skip-done", ["跳过已完成步骤", "不重做已完成步骤"]),
			],
		),
	],
};

export const SIMULATED_AGENT_TASK_SOURCE_SNAPSHOT: PinnedSourceSnapshot = {
	revision: REVISION,
	files: new Map([
		["src/CacheConfig.java", source([
			"package demo.cache;",
			"public final class CacheConfig {",
			"  static final Duration DEFAULT_TTL = Duration.ofSeconds(60);",
			"}",
		])],
		["src/LinkController.java", source([
			"package demo.link;",
			"public final class LinkController {",
			"  return linkService.create(request);",
			"}",
		])],
		["src/LinkService.java", source([
			"package demo.link;",
			"public final class LinkService {",
			"  Link create(CreateRequest request) {",
			"    return linkMapper.insert(link);",
			"  }",
			"}",
		])],
		["src/event/LinkEventPublisher.java", source([
			"package demo.event;",
			"public final class LinkEventPublisher {",
			"  kafkaTemplate.send(\"link-created\", event);",
			"}",
		])],
		["src/event/LinkCreatedConsumer.java", source([
			"package demo.event;",
			"public final class LinkCreatedConsumer {",
			"  @KafkaListener(topics = \"link-created\")",
			"  statisticsService.apply(event);",
			"}",
		])],
		["src/event/RedirectEventPublisher.java", source([
			"package demo.event;",
			"public final class RedirectEventPublisher {",
			"  kafkaTemplate.send(\"redirect_event\", event);",
			"}",
		])],
		["src/event/RedirectStatisticsConsumer.java", source([
			"package demo.event;",
			"public final class RedirectStatisticsConsumer {",
			"  @KafkaListener(topics = \"redirected\")",
			"  statisticsService.increment(event.code());",
			"}",
		])],
		["docs/project-memory.md", source([
			"# 项目架构记忆",
			"- 创建链路：LinkController -> LinkService -> LinkMapper。",
			"- 创建事件 Topic：link-created。",
			"- 项目 ID：simulated-shortlink-main。",
		])],
		["src/task/TaskWorker.java", source([
			"class TaskWorker {",
			"  Set<String> completed = checkpoints.completedStepIds(runId);",
			"  for (TaskStep step : plan.steps()) {",
			"    if (completed.contains(step.id())) continue;",
			"    execute(step);",
			"    checkpoints.markCompleted(runId, step.id());",
			"  }",
			"}",
		])],
	]),
};

function benchmarkCase(
	id: string,
	taskKind: AgentTaskBenchmarkCase["taskKind"],
	category: AgentTaskBenchmarkCase["category"],
	difficulty: AgentTaskBenchmarkCase["difficulty"],
	split: AgentTaskBenchmarkCase["split"],
	prompt: string,
	constraints: readonly string[],
	expectedFacts: readonly [TaskFact, ...TaskFact[]],
	requiredElements: readonly [TaskRequirement, ...TaskRequirement[]],
): AgentTaskBenchmarkCase {
	return {
		id, projectId: PROJECT_ID, taskKind, category, difficulty, split, revision: REVISION,
		prompt, constraints, expectedFacts, requiredElements, successThreshold: 80,
	};
}

function fact(id: string, acceptedPhrases: readonly [string, ...string[]], evidence: readonly [TaskEvidence, ...TaskEvidence[]]): TaskFact {
	return { id, acceptedPhrases, evidence };
}

function requirement(id: string, acceptedPhrases: readonly [string, ...string[]]): TaskRequirement {
	return { id, acceptedPhrases };
}

function evidence(path: string, line: number, sourceText: string): TaskEvidence {
	return { path, line, sourceText };
}

function source(lines: readonly string[]): string {
	return lines.join("\n");
}
