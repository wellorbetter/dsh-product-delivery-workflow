// dsh-product-delivery-workflow — bundle plugin.
//
// Registers one read-only skill provider on `ctx.skills` that serves the
// packaged `skills/` directory next to this module. Installing this package
// into a dsh profile (via `dsh plugin --profile <name> add <package>`) makes
// the full product-delivery workflow and its nine role agents available to
// every session of that profile, without touching the user's own skill roots.
//
// The provider is intentionally small and dependency-light: it reads SKILL.md
// bundles from the package directory (resolved through `import.meta.url`, so
// the installed location never matters), parses YAML frontmatter, and exposes
// the same candidate/definition shape the shipped `dsh-skill-filesystem`
// provider uses. Rank 600 (the bundled rank) means a project's or user's own
// same-named skill always wins over this package's copy.

import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const SKILLS_DIR = fileURLToPath(new URL("../skills/", import.meta.url));
const BUNDLED_RANK = 600;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const name = "product-delivery-workflow";
export const inject = ["skills"];

export function apply(ctx) {
	ctx.skills.registerProvider((control) => new BundledSkillProvider(control));
}

class BundledSkillProvider {
	constructor(control) {
		this.control = control;
		this.name = "product-delivery-workflow";
	}

	/** Discover the packaged skills as ranked bundled candidates. */
	async list(options = {}) {
		options.signal?.throwIfAborted();
		const entries = await readdir(SKILLS_DIR, {
			withFileTypes: true,
			encoding: "utf8"
		});
		const candidates = [];
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			options.signal?.throwIfAborted();
			if (!entry.isDirectory()) continue;
			const locator = {
				path: join(SKILLS_DIR, entry.name, "SKILL.md"),
				directory: join(SKILLS_DIR, entry.name)
			};
			const parsed = await parseSkillFile(locator.path, options.signal);
			if (parsed === void 0) continue;
			candidates.push({
				name: parsed.name,
				description: parsed.description,
				...(parsed.whenToUse !== void 0 ? { whenToUse: parsed.whenToUse } : {}),
				invocation: parsed.invocation,
				provider: this.name,
				source: "bundled",
				rank: BUNDLED_RANK,
				locator,
				resourceBase: {
					kind: "directory",
					path: locator.directory
				},
				path: locator.path,
				...(parsed.metadata !== void 0 ? { metadata: parsed.metadata } : {})
			});
		}
		return candidates;
	}

	/** Load the complete body for a previously listed candidate. */
	async get(candidate, options = {}) {
		options.signal?.throwIfAborted();
		const locator = candidate.locator;
		const parsed = await parseSkillFile(locator.path, options.signal);
		if (parsed === void 0) return void 0;
		return {
			name: parsed.name,
			description: parsed.description,
			...(parsed.whenToUse !== void 0 ? { whenToUse: parsed.whenToUse } : {}),
			invocation: parsed.invocation,
			source: candidate.source,
			provider: this.name,
			resourceBase: {
				kind: "directory",
				path: locator.directory
			},
			path: locator.path,
			...(parsed.metadata !== void 0 ? { metadata: parsed.metadata } : {}),
			content: parsed.content
		};
	}
}

/** Parse one `<name>/SKILL.md` file into a definition payload, or `undefined`. */
async function parseSkillFile(path, signal) {
	signal?.throwIfAborted();
	let raw;
	try {
		raw = await readFile(path, { encoding: "utf8", signal });
	} catch (error) {
		signal?.throwIfAborted();
		if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR")) return void 0;
		throw error;
	}
	signal?.throwIfAborted();
	const frontmatter = parseFrontmatter(raw);
	if (frontmatter === void 0) return void 0;
	const name = stringField(frontmatter.data, "name");
	const description = stringField(frontmatter.data, "description");
	if (name === void 0 || description === void 0) return void 0;
	if (!SKILL_NAME_RE.test(name)) return void 0;
	let invocation;
	try {
		invocation = parseInvocationPolicy(frontmatter.data);
	} catch {
		return void 0;
	}
	return {
		name,
		description,
		...(optionalString(frontmatter.data, "whenToUse")),
		invocation,
		...(optionalMetadata(frontmatter.data)),
		content: frontmatter.body.trim()
	};
}

function parseFrontmatter(raw) {
	const firstLineEnd = raw.indexOf("\n");
	if (firstLineEnd < 0) return void 0;
	if (raw.slice(0, firstLineEnd).replace(/\r$/, "") !== "---") return void 0;
	const start = firstLineEnd + 1;
	const closing = findClosingFrontmatter(raw, start);
	if (closing === void 0) return void 0;
	const parsed = parseYaml(raw.slice(start, closing.start));
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return void 0;
	return {
		data: parsed,
		body: raw.slice(closing.bodyStart)
	};
}

function findClosingFrontmatter(raw, start) {
	let lineStart = start;
	while (lineStart <= raw.length) {
		const nextNewline = raw.indexOf("\n", lineStart);
		const lineEnd = nextNewline < 0 ? raw.length : nextNewline;
		if (raw.slice(lineStart, lineEnd).replace(/\r$/, "") === "---") {
			return {
				start: lineStart,
				bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1
			};
		}
		if (nextNewline < 0) return void 0;
		lineStart = nextNewline + 1;
	}
}

function stringField(data, key) {
	const value = data[key];
	return typeof value === "string" && value.length > 0 ? value : void 0;
}

function optionalString(data, key) {
	const value = data[key];
	return typeof value === "string" && value.length > 0 ? { [key]: value } : {};
}

function parseInvocationPolicy(data) {
	const disableModelInvocation = frontmatterBoolean(data, "disable-model-invocation");
	const userInvocable = frontmatterBoolean(data, "user-invocable");
	return {
		modelInvocable: disableModelInvocation !== true,
		userInvocable: userInvocable !== false
	};
}

function frontmatterBoolean(data, key) {
	if (!Object.hasOwn(data, key)) return void 0;
	const value = data[key];
	if (typeof value === "boolean") return value;
	if (value === 1 || value === "1") return true;
	if (value === 0 || value === "0") return false;
	if (typeof value === "string") {
		switch (value.toLowerCase()) {
			case "true":
			case "yes":
			case "on":
				return true;
			case "false":
			case "no":
			case "off":
				return false;
		}
	}
	throw new TypeError(`frontmatter field "${key}" must be a boolean`);
}

function optionalMetadata(data) {
	const value = data.metadata;
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? { metadata: value }
		: {};
}

function hasErrorCode(error, code) {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
