/**
 * Check a tool call's arguments against the tool's JSON schema before
 * running it. Models send arguments as streamed JSON; a cut-off or
 * malformed call can parse into something that looks like an object, so
 * nothing runs on arguments that don't fit. Covers what the agent's tool
 * schemas use: object, string, number, boolean, array, enum, required.
 */

export interface JsonSchema {
	type?: string;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	items?: JsonSchema;
	enum?: unknown[];
	description?: string;
}

function check(value: unknown, schema: JsonSchema, path: string): string | null {
	if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of: ${schema.enum.join(', ')}`;
	switch (schema.type) {
		case 'string':
			return typeof value === 'string' ? null : `${path} must be text`;
		case 'number':
		case 'integer':
			return typeof value === 'number' && Number.isFinite(value) ? null : `${path} must be a number`;
		case 'boolean':
			return typeof value === 'boolean' ? null : `${path} must be true or false`;
		case 'array': {
			if (!Array.isArray(value)) return `${path} must be a list`;
			for (let i = 0; i < value.length; i++) {
				const problem = schema.items ? check(value[i], schema.items, `${path}[${i}]`) : null;
				if (problem) return problem;
			}
			return null;
		}
		case 'object': {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${path} must be an object`;
			const record = value as Record<string, unknown>;
			for (const key of schema.required ?? []) {
				if (record[key] === undefined || record[key] === null) return `${path === 'arguments' ? '' : `${path}.`}${key} is required`;
			}
			for (const [key, sub] of Object.entries(schema.properties ?? {})) {
				if (record[key] === undefined || record[key] === null) continue;
				const problem = check(record[key], sub, path === 'arguments' ? key : `${path}.${key}`);
				if (problem) return problem;
			}
			return null;
		}
		default:
			return null;
	}
}

/** What is wrong with these arguments, or null. */
export function argumentProblem(args: unknown, schema: JsonSchema): string | null {
	return check(args, schema, 'arguments');
}
