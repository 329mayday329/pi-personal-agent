// Checks model-generated task IDs and dependencies before the executor dispatches work.

export type PlanTask = { id: string; objective: string; dependsOn: string[] };
export type CodingRole = "code" | "test" | "review";
export type CodingPlanTask = PlanTask & { role: CodingRole };

export function modelObject(output: string): Record<string, unknown> | undefined {
	const text = output.trim().replace(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i, "$1");
	try {
		const value: unknown = JSON.parse(text);
		return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch (error) {
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}

export function taskGraphOf(
	output: string, completed: ReadonlySet<string>, executed: ReadonlySet<string>, remainingBudget: number,
): PlanTask[] | undefined {
	const value = modelObject(output);
	if (!Array.isArray(value?.tasks) || value.tasks.length === 0 || value.tasks.length > remainingBudget) return undefined;
	const tasks = new Map<string, PlanTask>();
	for (const node of value.tasks as unknown[]) {
		if (node === null || typeof node !== "object" || !("id" in node) || typeof node.id !== "string" ||
			!/^[a-z][a-z0-9_-]{0,31}$/.test(node.id) || tasks.has(node.id) || executed.has(node.id) ||
			!("objective" in node) || typeof node.objective !== "string" || node.objective.trim() === "" || node.objective.length > 600 ||
			!("dependsOn" in node) || !Array.isArray(node.dependsOn) || node.dependsOn.length > 12 ||
			!node.dependsOn.every((id: unknown): id is string => typeof id === "string") ||
			new Set(node.dependsOn).size !== node.dependsOn.length) return undefined;
		tasks.set(node.id, { id: node.id, objective: node.objective.trim(), dependsOn: node.dependsOn });
	}
	const reachable = new Set(completed);
	const pending = [...tasks.values()];
	for (let pass = 0; pass < pending.length; pass++) {
		for (const task of pending) {
			if (task.dependsOn.every((id) => reachable.has(id))) reachable.add(task.id);
		}
	}
	return pending.every(({ id }) => reachable.has(id)) ? pending : undefined;
}

export function codingTaskGraphOf(
	output: string, completed: ReadonlySet<string>, executed: ReadonlySet<string>, remainingBudget: number,
): CodingPlanTask[] | undefined {
	const graph = taskGraphOf(output, completed, executed, remainingBudget);
	const value = modelObject(output);
	if (graph === undefined || !Array.isArray(value?.tasks)) return undefined;
	const roles = new Map<string, CodingRole>();
	for (const node of value.tasks as unknown[]) {
		if (node === null || typeof node !== "object" || !("id" in node) || typeof node.id !== "string" ||
			!("role" in node) || (node.role !== "code" && node.role !== "test" && node.role !== "review")) return undefined;
		roles.set(node.id, node.role);
	}
	return graph.map((task) => ({ ...task, role: roles.get(task.id)! }));
}
