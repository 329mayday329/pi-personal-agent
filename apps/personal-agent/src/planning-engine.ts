// Builds a Java repository analysis plan from confirmed user preferences.

import type { JavaResearchPreferences } from "./memory-engine.ts";

export function planJavaResearch(preferences: JavaResearchPreferences | null): readonly string[] {
	const steps: string[] = [];
	if (preferences?.architectureFirst) steps.push("先用简短架构图或模块列表说明边界与职责。");
	if (preferences?.traceCalls) steps.push("沿源码中的真实调用链分析，逐步给出文件、符号和调用关系。");
	steps.push("说明结论依赖的证据，将已验证的路径和待确认的推断分开。");
	if (preferences?.conciseCode) steps.push("用路径和符号支持结论，仅在必要时展示短代码片段。");
	if (preferences?.interviewSummary) steps.push("最后给出可复述的面试总结，包含设计取舍与追问要点。");
	return steps;
}
