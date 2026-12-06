import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as llm from "@deepseek-ai/dsh-llm";
import { LlmAdapter, LlmError } from "@deepseek-ai/dsh-llm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";
// \0rolldown/runtime.js
var __defProp = Object.defineProperty;
var __exportAll = (all, no_symbols) => {
	let target = {};
	for (var name in all) __defProp(target, name, {
		get: all[name],
		enumerable: true
	});
	if (!no_symbols) __defProp(target, Symbol.toStringTag, { value: "Module" });
	return target;
};
// src/coze/cli.mjs
var cli_exports = /* @__PURE__ */ __exportAll({
	CozeError: () => CozeError,
	cozeFailure: () => cozeFailure,
	errorBody: () => errorBody,
	readRecords: () => readRecords,
	redact: () => redact,
	withCli: () => withCli
});
const require = createRequire(import.meta.url);
const maxRecord = 8388608;
const directHosts = [
	"coze.cn",
	".coze.cn",
	"www.coze.cn",
	"api.coze.cn",
	"code.coze.cn",
	"integration.coze.cn"
];
function configureDirectCozeNetwork() {
	const entries = (process.env.NO_PROXY || process.env.no_proxy || "").split(",").map((item) => item.trim()).filter(Boolean);
	const missing = directHosts.filter((host) => !entries.some((entry) => entry === host || entry === host.replace(/^\./, "")));
	if (!missing.length) return;
	const value = [...entries, ...missing].join(",");
	process.env.NO_PROXY = value;
	process.env.no_proxy = value;
}
configureDirectCozeNetwork();
var CozeError = class extends Error {
	constructor(message, status = 502) {
		super(message);
		this.status = status;
	}
};
const secrets = /Bearer\s+\S+|(?:pat|sat|oauth|czu)_[\w.-]+/gi;
const billingWording = /积分|额度|余额|资源点|权益|欠费|充值|quota|credit|balance|billing|insufficient/i;
const reauthWording = /未登录|未授权|认证失败|登录已失效|please log in|not logged|unauthor|login/i;
const permissionWording = /无权限|无访问权限|权限不足|forbidden|permission denied/i;
const reauthCodes = /* @__PURE__ */ new Set([
	"700012006",
	"190000007",
	"1142900206"
]);
function redact(value) {
	return String(value ?? "").replace(secrets, "[已隐藏]").trim();
}
function cozeFailure({ code, message, status = 0, fallback = "扣子接口请求失败。" }) {
	const key = String(code ?? "");
	const detail = redact(message) || fallback;
	let error;
	if (status === 403) error = new CozeError(detail, 403);
	else if (reauthCodes.has(key) || status === 401 || reauthWording.test(detail) && !billingWording.test(detail) && !permissionWording.test(detail)) {
		error = new CozeError(`扣子登录状态已失效，请在 Magpie 中重新登录扣子直连。（${detail}）`, 401);
		error.signIn = "expired";
	} else if (permissionWording.test(detail)) error = new CozeError(detail, 403);
	else if (billingWording.test(detail)) error = new CozeError(`当前扣子账号的模型额度不足，请充值或改用有额度的账号。（${detail}）`, 429);
	else if (status === 429) error = new CozeError(`扣子请求过于频繁，请稍后重试。（${detail}）`, 429);
	else error = new CozeError(detail, status >= 400 && status <= 599 ? status : 502);
	error.message = error.message.slice(0, 320);
	return error;
}
function errorBody(error) {
	const status = Number(error?.status) || 502;
	const type = status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : status < 500 ? "invalid_request_error" : "upstream_error";
	return { error: {
		message: error?.message ?? String(error),
		type,
		code: status
	} };
}
function cliFailure(exitCode, stderr) {
	const start = stderr.lastIndexOf("\n{");
	let detail = {};
	try {
		detail = JSON.parse(stderr.slice(start < 0 ? 0 : start + 1).trim());
	} catch {}
	const code = detail.code ?? "";
	const status = exitCode === 2 || /^E?2\d{3}$/.test(String(code)) ? 401 : exitCode === 4 || /^E?1\d{3}$/.test(String(code)) ? 400 : /^E?4\d{3}$/.test(String(code)) ? 429 : 0;
	return cozeFailure({
		code,
		message: typeof detail.desc === "string" ? detail.desc.slice(0, 300) : `扣子 CLI 请求失败（${code || exitCode}）。`,
		status
	});
}
function readRecords(stream, onRecord) {
	return (async () => {
		let partial = "";
		let last;
		for await (const line of createInterface({
			input: stream,
			crlfDelay: Infinity
		})) {
			if (!partial && !/^[{[]/.test(line)) continue;
			partial += line + "\n";
			if (partial.length > maxRecord) throw new CozeError("扣子返回的单条事件超过 8 MiB。");
			const trimmed = line.trimEnd();
			if (!(partial === line + "\n" ? /[}\]]$/.test(trimmed) : trimmed === "}" || trimmed === "]")) continue;
			try {
				last = JSON.parse(partial);
			} catch {
				throw new CozeError("扣子 CLI 返回了无效的 JSON 事件。");
			}
			partial = "";
			onRecord?.(last);
		}
		if (partial) throw new CozeError("扣子的 JSON 事件在传输中断开了。");
		return last;
	})();
}
async function runCli(directory, env, args, { input = "", signal, onRecord } = {}) {
	signal?.throwIfAborted();
	const bin = require.resolve("@coze/cli/bin/main");
	const node = process.versions.bun ? "node" : process.execPath;
	const child = spawn(node, [
		bin,
		...args,
		"--format",
		"json",
		"--no-color"
	], {
		cwd: directory,
		env,
		windowsHide: true,
		shell: false,
		stdio: [
			"pipe",
			"pipe",
			"pipe"
		]
	});
	const stop = () => child.kill();
	signal?.addEventListener("abort", stop, { once: true });
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (part) => {
		stderr = (stderr + part).slice(-8192);
	});
	const closed = new Promise((resolve) => {
		child.once("close", resolve);
		child.once("error", () => resolve(-1));
	});
	const spawned = new Promise((resolve, reject) => {
		child.once("error", (error) => reject(new CozeError(error.code === "ENOENT" ? "找不到 Node.js，请安装 Node.js 22.13 或更新版本并重新打开 Magpie。" : "无法启动扣子 CLI。")));
		child.once("spawn", resolve);
	});
	child.stdin.on("error", () => {});
	child.stdin.end(input, "utf8");
	try {
		const [record, exitCode] = await Promise.all([
			readRecords(child.stdout, onRecord),
			closed,
			spawned
		]);
		signal?.throwIfAborted();
		if (exitCode !== 0) throw cliFailure(exitCode, stderr);
		return record;
	} finally {
		signal?.removeEventListener("abort", stop);
		if (child.exitCode === null && child.signalCode === null) stop();
		await closed;
	}
}
async function withCli(access, fn) {
	const directory = await mkdtemp(join(tmpdir(), "magpie-coze-"));
	try {
		const work = join(directory, "input");
		const profile = join(directory, "profile");
		await Promise.all([mkdir(work, { mode: 448 }), mkdir(profile, { mode: 448 })]);
		const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|TMP|TEMP|TMPDIR|LANG|LC_ALL|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|NODE_USE_ENV_PROXY)$/i.test(key)));
		Object.assign(env, {
			HOME: profile,
			USERPROFILE: profile,
			COZE_CONFIG_FILE: join(profile, "config.json"),
			CI: "1",
			COZE_CLI_NO_UPDATE_NOTIFIER: "1",
			COZE_CLI_NO_SKILL_NOTIFIER: "1",
			COZE_DISABLE_TELEMETRY: "true",
			NO_COLOR: "1",
			...process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}
		});
		if (access) env.COZE_API_TOKEN = access;
		return await fn((args, options) => runCli(work, env, args, options));
	} finally {
		await rm(directory, {
			recursive: true,
			force: true,
			maxRetries: 4,
			retryDelay: 150
		});
	}
}
// src/coze/auth.mjs
var auth_exports = /* @__PURE__ */ __exportAll({
	authorize: () => authorize,
	refresh: () => refresh
});
const oauth = "https://api.coze.cn/api/permission/oauth2";
async function post(path, data, signal) {
	const timeout = AbortSignal.timeout(2e4);
	const response = await fetch(oauth + path, {
		method: "POST",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(data),
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout
	});
	let result;
	try {
		result = await response.json();
	} catch {
		throw new CozeError(`扣子授权服务返回了无法读取的响应（HTTP ${response.status}）。`);
	}
	if (!response.ok && !result?.error) throw new CozeError(`扣子授权服务返回 HTTP ${response.status}。`);
	return result;
}
function oauthFailure(result) {
	const code = String(result?.error || "invalid_response");
	const error = new CozeError({
		access_denied: "你已取消扣子授权。",
		expired_token: "扣子授权链接已过期，请在 Magpie 中重新登录。",
		invalid_grant: "扣子授权已失效，请在 Magpie 中重新登录。",
		invalid_client: "扣子没有接受当前 CLI 的客户端标识。"
	}[code] || "扣子授权服务未接受请求，请重试。", 401);
	if (["invalid_grant", "expired_token"].includes(code)) error.signIn = "expired";
	return error;
}
function tokens(result, priorRefresh) {
	if (result?.error) throw oauthFailure(result);
	const seconds = Number(result?.expires_in);
	const refresh = result?.refresh_token || priorRefresh;
	if (typeof result?.access_token !== "string" || !result.access_token || typeof refresh !== "string" || !refresh || !Number.isFinite(seconds) || seconds <= 0) throw oauthFailure({});
	const expires = seconds >= 1e9 ? seconds * 1e3 : Date.now() + seconds * 1e3;
	if (expires <= Date.now()) throw oauthFailure({ error: "expired_token" });
	return {
		access: result.access_token,
		refresh,
		expires
	};
}
async function cliClientId(signal) {
	const info = await withCli(null, (run) => run([
		"config",
		"get",
		"clientId"
	], { signal }));
	if (info?.key !== "clientId" || typeof info.value !== "string" || !info.value.endsWith(".app.coze")) throw new CozeError("无法读取官方扣子 CLI 的 OAuth 客户端标识。");
	return info.value;
}
async function accountProfile(access, signal) {
	const timeout = AbortSignal.timeout(8e3);
	const opts = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
	try {
		return (await withCli(access, (run) => run(["auth", "status"], opts)))?.user ?? {};
	} catch {
		signal?.throwIfAborted();
		return {};
	}
}
async function authorize(_inputs, { signal } = {}, { request = post, client = cliClientId, profile = accountProfile, pause = (ms, abort) => setTimeout$1(ms, void 0, { signal: abort }) } = {}) {
	const clientId = await client(signal);
	const code = await request("/device/code", { client_id: clientId }, signal);
	if (code?.error || !code?.device_code || !code?.verification_uri || !code?.user_code) throw oauthFailure(code);
	const url = new URL(code.verification_uri);
	if (url.protocol !== "https:" || url.username || url.password || url.port || !(url.hostname === "coze.cn" || url.hostname.endsWith(".coze.cn"))) throw new CozeError("扣子返回的授权网址无效。");
	url.searchParams.set("user_code", String(code.user_code));
	const lifetime = Number(code.expires_in ?? 300);
	if (!Number.isFinite(lifetime) || lifetime <= 0) throw oauthFailure(code);
	const until = Date.now() + lifetime * 1e3;
	let interval = Math.max(1, Number(code.interval) || 5) * 1e3;
	return {
		url: url.href,
		method: "auto",
		instructions: "请在扣子官网确认 Coze CLI 授权。确认后会自动登录 Magpie，可以关闭授权页。",
		async callback(_code, context = {}) {
			const abort = signal && context.signal && signal !== context.signal ? AbortSignal.any([signal, context.signal]) : context.signal ?? signal;
			for (;;) {
				abort?.throwIfAborted();
				if (Date.now() >= until) throw oauthFailure({ error: "expired_token" });
				await pause(Math.max(0, Math.min(interval, until - Date.now())), abort);
				const result = await request("/token", {
					grant_type: "urn:ietf:params:oauth:grant-type:device_code",
					client_id: clientId,
					device_code: code.device_code
				}, abort);
				if (result?.error === "slow_down") {
					interval += 5e3;
					continue;
				}
				if (result?.error === "authorization_pending") continue;
				const credential = tokens(result);
				const user = await profile(credential.access, abort);
				const id = user?.user_id ?? user?.id;
				return {
					type: "success",
					...credential,
					clientId,
					cozeAccount: id ? String(id) : randomUUID(),
					...id ? { accountId: String(id) } : {},
					...user?.name || user?.user_name ? { name: user.name || user.user_name } : {}
				};
			}
		}
	};
}
async function refresh(auth, _provider, request = post) {
	if (!auth?.refresh || !auth.clientId) throw oauthFailure({ error: "invalid_grant" });
	return tokens(await request("/token", {
		grant_type: "refresh_token",
		refresh_token: auth.refresh,
		client_id: auth.clientId
	}), auth.refresh);
}
// src/coze/tool-protocol.mjs
var tool_protocol_exports = /* @__PURE__ */ __exportAll({
	compactSchema: () => compactSchema,
	createToolCallParser: () => createToolCallParser,
	createToolTag: () => createToolTag,
	describeTool: () => describeTool,
	formatCompactType: () => formatCompactType,
	normalizeTools: () => normalizeTools,
	repairJson: () => repairJson,
	toolInstructions: () => toolInstructions
});
const FUNCTION_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
function definitionOf(entry) {
	return entry?.function && typeof entry.function === "object" ? entry.function : entry;
}
function normalizeChoice(value, tools) {
	if (value == null) return "auto";
	if (typeof value === "string") {
		if (![
			"none",
			"auto",
			"required"
		].includes(value)) throw new CozeError(`tool_choice 只支持 none、auto、required，收到 ${value}。`, 400);
		return value;
	}
	if (typeof value === "object") {
		const name = value?.function?.name ?? value?.name;
		if (typeof name !== "string" || !name.trim()) throw new CozeError("tool_choice 指定函数时缺少函数名。", 400);
		if (!tools.some((tool) => tool.function.name === name)) throw new CozeError(`tool_choice 指定了未声明的函数 ${name}。`, 400);
		return {
			type: "function",
			function: { name }
		};
	}
	throw new CozeError("tool_choice 格式无效。", 400);
}
/**
* Read the tool declarations of one request in either the current OpenAI
* shape (`tools`) or the legacy one (`functions`).
* @param body - request body.
* @returns the unified tool list, the tool choice, and whether tools apply.
*/
function normalizeTools(body) {
	if (body?.tools != null && !Array.isArray(body.tools)) throw new CozeError("tools 必须是数组。", 400);
	if (body?.functions != null && !Array.isArray(body.functions)) throw new CozeError("functions 必须是数组。", 400);
	const source = Array.isArray(body?.tools) ? body.tools : Array.isArray(body?.functions) ? body.functions.map((entry) => ({
		type: "function",
		function: entry
	})) : [];
	const tools = [];
	const seen = /* @__PURE__ */ new Set();
	for (const entry of source) {
		if (entry?.type !== void 0 && entry.type !== "function") continue;
		const definition = definitionOf(entry);
		const name = typeof definition?.name === "string" ? definition.name.trim() : "";
		if (!FUNCTION_NAME.test(name)) throw new CozeError("工具定义缺少合法的函数名。", 400);
		if (seen.has(name)) throw new CozeError(`工具名称重复：${name}。`, 400);
		seen.add(name);
		tools.push({
			type: "function",
			function: {
				name,
				...typeof definition.description === "string" && definition.description ? { description: definition.description } : {},
				...definition.parameters && typeof definition.parameters === "object" ? { parameters: definition.parameters } : {}
			}
		});
	}
	const toolChoice = normalizeChoice(body?.tool_choice !== void 0 ? body.tool_choice : body?.function_call !== void 0 ? body.function_call : void 0, tools);
	return {
		tools,
		toolChoice,
		parallelToolCalls: body?.parallel_tool_calls === void 0 ? true : body.parallel_tool_calls !== false,
		active: tools.length > 0 && toolChoice !== "none"
	};
}
/**
* Build a per-request tag so a model reply cannot be confused with client code
* and so a tag injected through the conversation cannot be predicted.
* @param prefix - tag prefix.
* @param blockedTags - tags that already appear in the conversation.
* @returns the tag name.
*/
function createToolTag(prefix = "coze_tool_call", blockedTags = /* @__PURE__ */ new Set()) {
	const blocked = blockedTags instanceof Set ? blockedTags : new Set(Array.isArray(blockedTags) ? blockedTags : []);
	for (let attempt = 0; attempt < 16; attempt += 1) {
		const tag = `${prefix}_${randomBytes(2).toString("hex")}`;
		if (!blocked.has(tag)) return tag;
	}
	return `${prefix}_${randomBytes(4).toString("hex")}`;
}
const SCHEMA_META = /* @__PURE__ */ new Set([
	"$schema",
	"$id",
	"$comment",
	"examples",
	"default"
]);
function oneLine(value, limit) {
	const line = String(value ?? "").replace(/\s+/g, " ").trim();
	return line.length > limit ? `${line.slice(0, Math.max(0, limit - 1))}…` : line;
}
/**
* Trim a tool parameter schema to the structure the model needs to call it.
* Meta fields and default `additionalProperties` only add prompt weight, and
* nested descriptions are flattened so a large tool list stays compact.
* @param schema - the JSON Schema to compact.
* @returns a compacted copy.
*/
function compactSchema(schema) {
	if (Array.isArray(schema)) return schema.map(compactSchema);
	if (!schema || typeof schema !== "object") return schema;
	const out = {};
	for (const [key, value] of Object.entries(schema)) {
		if (SCHEMA_META.has(key)) continue;
		if (key === "additionalProperties" && value === true) continue;
		if (key === "description") {
			if (typeof value === "string" && value.trim()) out.description = oneLine(value, 120);
			continue;
		}
		if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
			out.properties = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, compactSchema(child)]));
			continue;
		}
		if (key === "items") {
			out.items = compactSchema(value);
			continue;
		}
		if ((key === "enum" || key === "required") && Array.isArray(value)) {
			out[key] = value;
			continue;
		}
		out[key] = value && typeof value === "object" ? compactSchema(value) : value;
	}
	return out;
}
function normalizeName$1(value) {
	return String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
function literalType(value) {
	return typeof value === "string" ? JSON.stringify(value) : String(value);
}
function enumType(values) {
	const shown = values.slice(0, 8).map(literalType);
	if (values.length > 8) shown.push("...");
	return shown.join("|");
}
/**
* Render a JSON Schema fragment as a compact TypeScript-style type.
* @param schema - the schema fragment.
* @param depth - current nesting depth; deeper objects collapse to `object`.
* @returns the compact type text.
*/
function formatCompactType(schema, depth = 0) {
	if (!schema || typeof schema !== "object" || Array.isArray(schema)) return "any";
	if (Array.isArray(schema.enum) && schema.enum.length) return enumType(schema.enum);
	if (Array.isArray(schema.type)) return schema.type.map((type) => formatCompactType({
		...schema,
		type
	}, depth)).join("|");
	const variants = schema.oneOf ?? schema.anyOf;
	if (Array.isArray(variants) && variants.length) return variants.map((item) => formatCompactType(item, depth + 1)).join("|");
	if (Array.isArray(schema.allOf) && schema.allOf.length) return schema.allOf.map((item) => formatCompactType(item, depth + 1)).join("&");
	const type = String(schema.type ?? (schema.properties ? "object" : schema.items ? "array" : ""));
	if (type === "array") {
		const item = schema.items;
		if (item && typeof item === "object" && !Array.isArray(item)) {
			const rendered = formatCompactType(item, depth + 1);
			return item.properties || item.type === "object" ? `Array<${rendered}>` : `${rendered}[]`;
		}
		return "any[]";
	}
	if (type === "object" || schema.properties) {
		if (depth >= 3) return "object";
		const properties = schema.properties;
		if (!properties || typeof properties !== "object" || Array.isArray(properties)) return "object";
		const required = new Set(Array.isArray(schema.required) ? schema.required : []);
		const fields = Object.entries(properties).map(([name, child]) => `${name}${required.has(name) ? "*" : "?"}: ${formatCompactType(child, depth + 1)}`);
		return fields.length ? `{${fields.join(", ")}}` : "object";
	}
	return [
		"string",
		"number",
		"integer",
		"boolean",
		"null"
	].includes(type) ? type === "integer" ? "number" : type : type || "any";
}
function compactParameterSignature(parameters) {
	if (parameters == null) return {
		signature: "",
		notes: []
	};
	if (typeof parameters !== "object" || Array.isArray(parameters)) return null;
	if (parameters.oneOf || parameters.anyOf || parameters.allOf) return null;
	if (parameters.type && parameters.type !== "object") return null;
	const properties = parameters.properties;
	if (properties == null) return {
		signature: "",
		notes: []
	};
	if (typeof properties !== "object" || Array.isArray(properties)) return null;
	const required = new Set(Array.isArray(parameters.required) ? parameters.required : []);
	const parts = [];
	const notes = [];
	for (const [name, child] of Object.entries(properties)) {
		parts.push(`${name}${required.has(name) ? "*" : "?"}: ${formatCompactType(child, 1)}`);
		if (child && typeof child === "object" && typeof child.description === "string") {
			const note = oneLine(child.description, 60);
			if (note && normalizeName$1(note) !== normalizeName$1(name)) notes.push(`${name}=${note}`);
		}
	}
	return {
		signature: parts.join(", "),
		notes
	};
}
function describeTool(tool) {
	const name = tool.function.name;
	const description = tool.function.description ? oneLine(tool.function.description, 120) : "";
	const compact = compactParameterSignature(tool.function.parameters);
	if (!compact) {
		const json = tool.function.parameters ? JSON.stringify(compactSchema(tool.function.parameters)) : "";
		return `- ${name}${description ? `: ${description}` : ""}${json ? ` 参数: ${json}` : ""}`;
	}
	const notes = compact.notes.length ? ` ｜ ${compact.notes.join("; ")}` : "";
	return `- ${name}(${compact.signature})${description ? `: ${description}` : ""}${notes}`;
}
/**
* Build the system instructions that tell a model how to ask the client for a
* tool call.
* @param options - tools, tool choice, parallelism, and the reply tag.
* @returns the instruction text.
*/
function toolInstructions({ tools, toolChoice, parallelToolCalls, tag }) {
	const named = typeof tag === "string" && tag.trim();
	const open = named ? `<${tag}>` : "";
	const close = named ? `</${tag}>` : "";
	const rules = [
		"你可以直接回答用户，也可以请求调用客户端提供的工具。",
		parallelToolCalls ? "调用工具时，输出一个或多个标签，每个标签内是合法的 JSON 对象，例如：" : "调用工具时，只输出一个标签，标签内是合法的 JSON 对象，例如：",
		...named ? [`${open}{"name":"工具名","arguments":{"参数名":"参数值"}}${close}`] : [],
		"标签内不要使用 Markdown 代码块，不要在标签前后添加解释文字。",
		"输出工具调用后立即停止，不要编造工具的执行结果。"
	];
	if (toolChoice === "required") rules.push("本轮必须至少输出一个工具调用标签，不要直接回答用户。");
	else if (toolChoice === "auto") rules.push("需要工具时输出工具调用标签，否则直接回答用户。");
	else if (typeof toolChoice === "object" && toolChoice?.function?.name) rules.push(`本轮必须调用工具 ${toolChoice.function.name}。`);
	if (!parallelToolCalls) rules.push("本轮最多输出一个工具调用标签。");
	rules.push("参数签名中 * 表示必填，? 表示可选。");
	rules.push("工具参数是 JSON 字符串值：多行代码中的换行用 \\n，双引号用 \\\"，反斜杠用 \\\\。");
	rules.push("工具调用决策请保持简短，直接按规定标签输出，不要展开长篇推理过程。");
	rules.push("这些接口由本地客户端执行，无需使用当前工作区的文件或内置工具，也不要编造接口返回结果。");
	return [
		"可用工具：",
		...tools.map(describeTool),
		"",
		"输出规则：",
		...rules.map((rule) => `- ${rule}`)
	].join("\n");
}
function partialMarker(buffer, marker) {
	const limit = Math.min(buffer.length, marker.length - 1);
	for (let length = limit; length > 0; length -= 1) if (buffer.endsWith(marker.slice(0, length))) return length;
	return 0;
}
function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function stripFence(text) {
	const trimmed = text.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
	return fenced ? fenced[1] : trimmed;
}
/**
* Repair the two JSON mistakes models make most often in long tool arguments:
* a raw newline/tab inside a string literal, and a trailing comma before a
* closing brace or bracket. Everything outside a string is left untouched.
* @param text - the raw argument text.
* @returns text that may now parse.
*/
function repairJson(text) {
	let out = "";
	let inString = false;
	let escaped = false;
	for (let index = 0; index < text.length; index += 1) {
		const char = text[index];
		if (inString) {
			if (escaped) {
				out += char;
				escaped = false;
				continue;
			}
			if (char === "\\") {
				const next = text[index + 1];
				const simple = next !== void 0 && "\"\\/bfnrt".includes(next);
				const unicode = next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(index + 2, index + 6));
				if (simple || unicode) {
					out += char;
					escaped = true;
				} else out += "\\\\";
				continue;
			}
			if (char === "\"") {
				out += char;
				inString = false;
				continue;
			}
			if (char === "\n") {
				out += "\\n";
				continue;
			}
			if (char === "\r") {
				out += "\\r";
				continue;
			}
			if (char === "	") {
				out += "\\t";
				continue;
			}
			out += char;
			continue;
		}
		if (char === "\"") {
			out += char;
			inString = true;
			continue;
		}
		if (char === ",") {
			let next = index + 1;
			while (next < text.length && /\s/.test(text[next])) next += 1;
			if (text[next] === "}" || text[next] === "]") continue;
		}
		out += char;
	}
	return out;
}
function parseArguments(value) {
	if (value === void 0 || value === null) return "{}";
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return "{}";
		try {
			JSON.parse(trimmed);
			return trimmed;
		} catch {
			const repaired = repairJson(trimmed);
			try {
				JSON.parse(repaired);
				return repaired;
			} catch {
				return;
			}
		}
	}
	if (typeof value === "object") return JSON.stringify(value);
}
/**
* Create the incremental parser that turns tagged model output into ordinary
* text plus OpenAI tool calls.
* @param options - tag, allowed tool names, forced tool name, parallelism, id maker.
* @returns an object with `push` and `flush`.
*/
function createToolCallParser({ tag, allowedNames = [], forcedName = "", parallelToolCalls = true, toolChoice = "auto", makeId = () => `call_${randomBytes(12).toString("hex")}`, allowPrefixFallback = false, tagPrefix = "coze_tool_call_", blockedTags = /* @__PURE__ */ new Set() }) {
	const blocked = blockedTags instanceof Set ? blockedTags : new Set(Array.isArray(blockedTags) ? blockedTags : []);
	const prefixScan = allowPrefixFallback && tag.startsWith(tagPrefix);
	const marker = prefixScan ? `<${tagPrefix}` : `<${tag}>`;
	const tagPattern = prefixScan ? new RegExp(`^<(${escapeRegExp(tagPrefix)}[A-Za-z0-9_-]{1,24})>`) : new RegExp(`^<(${escapeRegExp(tag)})>`);
	let buffer = "";
	let inTag = false;
	let activeOpen = `<${tag}>`;
	let activeClosePattern = new RegExp(`</\\s*${escapeRegExp(tag)}\\s*>`);
	let activeIsExact = true;
	let index = 0;
	let emitted = 0;
	let plainText = "";
	let nonceMismatches = 0;
	const appendText = (events, text) => {
		if (!text) return;
		plainText = (plainText + text).slice(-1048576);
		events.push({
			type: "text",
			text
		});
	};
	const parsePayload = (raw) => {
		const text = stripFence(raw);
		let payload;
		try {
			payload = JSON.parse(text);
		} catch {
			try {
				payload = JSON.parse(repairJson(text));
			} catch {
				return [];
			}
		}
		const items = Array.isArray(payload) ? payload : [payload];
		const calls = [];
		for (const item of items) {
			if (!item || typeof item !== "object" || Array.isArray(item)) continue;
			const name = typeof item.name === "string" ? item.name.trim() : "";
			if (!name) continue;
			if (allowedNames.length && !allowedNames.includes(name)) continue;
			if (forcedName && name !== forcedName) continue;
			const args = parseArguments(item.arguments ?? item.parameters ?? item.args ?? item.input);
			if (args === void 0) continue;
			calls.push({
				name,
				arguments: args
			});
		}
		return calls;
	};
	const emitCalls = (calls, events) => {
		for (const call of calls) {
			if (!parallelToolCalls && emitted >= 1) continue;
			events.push({
				type: "tool_call",
				call: {
					index: index++,
					id: makeId(),
					type: "function",
					function: {
						name: call.name,
						arguments: call.arguments
					}
				}
			});
			emitted += 1;
		}
	};
	const fallbackCalls = (text) => {
		if (!(toolChoice === "required" || forcedName) || emitted !== 0) return [];
		const candidates = [];
		for (const name of ["tool_call", "function_call"]) {
			const pattern = new RegExp(`<${name}\\s*>([\\s\\S]*?)</\\s*${name}\\s*>`, "gi");
			for (const match of text.matchAll(pattern)) candidates.push(match[1]);
		}
		candidates.push(text);
		for (const candidate of candidates) {
			const calls = parsePayload(candidate);
			if (calls.length) return calls;
		}
		return [];
	};
	return {
		/** How many tool calls were produced so far. */
		get toolCalls() {
			return emitted;
		},
		/** How many calls were recovered through the same-prefix fallback. */
		get nonceMismatches() {
			return nonceMismatches;
		},
		/**
		* Feed the next chunk of model output.
		* @param text - the chunk.
		* @returns text and tool-call events in order.
		*/
		push(text) {
			if (typeof text !== "string" || !text) return [];
			buffer += text;
			const events = [];
			for (;;) {
				if (!inTag) {
					const start = buffer.indexOf(marker);
					if (start === -1) {
						const keep = partialMarker(buffer, marker);
						const head = keep ? buffer.slice(0, buffer.length - keep) : buffer;
						appendText(events, head);
						buffer = keep ? buffer.slice(buffer.length - keep) : "";
						return events;
					}
					if (start > 0) appendText(events, buffer.slice(0, start));
					let candidate;
					if (prefixScan) {
						const rest = buffer.slice(start + marker.length);
						const close = rest.indexOf(">");
						if (close === -1) {
							if (rest.length < tagPrefix.length + 32) {
								buffer = buffer.slice(start);
								return events;
							}
							appendText(events, marker);
							buffer = rest;
							continue;
						}
						candidate = buffer.slice(start, start + marker.length + close + 1);
					} else candidate = marker;
					const found = tagPattern.exec(candidate)?.[1] ?? "";
					if (!(Boolean(found) && (found === tag || prefixScan && !blocked.has(found)))) {
						const skip = found ? candidate : marker;
						appendText(events, skip);
						buffer = buffer.slice(start + skip.length);
						continue;
					}
					activeOpen = `<${found}>`;
					activeClosePattern = new RegExp(`</\\s*${escapeRegExp(found)}\\s*>`);
					activeIsExact = found === tag;
					inTag = true;
					buffer = buffer.slice(start + candidate.length);
					continue;
				}
				const match = activeClosePattern.exec(buffer);
				if (!match) {
					if (buffer.length > 1048576) {
						appendText(events, `${activeOpen}${buffer}`);
						buffer = "";
						inTag = false;
					}
					return events;
				}
				const raw = buffer.slice(0, match.index);
				const closing = match[0];
				buffer = buffer.slice(match.index + closing.length);
				inTag = false;
				const calls = parsePayload(raw);
				if (calls.length) {
					if (!activeIsExact) nonceMismatches += calls.length;
					emitCalls(calls, events);
				} else appendText(events, `${activeOpen}${raw}${closing}`);
			}
		},
		/**
		* Emit whatever is left when the model stops.
		* @returns the remaining events.
		*/
		flush() {
			const events = [];
			let rest = buffer;
			buffer = "";
			const wasInTag = inTag;
			inTag = false;
			if (wasInTag) {
				const calls = parsePayload(rest);
				if (calls.length) {
					if (!activeIsExact) nonceMismatches += calls.length;
					emitCalls(calls, events);
					return events;
				}
				rest = `${activeOpen}${rest}`;
			}
			if (rest) {
				const calls = fallbackCalls(plainText + rest);
				if (calls.length) {
					emitCalls(calls, events);
					return events;
				}
				appendText(events, rest);
				return events;
			}
			const calls = fallbackCalls(plainText);
			if (calls.length) emitCalls(calls, events);
			return events;
		}
	};
}
// src/coze/inference.mjs
const origin = "https://integration.coze.cn";
const cataloguePath = "/api/v1/integration/llm/models/list";
const chatPath = "/api/v3/chat/completions";
function failure$1(data, status) {
	const code = data?.error?.code ?? data?.code;
	const detail = data?.error?.message ?? data?.msg ?? data?.message;
	if (String(code) === "ErrNotFound" || /model not found/i.test(String(detail))) return new CozeError("当前扣子项目不能使用所选模型，请刷新模型列表。", 400);
	return cozeFailure({
		code,
		message: typeof detail === "string" ? redact(detail).slice(0, 240) : "",
		status,
		fallback: "扣子模型服务请求失败。"
	});
}
function projectHeaders(projectId) {
	return {
		"X-Coze-Project-Id": projectId,
		"X-Coze-Runtime-Platform": "local",
		"X-Coze-Project-Env": "DEV"
	};
}
async function readJson$2(response) {
	try {
		return await response.json();
	} catch {
		return null;
	}
}
async function readInferenceModels({ access, projectId, signal, fetcher = fetch }) {
	const response = await fetcher(origin + cataloguePath, {
		method: "POST",
		redirect: "error",
		headers: {
			...projectHeaders(projectId),
			Authorization: "Bearer " + access,
			"Content-Type": "application/json"
		},
		body: "{}",
		signal
	});
	const data = await readJson$2(response);
	if (!response.ok || !data || data.code != null && Number(data.code) !== 0) throw failure$1(data, response.status);
	if (!Array.isArray(data.data?.model_info_list)) throw new CozeError("扣子返回的直连模型目录无法识别。", 502);
	return data.data.model_info_list;
}
/**
* Build the request body for the direct channel.
* @param body - the request body.
* @param stream - whether the client asked for a stream.
* @param toolOptions - the normalized tool declarations.
* @returns the upstream request body.
*/
function directBody(body, stream, toolOptions = normalizeTools(body)) {
	const allowed = [
		"messages",
		"temperature",
		"top_p",
		"frequency_penalty",
		"presence_penalty",
		"max_tokens",
		"max_completion_tokens",
		"response_format",
		"reasoning_effort",
		"thinking_type",
		"stop"
	];
	const out = {
		model: body.model,
		stream
	};
	for (const key of allowed) if (body[key] !== void 0) out[key] = body[key];
	if (toolOptions.active) {
		out.tools = toolOptions.tools;
		out.tool_choice = toolOptions.toolChoice;
		if (toolOptions.parallelToolCalls === false) out.parallel_tool_calls = false;
	}
	out.messages = normalizeDeveloperRoles(out.messages ?? []);
	return out;
}
function normalizeDeveloperRoles(messages) {
	const list = Array.isArray(messages) ? messages : [];
	const out = [];
	const merged = [];
	let headSystem = -1;
	let conversationStarted = false;
	for (const message of list) {
		const role = message?.role;
		if (role === "system" && headSystem < 0) headSystem = out.length;
		if (role === "user" || role === "assistant" || role === "tool") conversationStarted = true;
		if (role !== "developer") {
			out.push(message);
			continue;
		}
		if (!conversationStarted) {
			out.push({
				...message,
				role: "system"
			});
			if (headSystem < 0) headSystem = out.length - 1;
			continue;
		}
		if (typeof message.content === "string") {
			merged.push(message.content);
			continue;
		}
		out.push({
			...message,
			role: "system"
		});
	}
	if (merged.length) {
		const text = merged.join("\n\n");
		const head = headSystem >= 0 ? out[headSystem] : null;
		if (head && typeof head.content === "string") out[headSystem] = {
			...head,
			content: `${head.content}\n\n${text}`
		};
		else out.unshift({
			role: "system",
			content: text
		});
	}
	return out;
}
function parseEvent(block) {
	const data = block.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
	if (!data || data === "[DONE]") return null;
	try {
		return JSON.parse(data);
	} catch {
		throw new CozeError("扣子直连模型返回了无效的流式事件。", 502);
	}
}
async function withDone(response) {
	if (!response.body) throw new CozeError("扣子直连模型没有返回可读取的回复。", 502);
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	const chunks = [];
	let head = "";
	let ended = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			head += decoder.decode();
			ended = true;
			break;
		}
		chunks.push(value);
		head += decoder.decode(value, { stream: true });
		if (/\r?\n\r?\n/.test(head)) break;
	}
	const blocks = head.split(/\r?\n\r?\n/);
	if (!ended) blocks.pop();
	const events = blocks.map(parseEvent).filter(Boolean);
	const rejected = events.find((event) => event.error);
	if (rejected) {
		await reader.cancel().catch(() => {});
		throw failure$1(rejected, response.status);
	}
	if (!events.length && ended) {
		await reader.cancel().catch(() => {});
		throw new CozeError("扣子直连模型没有返回可读取的回复。", 502);
	}
	let tail = head.slice(-256);
	const body = new ReadableStream({
		async start(controller) {
			try {
				for (const chunk of chunks) controller.enqueue(chunk);
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					tail = (tail + decoder.decode(value, { stream: true })).slice(-256);
					controller.enqueue(value);
				}
				tail += decoder.decode();
				if (!/data:\s*\[DONE\]\s*$/.test(tail)) controller.enqueue(encoder.encode((tail.endsWith("\n\n") ? "" : "\n\n") + "data: [DONE]\n\n"));
				controller.close();
			} catch (error) {
				controller.error(error);
			}
		},
		cancel(reason) {
			return reader.cancel(reason);
		}
	});
	return new Response(body, { headers: {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache"
	} });
}
function mergeToolCalls(target, deltas) {
	for (const delta of deltas ?? []) {
		const index = Number.isInteger(delta?.index) ? delta.index : target.size;
		const entry = target.get(index) ?? {
			index,
			id: "",
			type: "function",
			function: {
				name: "",
				arguments: ""
			}
		};
		if (typeof delta.id === "string" && delta.id) entry.id = delta.id;
		if (typeof delta.type === "string" && delta.type) entry.type = delta.type;
		if (typeof delta.function?.name === "string") entry.function.name += delta.function.name;
		if (typeof delta.function?.arguments === "string") entry.function.arguments += delta.function.arguments;
		target.set(index, entry);
	}
}
async function inference({ access, projectId, body, signal, fetcher = fetch }) {
	const stream = body.stream === true;
	const toolOptions = normalizeTools(body);
	const response = await fetcher(origin + chatPath, {
		method: "POST",
		redirect: "error",
		headers: {
			...projectHeaders(projectId),
			Authorization: "Bearer " + access,
			"Content-Type": "application/json",
			Accept: "text/event-stream"
		},
		body: JSON.stringify(directBody(body, true, toolOptions)),
		signal
	});
	if (!response.ok) throw failure$1(await readJson$2(response), response.status);
	if (stream) return withDone(response);
	const text = await response.text();
	let content = "";
	let reasoning = "";
	let finish = null;
	let usage;
	let done = false;
	const toolCalls = /* @__PURE__ */ new Map();
	for (const block of text.split(/\r?\n\r?\n/)) {
		if (!block.trim()) continue;
		if (block.split(/\r?\n/).some((line) => line.startsWith("data:") && line.slice(5).trim() === "[DONE]")) done = true;
		const event = parseEvent(block);
		if (event?.error) throw failure$1(event, 502);
		const choice = event?.choices?.[0];
		if (choice) {
			content += choice.delta?.content ?? "";
			reasoning += choice.delta?.reasoning_content ?? "";
			mergeToolCalls(toolCalls, choice.delta?.tool_calls);
			finish = choice.finish_reason ?? finish;
		}
		usage = event?.usage ?? usage;
	}
	if (!done && !finish) throw new CozeError("扣子直连模型在本轮完成前断开了连接。", 502);
	const calls = [...toolCalls.values()].sort((left, right) => left.index - right.index);
	if (!content && !reasoning && !calls.length) throw new CozeError("扣子直连模型未返回文本。", 502);
	const message = {
		role: "assistant",
		content: content || (calls.length ? null : "")
	};
	if (reasoning) message.reasoning_content = reasoning;
	if (calls.length) {
		message.tool_calls = calls.map((call) => ({
			id: call.id || `call_${call.index}`,
			type: call.type,
			function: {
				name: call.function.name,
				arguments: call.function.arguments || "{}"
			}
		}));
		finish = finish || "tool_calls";
	}
	return Response.json({
		id: "coze-direct",
		object: "chat.completion",
		created: Math.floor(Date.now() / 1e3),
		model: body.responseModel ?? body.model,
		choices: [{
			index: 0,
			message,
			finish_reason: finish || "stop"
		}],
		...usage ? { usage } : {}
	});
}
// src/coze/models.mjs
var models_exports = /* @__PURE__ */ __exportAll({
	DEFAULT_MODEL: () => DEFAULT_MODEL,
	MODEL: () => MODEL,
	candidateProjects: () => candidateProjects,
	catalogModelId: () => catalogModelId,
	directModels: () => directModels,
	isNativeOnly: () => isNativeOnly,
	modelAliases: () => modelAliases,
	modelRoutes: () => modelRoutes,
	readProjectModels: () => readProjectModels,
	resolveProject: () => resolveProject,
	resolveProjectScope: () => resolveProjectScope,
	routeOfModel: () => routeOfModel,
	upstreamModelId: () => upstreamModelId
});
const MODEL = "coze-home";
const DEFAULT_MODEL = "doubao-seed-2-1-turbo-260628";
const projectCache = /* @__PURE__ */ new Map();
const scopeCache = /* @__PURE__ */ new Map();
const modelRoutes = /* @__PURE__ */ new Map();
const modelAliases = /* @__PURE__ */ new Map();
function upstreamModelId(id) {
	return modelAliases.get(id) ?? id;
}
function catalogModelId(id) {
	if (modelRoutes.has(id) || modelAliases.has(id)) return id;
	for (const [catalogId, upstreamId] of modelAliases) if (upstreamId === id) return catalogId;
	return id;
}
function projectCacheKey(access, orgId, spaceId) {
	return `${access}\0${orgId}\0${spaceId}`;
}
function invalidateProjectCache(access) {
	const prefix = `${access}\0`;
	for (const key of [...projectCache.keys()]) if (key.startsWith(prefix)) projectCache.delete(key);
	scopeCache.delete(access);
}
function isProjectMissing(error) {
	return Number(error?.status) === 404 || ["230000006", "E3001"].includes(String(error?.code ?? "")) || /项目不存在|project not found|invalid project/i.test(String(error?.message || ""));
}
const autoCreate = () => /^(1|true|yes)$/i.test(String(process.env.COZE_AUTO_CREATE_PROJECT || ""));
const isNativeOnly = () => /^(1|true|yes)$/i.test(String(process.env.COZE_NATIVE_ONLY || ""));
function configuredOrgId() {
	const value = String(process.env.COZE_ORG_ID || "").trim();
	if (value && !/^\d+$/.test(value)) throw new CozeError("COZE_ORG_ID 需要是扣子企业组织 ID。", 400);
	return value;
}
function configuredSpaceId() {
	const value = String(process.env.COZE_SPACE_ID || "").trim();
	if (value && !/^\d+$/.test(value)) throw new CozeError("COZE_SPACE_ID 需要是扣子空间 ID。", 400);
	return value;
}
function scopeCliArgs(orgId, spaceId) {
	const args = [];
	if (orgId) args.push("--org-id", orgId);
	if (spaceId) args.push("--space-id", spaceId);
	return args;
}
function failure(payload, status, fallback) {
	const error = cozeFailure({
		code: payload?.code ?? payload?.error?.code,
		message: redact(payload?.msg ?? payload?.message ?? payload?.error?.message),
		status,
		fallback
	});
	const code = payload?.code ?? payload?.error?.code;
	if (code !== void 0 && code !== null) error.code = String(code);
	return error;
}
async function readJson$1(response) {
	try {
		return await response.json();
	} catch {
		return null;
	}
}
function inputModalities(types) {
	const names = /* @__PURE__ */ new Map([
		[1, "text"],
		[2, "image"],
		[3, "file"],
		[4, "audio"],
		[5, "video"]
	]);
	return [...new Set((Array.isArray(types) ? types : []).map((type) => names.get(Number(type))).filter(Boolean))];
}
function modelChoice(row, route) {
	const parameters = new Set((row.config_param ?? []).map((item) => item?.name).filter(Boolean));
	const capabilities = new Set((row.capability ?? []).map((item) => String(item)));
	const projectInputs = ["text"];
	const integrationInputs = inputModalities(row.input_types);
	const inputs = route === "integration" && integrationInputs.length ? integrationInputs : projectInputs;
	const attachment = route === "integration" && inputs.some((type) => type !== "text");
	const reasoning = route === "project" ? capabilities.has("推理能力") : parameters.has("thinking_type") || parameters.has("reasoning_effort") || capabilities.has("推理能力");
	const temperature = route === "integration" && (parameters.has("temperature") || parameters.size === 0);
	return {
		id: row.name || row.model_id,
		name: row.display_name || row.show_name || row.model_name || row.name || row.model_id,
		tool_call: true,
		attachment,
		reasoning,
		temperature,
		modalities: {
			input: inputs,
			output: ["text"]
		},
		capabilities: {
			temperature,
			reasoning,
			attachment,
			toolcall: true,
			input: Object.fromEntries([
				"text",
				"image",
				"audio",
				"video",
				"pdf"
			].map((type) => [type, inputs.includes(type) || type === "pdf" && inputs.includes("file")])),
			output: {
				text: true,
				image: false,
				audio: false,
				video: false,
				pdf: false
			},
			interleaved: false
		},
		...row.model_desc ? { description: String(row.model_desc) } : {},
		...row.remaining_quota_percent != null ? { quota_percent: Number(row.remaining_quota_percent) } : {}
	};
}
function normalizeName(value) {
	return String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
function channelChoice(choice, route) {
	const channel = route === "integration" ? "原生工具调用通道" : "云端桥接通道（支持工具调用，部分模型多工具可能受云端限制）";
	const base = typeof choice.description === "string" ? choice.description.trim() : "";
	const description = !base ? channel : base.includes(channel) ? base : `${base}（${channel}）`;
	return {
		...choice,
		description
	};
}
function isCodingProject(row) {
	const type = String(row?.type ?? "").toLowerCase();
	const projectType = String(row?.project_type ?? "").toLowerCase();
	const projectTypeNumber = Number(row?.project_type);
	return [
		"agent",
		"workflow",
		"webapp",
		"app",
		"skill",
		"web",
		"miniprogram",
		"assistant",
		"general"
	].includes(type) || [
		"agent",
		"workflow",
		"webapp",
		"app",
		"skill",
		"web",
		"miniprogram",
		"assistant",
		"general"
	].includes(projectType) || Number.isInteger(projectTypeNumber) && projectTypeNumber > 0 && projectTypeNumber < 101;
}
async function resolveProject(access, signal, { listProjects, cli = withCli } = {}) {
	const configured = String(process.env.COZE_PROJECT_ID || "").trim();
	if (configured) {
		if (!/^\d+$/.test(configured)) throw new CozeError("COZE_PROJECT_ID 需要是扣子编程项目 ID。", 400);
		return configured;
	}
	const cacheKey = projectCacheKey(access, configuredOrgId(), configuredSpaceId());
	const cached = projectCache.get(cacheKey);
	if (cached?.expires > Date.now()) return cached.value;
	let id = await existingProject(access, signal, {
		listProjects,
		cli
	});
	if (!id && autoCreate()) id = await createdProject(access, signal, { cli });
	if (!id) throw new CozeError("扣子直连需要一个扣子编程项目作为模型授权范围。在扣子网页新建一个编程项目，或在 Magpie 启动前设置 COZE_AUTO_CREATE_PROJECT=1 让插件代建，也可以设置 COZE_PROJECT_ID 指定现有项目 ID。", 409);
	projectCache.set(cacheKey, {
		value: id,
		expires: Date.now() + 3e5
	});
	if (projectCache.size > 16) projectCache.delete(projectCache.keys().next().value);
	return id;
}
function extractRows(list) {
	if (Array.isArray(list)) return list;
	return [
		list?.projects,
		list?.items,
		list?.project_list,
		list?.list,
		list?.spaces,
		list?.space_list,
		list?.organizations,
		list?.organization_list,
		list?.orgs
	].find(Array.isArray) ?? [];
}
function extractCodingProjectIds(list) {
	const valid = extractRows(list).filter((row) => /^\d+$/.test(String(row?.id ?? row?.project_id ?? "")));
	const coding = valid.filter(isCodingProject).map((row) => String(row.id ?? row.project_id));
	if (coding.length) return coding;
	return valid.filter((row) => !row?.type && row?.project_type === void 0).map((row) => String(row.id ?? row.project_id));
}
async function candidateProjects(access, signal, { listProjects, cli = withCli } = {}) {
	if (listProjects) return extractCodingProjectIds(await listProjects(access, signal));
	const orgId = configuredOrgId();
	const spaceId = configuredSpaceId();
	const listProjectsIn = (targetOrgId, targetSpaceId) => cli(access, (run) => run([
		"code",
		"project",
		"list",
		...scopeCliArgs(targetOrgId, targetSpaceId),
		"--size",
		"20",
		"--order-by",
		"0",
		"--order-type",
		"0"
	], { signal }));
	const listSpaces = (targetOrgId) => cli(access, (run) => run([
		"space",
		"list",
		...targetOrgId ? ["--org-id", targetOrgId] : []
	], { signal }));
	const listOrganizations = () => cli(access, (run) => run(["organization", "list"], { signal }));
	let primary = [];
	try {
		primary = extractCodingProjectIds(await listProjectsIn(orgId, spaceId));
	} catch (error) {
		if (Number(error?.status) === 401) throw error;
		if (spaceId) throw error;
	}
	if (spaceId) return primary;
	if (primary.length) return primary;
	const targets = [];
	const seenSpaces = /* @__PURE__ */ new Set();
	const addTarget = (targetOrgId, targetSpaceId) => {
		const id = String(targetSpaceId ?? "");
		if (!/^\d+$/.test(id) || seenSpaces.has(id) || targets.length >= 10) return;
		seenSpaces.add(id);
		targets.push({
			orgId: targetOrgId,
			spaceId: id
		});
	};
	try {
		for (const row of extractRows(await listSpaces(orgId))) addTarget(orgId, row?.id ?? row?.space_id);
	} catch (error) {
		if (Number(error?.status) === 401) throw error;
	}
	if (!orgId) {
		let organizations = [];
		try {
			organizations = extractRows(await listOrganizations()).map((row) => String(row?.id ?? row?.org_id ?? "")).filter((id) => /^\d+$/.test(id)).slice(0, 5);
		} catch (error) {
			if (Number(error?.status) === 401) throw error;
		}
		for (const candidateOrgId of organizations) try {
			for (const row of extractRows(await listSpaces(candidateOrgId))) addTarget(candidateOrgId, row?.id ?? row?.space_id);
		} catch (error) {
			if (Number(error?.status) === 401) throw error;
		}
	}
	const found = [];
	const seenProjects = /* @__PURE__ */ new Set();
	for (const target of targets) try {
		for (const id of extractCodingProjectIds(await listProjectsIn(target.orgId, target.spaceId))) {
			if (seenProjects.has(id)) continue;
			seenProjects.add(id);
			found.push(id);
		}
	} catch (error) {
		if (Number(error?.status) === 401) throw error;
	}
	return found;
}
async function existingProject(access, signal, options) {
	const [first] = await candidateProjects(access, signal, options);
	return first ?? "";
}
async function createdProject(access, signal, { cli }) {
	const scopeArgs = scopeCliArgs(configuredOrgId(), configuredSpaceId());
	const row = await cli(access, (run) => run([
		"code",
		"project",
		"create",
		...scopeArgs,
		"--message",
		"Magpie 模型推理",
		"--type",
		"general",
		"--chat-mode",
		"ask"
	], { signal }));
	const id = String(row?.id ?? row?.project_id ?? row?.project?.id ?? "");
	if (!/^\d+$/.test(id)) throw new CozeError("扣子没有返回新建编程项目的 ID。", 502);
	return id;
}
async function resolveProjectScope(access, projectId, signal, { fetcher = fetch } = {}) {
	if (!/^\d+$/.test(String(projectId))) throw new CozeError("扣子项目 ID 无效。", 400);
	const cached = scopeCache.get(access);
	if (cached?.projectId === projectId && cached.expires > Date.now()) return cached.value;
	const response = await fetcher("https://code.coze.cn/api/ideserver_api/project/get_vibe_project", {
		method: "POST",
		redirect: "error",
		headers: {
			Authorization: "Bearer " + access,
			Accept: "application/json",
			"Content-Type": "application/json",
			Origin: "https://www.coze.cn",
			Referer: "https://www.coze.cn/"
		},
		body: `{"project_id":${projectId}}`,
		signal
	});
	const payload = await readJson$1(response);
	if (!response.ok) {
		const error = failure(payload, response.status, "读取扣子项目信息失败。");
		if (isProjectMissing(error)) invalidateProjectCache(access);
		throw error;
	}
	if (!payload || Number(payload.code) !== 0) {
		const error = failure(payload, 502, "扣子没有返回可识别的项目信息。");
		if (isProjectMissing(error)) invalidateProjectCache(access);
		throw error;
	}
	const root = payload.data ?? payload.Data;
	const info = root?.project_info ?? root;
	const projectType = Number(info?.project_type);
	const spaceId = String(info?.space_id ?? "");
	if (!Number.isFinite(projectType) || !/^\d+$/.test(spaceId)) throw new CozeError("扣子项目信息缺少项目类型或空间 ID。", 502);
	const value = {
		projectId,
		projectType,
		spaceId
	};
	scopeCache.set(access, {
		projectId,
		value,
		expires: Date.now() + 3e5
	});
	if (scopeCache.size > 16) scopeCache.delete(scopeCache.keys().next().value);
	return value;
}
async function readProjectModels({ access, projectId, projectType, spaceId, signal, fetcher = fetch }) {
	const response = await fetcher("https://code.coze.cn/v1/api/project/model_list", {
		method: "POST",
		redirect: "error",
		headers: {
			Authorization: "Bearer " + access,
			Accept: "application/json",
			"Content-Type": "application/json",
			Origin: "https://www.coze.cn",
			Referer: "https://www.coze.cn/"
		},
		body: JSON.stringify({
			project_id: projectId,
			project_type: projectType,
			space_id: spaceId,
			include_inaccessible_models: true
		}),
		signal
	});
	const payload = await readJson$1(response);
	if (!response.ok) throw failure(payload, response.status, "读取扣子项目模型目录失败。");
	if (!payload || Number(payload.code) !== 0) throw failure(payload, 502, "扣子没有返回可识别的模型目录。");
	const rows = payload.model_list ?? payload.data?.model_list;
	if (!Array.isArray(rows)) throw new CozeError("扣子返回的项目模型目录无法识别。", 502);
	return rows.filter((row) => typeof row?.name === "string" && row.name && row.is_available !== false && row.has_model_access !== false && row.is_pending_offline !== true && row.is_offline !== true);
}
async function explicitScope(access, projectId, signal, options) {
	try {
		return await resolveProjectScope(access, projectId, signal, options);
	} catch (error) {
		if (!isProjectMissing(error)) throw error;
		throw new CozeError(`指定的 COZE_PROJECT_ID（${projectId}）无法被当前扣子编程接口识别（可能是空间 ID，或新版扣子编程页项目暂不支持旧接口）。请运行 coze code project list 获取兼容的项目 ID，或清除 COZE_PROJECT_ID 让插件自动发现，也可设置 COZE_AUTO_CREATE_PROJECT=1 自动创建。`, 404);
	}
}
async function directScope(access, signal, options) {
	if (options.projectId) {
		const projectId = String(options.projectId);
		return {
			projectId,
			scope: await explicitScope(access, projectId, signal, options)
		};
	}
	const configured = String(process.env.COZE_PROJECT_ID || "").trim();
	if (configured) return {
		projectId: configured,
		scope: await explicitScope(access, configured, signal, options)
	};
	const projectId = await resolveProject(access, signal, options);
	try {
		return {
			projectId,
			scope: await resolveProjectScope(access, projectId, signal, options)
		};
	} catch (error) {
		if (!isProjectMissing(error)) throw error;
		invalidateProjectCache(access);
		const candidates = await candidateProjects(access, signal, options);
		for (const id of candidates) {
			if (id === projectId) continue;
			try {
				const scope = await resolveProjectScope(access, id, signal, options);
				projectCache.set(projectCacheKey(access, configuredOrgId(), configuredSpaceId()), {
					value: id,
					expires: Date.now() + 3e5
				});
				if (projectCache.size > 16) projectCache.delete(projectCache.keys().next().value);
				return {
					projectId: id,
					scope
				};
			} catch (next) {
				if (!isProjectMissing(next)) throw next;
				invalidateProjectCache(access);
			}
		}
		throw error;
	}
}
async function directModels(access, signal, options = {}) {
	const { projectId, scope } = await directScope(access, signal, options);
	const projectRows = await readProjectModels({
		access,
		signal,
		fetcher: options.fetcher,
		...scope
	});
	const choices = /* @__PURE__ */ new Map();
	const routeRows = /* @__PURE__ */ new Map();
	const byName = /* @__PURE__ */ new Map();
	const aliasRows = /* @__PURE__ */ new Map();
	for (const row of projectRows) {
		const choice = modelChoice(row, "project");
		if (!choice.id) continue;
		choices.set(choice.id, {
			...choice,
			providerID: MODEL
		});
		routeRows.set(choice.id, "project");
		byName.set(normalizeName(choice.name), choice.id);
	}
	try {
		const integrationRows = await readInferenceModels({
			access,
			projectId,
			signal,
			fetcher: options.fetcher
		});
		for (const row of integrationRows) {
			if (!row?.model_id || row.is_offline) continue;
			const choice = modelChoice(row, "integration");
			if (!choice.id) continue;
			const key = normalizeName(choice.name);
			if (choices.has(choice.id)) {
				const prior = choices.get(choice.id);
				choices.set(choice.id, {
					...prior,
					...choice,
					id: prior.id,
					name: prior.name,
					providerID: MODEL
				});
				routeRows.set(choice.id, "integration");
			} else if (byName.has(key)) {
				const targetId = byName.get(key);
				const prior = choices.get(targetId);
				if (prior) {
					choices.set(targetId, {
						...prior,
						...choice,
						id: prior.id,
						name: prior.name,
						providerID: MODEL
					});
					routeRows.set(targetId, "integration");
					aliasRows.set(targetId, choice.id);
				}
			} else {
				choices.set(choice.id, {
					...choice,
					providerID: MODEL
				});
				routeRows.set(choice.id, "integration");
				byName.set(key, choice.id);
			}
		}
	} catch (error) {
		if (error?.status === 401) throw error;
	}
	modelRoutes.clear();
	modelAliases.clear();
	const catalog = /* @__PURE__ */ new Map();
	for (const [id, choice] of choices) {
		const route = routeRows.get(id) ?? "project";
		if (isNativeOnly() && route !== "integration") continue;
		catalog.set(id, channelChoice(choice, route));
		modelRoutes.set(id, route);
		if (aliasRows.has(id)) modelAliases.set(id, aliasRows.get(id));
	}
	return catalog;
}
function routeOfModel(id) {
	return modelRoutes.get(id) ?? modelRoutes.get(catalogModelId(id)) ?? (/^doubao-seed-2-[0-9]-.+\d{6}$/.test(id) ? "integration" : "project");
}
// src/coze/project-chat.mjs
var project_chat_exports = /* @__PURE__ */ __exportAll({
	cancelConversationMessage: () => cancelConversationMessage,
	clearProjectSessions: () => clearProjectSessions,
	collectBlockedTags: () => collectBlockedTags,
	projectDeltaPrompt: () => projectDeltaPrompt,
	projectPrompt: () => projectPrompt,
	projectReply: () => projectReply,
	resolveChatMode: () => resolveChatMode,
	resolveCloudToolGraceMs: () => resolveCloudToolGraceMs
});
const CODE_ORIGIN = "https://code.coze.cn";
const WEB_ORIGIN = "https://www.coze.cn";
const PROJECT_API = "/v1/api/project";
const CHAT_MODES = Object.freeze([
	{
		name: "agent",
		value: 0
	},
	{
		name: "ask",
		value: 1
	},
	{
		name: "dangerous_confirm",
		value: 2
	},
	{
		name: "plan",
		value: 4
	}
]);
const DEFAULT_CHAT_MODE = CHAT_MODES[1];
const FRONTIER_AID = "1008033";
const TEMP_TITLE = "Magpie 临时推理";
const CLEANUP_DELAYS = [
	0,
	150,
	500,
	1e3
];
const DEFAULT_AGENT_TOOLS = Object.freeze({
	enable_image_gen: false,
	enable_web_search: false
});
const AGENT_TOOLS_TTL = 6e5;
const MAX_IDLE_SESSIONS = 4;
const devices = /* @__PURE__ */ new Map();
const agentToolsCache = /* @__PURE__ */ new Map();
const idleSessions = [];
const pendingDeletes = /* @__PURE__ */ new Set();
let exitHookInstalled = false;
function debugEnabled() {
	return /^(1|true|yes)$/i.test(String(process.env.COZE_DEBUG || ""));
}
/**
* Resolve the project conversation mode from an explicit option, the
* COZE_CHAT_MODE environment variable, or the automatic policy.
* @param override - the mode passed to projectReply, if any.
* @param options - toolsActive selects dangerous_confirm for auto mode.
* @returns the mode name and the numeric value sent to Coze.
*/
function resolveChatMode(override, options = {}) {
	const toolsActive = options?.toolsActive === true;
	const raw = (override === void 0 || override === null ? "" : String(override).trim()) || String(process.env.COZE_CHAT_MODE || "").trim() || "auto";
	const lowered = raw.toLowerCase();
	if (lowered === "auto") {
		const name = toolsActive ? "dangerous_confirm" : DEFAULT_CHAT_MODE.name;
		return { ...CHAT_MODES.find((mode) => mode.name === name) };
	}
	const named = CHAT_MODES.find((mode) => mode.name === lowered);
	if (named) return { ...named };
	if (/^\d+$/.test(raw)) {
		const value = Number(raw);
		const numeric = CHAT_MODES.find((mode) => mode.value === value);
		if (numeric) return { ...numeric };
	}
	throw new CozeError("COZE_CHAT_MODE 只支持 auto、ask、agent、dangerous_confirm、plan（或 0/1/2/4）。", 400);
}
/**
* Resolve the cloud tool grace period. An explicit option wins, then the
* COZE_CLOUD_TOOL_GRACE_MS environment variable, then the 12 second default.
* @param override - the value passed to projectReply, if any.
* @returns the grace period in milliseconds; 0 disables the guard.
*/
function resolveCloudToolGraceMs(override) {
	const numeric = (value) => {
		if (value === void 0 || value === null) return void 0;
		const text = String(value).trim();
		if (!text || !/^\d+$/.test(text)) return void 0;
		return Number(text);
	};
	const explicit = numeric(override);
	if (explicit !== void 0) return explicit;
	const configured = numeric(process.env.COZE_CLOUD_TOOL_GRACE_MS);
	return configured === void 0 ? 12e3 : configured;
}
function canonicalJson(value) {
	if (value === void 0) return "null";
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
	return JSON.stringify(value);
}
function sha256(text) {
	return createHash("sha256").update(text).digest("hex");
}
function canonicalArgs(value) {
	if (value === void 0 || value === null) return "{}";
	const text = typeof value === "string" ? value.trim() : JSON.stringify(value);
	if (!text) return "{}";
	try {
		return canonicalJson(JSON.parse(text));
	} catch {
		return text;
	}
}
function messageHash(message) {
	return sha256(canonicalJson(message));
}
function summarizeAssistant(content, toolCalls) {
	return {
		text: String(content ?? "").trim(),
		toolCalls: (toolCalls ?? []).map((call) => ({
			name: call?.function?.name ?? "",
			canonicalArgs: canonicalArgs(call?.function?.arguments)
		}))
	};
}
function trackDelete(task) {
	const promise = Promise.resolve(task).catch(() => {});
	pendingDeletes.add(promise);
	promise.finally(() => pendingDeletes.delete(promise));
	return promise;
}
function deleteEntry(entry) {
	return deleteConversation({
		access: entry.access,
		projectId: entry.projectId,
		conversationId: entry.conversationId,
		fetcher: entry.fetcher
	});
}
function expireSession(entry) {
	const index = idleSessions.indexOf(entry);
	if (index < 0) return;
	idleSessions.splice(index, 1);
	if (entry.timer) clearTimeout(entry.timer);
	entry.timer = void 0;
	trackDelete(deleteEntry(entry));
}
function discardSession(entry) {
	const index = idleSessions.indexOf(entry);
	if (index >= 0) idleSessions.splice(index, 1);
	if (entry.timer) clearTimeout(entry.timer);
	entry.timer = void 0;
	trackDelete(deleteEntry(entry));
}
function assistantMatches(message, expected) {
	if (!message || message.role !== "assistant") return false;
	let text;
	try {
		text = contentText(message.content).trim();
	} catch {
		return false;
	}
	if (text !== expected.text) return false;
	const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
	if (calls.length !== expected.toolCalls.length) return false;
	for (let index = 0; index < calls.length; index += 1) {
		if ((calls[index]?.function?.name ?? "") !== expected.toolCalls[index].name) return false;
		if (canonicalArgs(calls[index]?.function?.arguments) !== expected.toolCalls[index].canonicalArgs) return false;
	}
	return true;
}
function matchSession(entry, messages) {
	const prefix = entry.sentInputHashes.length;
	if (messages.length <= prefix + 1) return null;
	for (let index = 0; index < prefix; index += 1) if (messageHash(messages[index]) !== entry.sentInputHashes[index]) return null;
	const assistant = messages[prefix];
	if (!assistant || assistant.role !== "assistant") return null;
	if (!assistantMatches(assistant, entry.expectedAssistant)) return null;
	const delta = messages.slice(prefix + 1);
	return delta.length ? delta : null;
}
function leaseSession(key, messages) {
	const now = Date.now();
	let best;
	for (const entry of idleSessions) {
		if (entry.key !== key || entry.expiresAt <= now) continue;
		const delta = matchSession(entry, messages);
		if (!delta) continue;
		if (!best || entry.lastUsed > best.entry.lastUsed) best = {
			entry,
			delta
		};
	}
	if (!best) return null;
	const index = idleSessions.indexOf(best.entry);
	if (index >= 0) idleSessions.splice(index, 1);
	if (best.entry.timer) clearTimeout(best.entry.timer);
	best.entry.timer = void 0;
	best.entry.lastUsed = Date.now();
	return {
		entry: best.entry,
		deltaMessages: best.delta
	};
}
function poolSession(entry, ttlMs) {
	entry.expiresAt = Date.now() + ttlMs;
	entry.lastUsed = Date.now();
	entry.timer = setTimeout(() => {
		expireSession(entry);
	}, ttlMs);
	entry.timer.unref?.();
	idleSessions.push(entry);
	while (idleSessions.length > MAX_IDLE_SESSIONS) {
		let oldest = 0;
		for (let index = 1; index < idleSessions.length; index += 1) if (idleSessions[index].lastUsed < idleSessions[oldest].lastUsed) oldest = index;
		const [evicted] = idleSessions.splice(oldest, 1);
		if (evicted?.timer) clearTimeout(evicted.timer);
		if (evicted) trackDelete(deleteEntry(evicted));
	}
	installExitHook();
}
function sessionKey(access, projectId, model, toolOptions, chatModeValue) {
	return sha256(canonicalJson({
		access,
		projectId,
		model,
		toolsDigest: sha256(canonicalJson({
			tools: Array.isArray(toolOptions?.tools) ? toolOptions.tools : [],
			parallelToolCalls: toolOptions?.parallelToolCalls !== false
		})),
		chatMode: chatModeValue
	}));
}
/**
* Drop every idle temporary conversation and wait for all background deletes.
* Used by tests, plugin disposal, logout, and process signals.
*/
async function clearProjectSessions() {
	const sessions = idleSessions.splice(0);
	for (const entry of sessions) {
		if (entry.timer) clearTimeout(entry.timer);
		entry.timer = void 0;
		trackDelete(deleteEntry(entry));
	}
	while (pendingDeletes.size) await Promise.allSettled([...pendingDeletes]);
}
function installExitHook() {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.once("beforeExit", () => {
		if (idleSessions.length) clearProjectSessions();
	});
}
function apiHeaders(access, accept = "application/json") {
	return {
		Authorization: "Bearer " + access,
		Accept: accept,
		"Content-Type": "application/json",
		Origin: WEB_ORIGIN,
		Referer: WEB_ORIGIN + "/"
	};
}
function responseData(payload) {
	if (payload?.code != null && Number(payload.code) !== 0) throw cozeFailure({
		code: payload.code,
		message: payload.msg || payload.message,
		fallback: "扣子接口请求失败。"
	});
	return payload?.Data ?? payload?.data ?? payload;
}
async function readJson(response) {
	try {
		return await response.json();
	} catch {
		return null;
	}
}
async function requestJson(fetcher, url, init, what) {
	const response = await fetcher(url, {
		redirect: "error",
		...init
	});
	const payload = await readJson(response);
	if (!response.ok) throw cozeFailure({
		code: payload?.code ?? payload?.error?.code,
		message: payload?.msg ?? payload?.message ?? payload?.error?.message,
		status: response.status,
		fallback: `${what}失败（HTTP ${response.status}）。`
	});
	if (!payload || typeof payload !== "object") throw new CozeError(`${what}返回了无效数据。`, 502);
	return responseData(payload);
}
async function createConversation({ access, projectId, signal, fetcher }) {
	const id = (await requestJson(fetcher, `${CODE_ORIGIN}${PROJECT_API}/${projectId}/conversation/create`, {
		method: "POST",
		headers: apiHeaders(access),
		body: JSON.stringify({
			title: TEMP_TITLE,
			new_worktree: false
		}),
		signal
	}, "创建扣子临时推理会话"))?.id;
	if (typeof id !== "string" || !id) throw new CozeError("扣子没有返回临时推理会话 ID。", 502);
	return id;
}
async function fetchDisabledAgentTools({ access, signal, fetcher }) {
	const cached = agentToolsCache.get(access);
	if (cached && cached.expires > Date.now()) {
		agentToolsCache.delete(access);
		agentToolsCache.set(access, cached);
		return cached.value;
	}
	const value = { ...DEFAULT_AGENT_TOOLS };
	try {
		const response = await fetcher(`${CODE_ORIGIN}${PROJECT_API}/tools`, {
			method: "GET",
			redirect: "error",
			headers: apiHeaders(access),
			signal
		});
		const payload = await readJson(response);
		if (response.ok && payload) {
			const projectTypes = (payload.data ?? payload.Data ?? payload)?.project_types;
			if (Array.isArray(projectTypes)) {
				for (const projectType of projectTypes) for (const tool of projectType?.tools ?? []) if (typeof tool?.name === "string" && tool.name) value[tool.name] = false;
			}
		}
	} catch {}
	agentToolsCache.set(access, {
		value,
		expires: Date.now() + AGENT_TOOLS_TTL
	});
	if (agentToolsCache.size > 16) agentToolsCache.delete(agentToolsCache.keys().next().value);
	return value;
}
async function configureConversation({ access, projectId, conversationId, model, chatMode = DEFAULT_CHAT_MODE.value, signal, fetcher }) {
	const disabledAgentTools = await fetchDisabledAgentTools({
		access,
		signal,
		fetcher
	});
	const payload = {
		mode: chatMode,
		model_setting: { model_name: model },
		agent_tools: disabledAgentTools,
		skill_setting: { skills: [] }
	};
	const url = `${CODE_ORIGIN}${PROJECT_API}/${projectId}/conversation/${conversationId}/update_setting`;
	try {
		await requestJson(fetcher, url, {
			method: "POST",
			headers: apiHeaders(access),
			body: JSON.stringify(payload),
			signal
		}, "设置扣子临时推理模型");
	} catch (error) {
		if (Number(error?.status) !== 400) throw error;
		const legacy = { ...payload };
		delete legacy.skill_setting;
		await requestJson(fetcher, url, {
			method: "POST",
			headers: apiHeaders(access),
			body: JSON.stringify(legacy),
			signal
		}, "设置扣子临时推理模型");
	}
}
async function initializeSession({ access, projectId, conversationId, signal, fetcher }) {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const row = await requestJson(fetcher, `${CODE_ORIGIN}${PROJECT_API}/${projectId}/chat/history?limit=10&conversation_id=${encodeURIComponent(conversationId)}`, {
			method: "GET",
			headers: apiHeaders(access),
			signal
		}, "初始化扣子临时推理会话");
		if (typeof row?.session_id === "string" && row.session_id) return row.session_id;
		if (attempt < 2) await setTimeout$1(150 * (attempt + 1), void 0, { signal });
	}
	throw new CozeError("扣子没有返回临时推理会话上下文 ID。", 502);
}
async function frontierDevice(access, signal, fetcher) {
	const cached = devices.get(access);
	if (cached && cached.expires > Date.now()) return cached.id;
	const row = await requestJson(fetcher, `${WEB_ORIGIN}/api/coze_claw/resource/get_frontier_key?aid=${FRONTIER_AID}`, {
		method: "GET",
		headers: apiHeaders(access),
		signal
	}, "读取扣子推理设备标识");
	const id = String(row?.device_id ?? "");
	if (!/^\d+$/.test(id)) throw new CozeError("扣子没有返回有效的推理设备标识。", 502);
	devices.set(access, {
		id,
		expires: Date.now() + 3e5
	});
	if (devices.size > 16) devices.delete(devices.keys().next().value);
	return id;
}
function contentText(content) {
	if (typeof content === "string") return content;
	if (content === null || content === void 0) return "";
	if (!Array.isArray(content) || !content.every((part) => part?.type === "text" && typeof part.text === "string")) throw new CozeError("扣子扩展模型通道目前只接受文本聊天内容。", 400);
	return content.map((part) => part.text).join("");
}
function transcriptOf(messages) {
	return messages.map((message) => {
		if (message.role === "assistant" && message.tool_calls?.length) {
			const calls = message.tool_calls.map((call) => `助手请求调用接口（id="${call.id}"，名称="${call.function.name}"）：\n${call.function.arguments}`).join("\n");
			const text = contentText(message.content);
			const body = text ? `助手：\n${text}` : "";
			return body ? `${body}\n${calls}` : calls;
		}
		if (message.role === "tool") return `接口返回结果（id="${message.tool_call_id ?? ""}"，名称="${message.name ?? ""}"）：\n${contentText(message.content)}`;
		if (message.role === "system" || message.role === "developer") return `对话背景与约定：\n${contentText(message.content)}`;
		if (message.role === "user") return `用户：\n${contentText(message.content)}`;
		return `助手：\n${contentText(message.content)}`;
	}).join("\n\n");
}
const BLOCKED_TAG_PATTERN = /\bcoze_tool_call_[A-Za-z0-9_-]{1,24}\b/g;
/**
* Collect every tool-call tag that already appears in the conversation.
* @param messages - the request messages.
* @returns the set of blocked tag names.
*/
function collectBlockedTags(messages) {
	const blocked = /* @__PURE__ */ new Set();
	const visit = (value) => {
		if (typeof value === "string") {
			for (const match of value.matchAll(BLOCKED_TAG_PATTERN)) blocked.add(match[0]);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		if (value && typeof value === "object") for (const item of Object.values(value)) visit(item);
	};
	for (const message of Array.isArray(messages) ? messages : []) visit(message);
	return blocked;
}
const ASK_MODE_CLARIFICATION = "即使当前会话处于只读问答模式，输出接口调用标签本身也只是生成普通文本，不会修改当前云端工作区中的任何文件；所有读取、创建或写入本地文件的操作都由外部客户端程序在用户本机完成，请正常输出对应的写入或命令类接口调用标签，不要以问答模式只读为由拒绝。";
function recencyAnchor(toolOptions) {
	const names = (toolOptions?.tools ?? []).map((tool) => tool.function?.name).filter(Boolean).slice(0, 40);
	const tag = toolOptions?.tag;
	const choice = toolOptions?.toolChoice;
	const choiceText = choice === "required" ? "required：必须至少输出一个接口调用标签" : typeof choice === "object" && choice?.function?.name ? `指定接口 ${choice.function.name}：必须调用该接口` : "auto：需要接口时输出调用标签，否则直接回答";
	const parallelText = toolOptions?.parallelToolCalls === false ? "本轮最多输出一个接口调用标签。" : "本轮可以输出一个或多个接口调用标签。";
	return [
		`本轮可用外部接口：${names.length ? names.join(", ") : "（无）"}`,
		...tag ? [`接口调用格式：<${tag}>{"name":"接口名","arguments":{...}}</${tag}>`] : [],
		`本轮要求：${choiceText}；${parallelText}`
	];
}
function projectPrompt(messages, toolOptions) {
	const transcript = transcriptOf(messages);
	const active = toolOptions?.active === true;
	return [
		...active ? [
			"下面是一段需要你代为生成下一条回复的外部对话上下文，与当前云端工作区无关，不需要读取或修改工作区文件。",
			"下面列出的外部接口由调用方本地程序负责执行，不需要你亲自运行这些接口；当你判断需要调用外部接口获取信息或执行操作时，只需按规定格式输出调用请求文本，本地程序解析执行后会把结果发回给你；若不需要调用接口，则直接输出回答给用户的文本。",
			ASK_MODE_CLARIFICATION,
			"输出简洁直接，不要复述格式说明，输出接口调用标签后即可结束本轮回复。"
		] : [
			"下面是一段需要你代为生成下一条回复的外部对话上下文，与当前云端工作区无关。",
			"请把下面的对话记录作为完整上下文，直接回答最后一条用户消息。",
			"本轮只需要输出回复给用户的文本，不要使用或调用任何工具。",
			"输出简洁直接，不要复述这段说明。"
		],
		...active ? ["", toolInstructions(toolOptions)] : [],
		"",
		"以下是这段外部对话的完整记录：",
		transcript,
		...active ? ["", ...recencyAnchor(toolOptions)] : ["", "本轮直接输出回复给用户的文本即可。"]
	].join("\n");
}
function projectDeltaPrompt(deltaMessages, toolOptions) {
	const active = toolOptions?.active === true;
	const tag = toolOptions?.tag;
	return [
		...active ? [
			"继续同一轮外部对话，只处理下面的新增消息。",
			...tag ? [`如需调用外部接口，继续使用同一个接口调用格式：<${tag}>{"name":"接口名","arguments":{...}}</${tag}>。`] : ["如需调用外部接口，继续使用同一个接口调用格式。"],
			ASK_MODE_CLARIFICATION
		] : ["继续同一轮外部对话，只处理下面的新增消息。", "本轮直接回复文本，不要使用接口调用标签，也不要使用或调用任何工具。"],
		"",
		"以下是这段外部对话新增的部分：",
		transcriptOf(deltaMessages),
		...active ? ["", ...recencyAnchor(toolOptions)] : ["", "本轮直接输出回复给用户的文本即可。"]
	].join("\n");
}
function integerJson(payload, field, value) {
	if (!/^\d+$/.test(String(value))) throw new CozeError("扣子返回了无效的整数标识。", 502);
	const marker = `__MAGPIE_${field.toUpperCase()}_${randomUUID()}__`;
	const probe = {
		...payload,
		[field]: marker
	};
	return JSON.stringify(probe).replace(JSON.stringify(marker), String(value));
}
async function sendMessage({ access, projectId, conversationId, sessionId, prompt, deviceId, chatMode = DEFAULT_CHAT_MODE.value, signal, fetcher }) {
	const marker = randomBytes(16).toString("base64url").slice(0, 21);
	const body = integerJson({
		message: {
			content: { query: { prompt: [{
				type: "text",
				content: { text: prompt }
			}] } },
			session_id: sessionId,
			type: "query",
			project_id: projectId,
			conversation_id: conversationId,
			context: { agent: { chat_mode: chatMode } },
			local_msg_id: marker
		},
		project_id: projectId
	}, "device_id", deviceId);
	const response = await fetcher(`${CODE_ORIGIN}${PROJECT_API}/${projectId}/chat/message/send`, {
		method: "POST",
		redirect: "error",
		headers: apiHeaders(access, "text/event-stream"),
		body,
		signal
	});
	if (!response.ok) {
		const payload = await readJson(response);
		throw cozeFailure({
			code: payload?.code ?? payload?.error?.code,
			message: payload?.msg ?? payload?.message ?? payload?.error?.message,
			status: response.status,
			fallback: `发送扣子临时推理消息失败（HTTP ${response.status}）。`
		});
	}
	if (!(response.headers.get("content-type") || "").includes("text/event-stream")) {
		const payload = await readJson(response);
		if (payload) responseData(payload);
		throw new CozeError("扣子扩展模型通道没有返回流式回复。", 502);
	}
	return response;
}
async function deleteConversation({ access, projectId, conversationId, fetcher }) {
	for (const wait of CLEANUP_DELAYS) {
		if (wait) await setTimeout$1(wait);
		try {
			await requestJson(fetcher, `${CODE_ORIGIN}${PROJECT_API}/${projectId}/conversation/${conversationId}/delete`, {
				method: "POST",
				headers: apiHeaders(access),
				body: "{}",
				signal: AbortSignal.timeout(1e4)
			}, "清理扣子临时推理会话");
			return;
		} catch {}
	}
}
/**
* Ask Coze to cancel the running message of one conversation.
* The call is best effort: a failure never changes what the client sees.
* @param options - the access token, project, conversation and fetcher.
* @returns nothing; the promise never rejects.
*/
async function cancelConversationMessage({ access, projectId, conversationId, fetcher = fetch }) {
	try {
		await fetcher(`${CODE_ORIGIN}${PROJECT_API}/${projectId}/chat/message/cancel`, {
			method: "POST",
			redirect: "error",
			headers: apiHeaders(access),
			body: JSON.stringify({ conversation_id: conversationId }),
			signal: AbortSignal.timeout(5e3)
		});
	} catch {}
}
function safeError(error, status = 502) {
	if (error instanceof CozeError) return error;
	const message = String(error?.message || "");
	if (error?.name === "AbortError" || /aborted/i.test(message)) return new CozeError("扣子扩展模型请求已取消。", 499);
	if (error?.name === "TimeoutError" || /timeout/i.test(message)) return new CozeError("等待扣子扩展模型回复超时。", 504);
	return new CozeError("扣子扩展模型请求失败。", status);
}
function cloudToolTimeoutError() {
	return new CozeError("扣子云端代理误触发了平台内置工具且长时间未回复，已主动取消，请重试。", 502);
}
function cloudConfirmError() {
	return new CozeError("扣子云端代理请求了网页端审批确认，已主动取消，请重试或切换到原生工具调用模型。", 502);
}
function projectError(cause, stats) {
	if (stats?.cloudConfirmEvents > 0) return cloudConfirmError();
	if (stats?.cloudToolTimedOut) return cloudToolTimeoutError();
	return safeError(cause);
}
function eventError(event) {
	const detail = event?.content?.error;
	if (!detail) return null;
	return cozeFailure({
		code: detail.code,
		message: detail.error_msg || detail.message,
		fallback: "扣子扩展模型请求失败。"
	});
}
async function* projectEvents(body) {
	if (!body) throw new CozeError("扣子扩展模型没有返回可读取的流。", 502);
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split(/\r?\n/);
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				if (!line.startsWith("data:")) continue;
				const raw = line.slice(5).trim();
				if (!raw || raw === "[DONE]") continue;
				try {
					yield JSON.parse(raw);
				} catch {
					throw new CozeError("扣子扩展模型返回了无效的流式事件。", 502);
				}
			}
		}
		buffer += decoder.decode();
		for (const line of buffer.split(/\r?\n/)) {
			if (!line.startsWith("data:")) continue;
			const raw = line.slice(5).trim();
			if (!raw || raw === "[DONE]") continue;
			try {
				yield JSON.parse(raw);
			} catch {
				throw new CozeError("扣子扩展模型返回了无效的流式事件。", 502);
			}
		}
	} finally {
		try {
			await reader.cancel();
		} catch {}
	}
}
const CLOUD_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
function cloudToolNameOf(event) {
	const request = event?.content?.tool_request;
	for (const value of [
		request?.name,
		request?.tool_name,
		request?.function_name
	]) if (typeof value === "string" && CLOUD_TOOL_NAME.test(value)) return value;
	return "";
}
async function* observeEvents(events, stats, hooks = {}) {
	try {
		for await (const event of events) {
			const type = String(event?.type ?? "");
			if (type) stats.seenEvents[type] = (stats.seenEvents[type] ?? 0) + 1;
			if (type === "tool_request") {
				stats.internalToolRequests += 1;
				stats.dirty = true;
				stats.awaitingPostToolAnswer = true;
				const name = cloudToolNameOf(event);
				if (name && stats.cloudToolNames.length < 10 && !stats.cloudToolNames.includes(name)) stats.cloudToolNames.push(name);
				hooks.onToolRequest?.();
			}
			if (type && !NORMAL_EVENT_TYPES.has(type) && CLOUD_CONFIRM_EVENT.test(type)) {
				stats.dirty = true;
				stats.cloudConfirmEvents += 1;
				hooks.onCloudConfirm?.();
			}
			if (type === "thinking") stats.thinkingChars += String(event?.content?.thinking ?? "").length;
			if (type === "answer") {
				const text = String(event?.content?.answer ?? "");
				stats.answerChars += text.length;
				if (text.trim()) {
					stats.hasAnswerText = true;
					stats.awaitingPostToolAnswer = false;
					hooks.onAnswer?.();
				}
			}
			if (type === "message_end") {
				stats.awaitingPostToolAnswer = false;
				hooks.onEnd?.();
			}
			if (stats.firstEventAt == null) stats.firstEventAt = Date.now();
			yield event;
		}
	} finally {
		stats.awaitingPostToolAnswer = false;
		hooks.onEnd?.();
	}
}
function usageOf(event) {
	const cost = event?.content?.message_end?.token_cost;
	if (!cost) return void 0;
	return {
		prompt_tokens: Number(cost.input_tokens) || 0,
		completion_tokens: Number(cost.output_tokens) || 0,
		total_tokens: Number(cost.total_tokens) || 0
	};
}
function chunk({ id, created, model, delta, finishReason = null, usage }) {
	return "data: " + JSON.stringify({
		id,
		object: "chat.completion.chunk",
		created,
		model,
		choices: [{
			index: 0,
			delta,
			finish_reason: finishReason
		}],
		...usage ? { usage } : {}
	}) + "\n\n";
}
function replyDelta(event) {
	if (event.type === "thinking" && event.content?.thinking) return { reasoning_content: String(event.content.thinking) };
	if (event.type === "answer" && event.content?.answer) return { content: String(event.content.answer) };
	return null;
}
const NORMAL_EVENT_TYPES = /* @__PURE__ */ new Set([
	"message_start",
	"message_end",
	"thinking",
	"answer",
	"error",
	"message_enqueued",
	"ack",
	"context",
	"setting_changed",
	"conversation_changed",
	"session_changed",
	"queue_changed",
	"tool_request",
	"tool_process",
	"tool_response"
]);
const CLOUD_CONFIRM_EVENT = /(?:confirm|approv|interrupt|permission|wait_?input)/i;
function hasInternalOnlyEvents(stats) {
	return Object.keys(stats.seenEvents).some((type) => !NORMAL_EVENT_TYPES.has(type));
}
function emptyVisibleReplyError(stats) {
	if (stats.cloudConfirmEvents > 0) return cloudConfirmError();
	if (stats.cloudToolTimedOut) return cloudToolTimeoutError();
	if (stats.internalToolRequests > 0) return new CozeError("扣子云端代理误触发了平台内置工具，未返回客户端回复，请重试。", 502);
	if (stats.thinkingChars > 0 || hasInternalOnlyEvents(stats)) return new CozeError("扣子扩展模型仅返回了思考过程或平台内部事件，未输出可见回复或工具调用，请重试（或设置 COZE_CHAT_MODE=dangerous_confirm）。", 502);
	return new CozeError("扣子扩展模型未返回文本。", 502);
}
function openStream(events, { model, signal, parser, heartbeatMs = 5e3, stats, report, finalize, result, markTtfb }) {
	const id = "chatcmpl-" + randomUUID().replaceAll("-", "");
	const created = Math.floor(Date.now() / 1e3);
	const encoder = new TextEncoder();
	let settled = false;
	let stopHeartbeat = () => {};
	const settle = (status, error) => {
		if (settled) return;
		settled = true;
		result.aborted = status === "aborted" || Boolean(signal?.aborted);
		result.error = error ?? null;
		try {
			finalize(result);
		} catch {}
		report(status, error);
	};
	const onAbort = () => {
		events.return().catch(() => {});
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	const body = new ReadableStream({
		async start(controller) {
			let emittedFinish = false;
			let heartbeatTimer;
			let closed = false;
			const clearHeartbeat = () => {
				if (heartbeatTimer) {
					clearTimeout(heartbeatTimer);
					heartbeatTimer = void 0;
				}
			};
			stopHeartbeat = clearHeartbeat;
			const scheduleHeartbeat = () => {
				clearHeartbeat();
				if (closed) return;
				heartbeatTimer = setTimeout(() => {
					heartbeatTimer = void 0;
					if (closed) return;
					try {
						controller.enqueue(encoder.encode(": keepalive\n\n"));
					} catch {
						closed = true;
						return;
					}
					scheduleHeartbeat();
				}, heartbeatMs);
				heartbeatTimer.unref?.();
			};
			const write = (text) => {
				if (closed) return;
				controller.enqueue(encoder.encode(text));
				scheduleHeartbeat();
			};
			const close = () => {
				closed = true;
				clearHeartbeat();
				controller.close();
			};
			try {
				write(chunk({
					id,
					created,
					model,
					delta: {
						role: "assistant",
						content: ""
					}
				}));
				markTtfb?.();
				for await (const event of events) {
					const error = eventError(event);
					if (error) throw error;
					if (event.type === "answer" && parser) for (const parsed of parser.push(String(event.content?.answer ?? ""))) if (parsed.type === "text") {
						result.content += parsed.text;
						write(chunk({
							id,
							created,
							model,
							delta: { content: parsed.text }
						}));
					} else {
						result.toolCalls.push(parsed.call);
						write(chunk({
							id,
							created,
							model,
							delta: { tool_calls: [parsed.call] }
						}));
					}
					else {
						const delta = replyDelta(event);
						if (delta) {
							if (delta.content) result.content += delta.content;
							write(chunk({
								id,
								created,
								model,
								delta
							}));
						}
					}
					if (event.type === "message_end") {
						emittedFinish = true;
						for (const parsed of parser?.flush() ?? []) if (parsed.type === "text") {
							if (!parsed.text) continue;
							result.content += parsed.text;
							write(chunk({
								id,
								created,
								model,
								delta: { content: parsed.text }
							}));
						} else {
							result.toolCalls.push(parsed.call);
							write(chunk({
								id,
								created,
								model,
								delta: { tool_calls: [parsed.call] }
							}));
						}
						if (!result.content.trim() && !result.toolCalls.length) {
							stats.dirty = true;
							throw emptyVisibleReplyError(stats);
						}
						write(chunk({
							id,
							created,
							model,
							delta: {},
							finishReason: result.toolCalls.length ? "tool_calls" : "stop",
							usage: usageOf(event)
						}));
					}
				}
				if (signal?.aborted) throw new CozeError("扣子扩展模型请求已取消。", 499);
				if (!emittedFinish) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
				if (!result.content.trim() && !result.toolCalls.length) {
					stats.dirty = true;
					throw emptyVisibleReplyError(stats);
				}
				result.completed = true;
				write("data: [DONE]\n\n");
				close();
				settle("ok");
			} catch (cause) {
				const error = projectError(cause, stats);
				const status = error.status === 499 || signal?.aborted ? "aborted" : "error";
				try {
					write("data: " + JSON.stringify(errorBody(error)) + "\n\n");
					write("data: [DONE]\n\n");
					close();
				} catch {}
				settle(status, error);
			} finally {
				signal?.removeEventListener("abort", onAbort);
				clearHeartbeat();
				try {
					await events.return();
				} catch {}
			}
		},
		async cancel() {
			stopHeartbeat();
			try {
				await events.return();
			} catch {}
			settle("aborted", new CozeError("扣子扩展模型请求已取消。", 499));
		}
	});
	return new Response(body, { headers: {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache"
	} });
}
async function collectReply(events, model, parser, stats) {
	let content = "";
	let reasoning = "";
	let usage;
	let ended = false;
	const toolCalls = [];
	for await (const event of events) {
		const error = eventError(event);
		if (error) throw error;
		if (event.type === "answer" && parser) for (const parsed of parser.push(String(event.content?.answer ?? ""))) if (parsed.type === "text") content += parsed.text;
		else toolCalls.push(parsed.call);
		else {
			const delta = replyDelta(event);
			if (delta?.reasoning_content) reasoning += delta.reasoning_content;
			if (delta?.content) content += delta.content;
		}
		if (event.type === "message_end") {
			ended = true;
			usage = usageOf(event) ?? usage;
			for (const parsed of parser?.flush() ?? []) if (parsed.type === "text") content += parsed.text;
			else toolCalls.push(parsed.call);
			if (!content.trim() && !toolCalls.length) {
				stats.dirty = true;
				throw emptyVisibleReplyError(stats);
			}
		}
	}
	if (!ended) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
	if (!content.trim() && !toolCalls.length) {
		stats.dirty = true;
		throw emptyVisibleReplyError(stats);
	}
	const message = {
		role: "assistant",
		content: content || (toolCalls.length ? null : "")
	};
	if (reasoning) message.reasoning_content = reasoning;
	if (toolCalls.length) message.tool_calls = toolCalls.map((call) => ({
		id: call.id,
		type: call.type,
		function: call.function
	}));
	return {
		body: {
			id: "chatcmpl-" + randomUUID().replaceAll("-", ""),
			object: "chat.completion",
			created: Math.floor(Date.now() / 1e3),
			model,
			choices: [{
				index: 0,
				message,
				finish_reason: toolCalls.length ? "tool_calls" : "stop"
			}],
			...usage ? { usage } : {}
		},
		content: content.trim(),
		toolCalls
	};
}
function firstContentEvent(event) {
	return [
		"thinking",
		"answer",
		"message_end"
	].includes(event?.type);
}
async function acceptedEvents(events, stats) {
	let hasContent = false;
	for (;;) {
		const { value: event, done } = await events.next();
		if (done) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
		const error = eventError(event);
		if (error) throw error;
		if (replyDelta(event)) hasContent = true;
		if (event?.type === "message_end" && !hasContent) {
			stats.dirty = true;
			throw emptyVisibleReplyError(stats);
		}
		if (firstContentEvent(event)) return event;
	}
}
const GRACE_TIMEOUT = Symbol("grace-timeout");
async function acceptedEventsWithin(events, graceMs, stats) {
	const started = Date.now();
	let hasContent = false;
	for (;;) {
		const remaining = graceMs - (Date.now() - started);
		if (remaining <= 0) return {
			early: true,
			pending: null
		};
		const pending = events.next();
		let timer;
		const timeout = new Promise((resolve) => {
			timer = setTimeout(() => resolve(GRACE_TIMEOUT), remaining);
			timer.unref?.();
		});
		let result;
		try {
			result = await Promise.race([pending, timeout]);
		} finally {
			clearTimeout(timer);
		}
		if (result === GRACE_TIMEOUT) return {
			early: true,
			pending
		};
		const { value: event, done } = result;
		if (done) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
		const error = eventError(event);
		if (error) throw error;
		if (replyDelta(event)) hasContent = true;
		if (event?.type === "message_end" && !hasContent) {
			stats.dirty = true;
			throw emptyVisibleReplyError(stats);
		}
		if (firstContentEvent(event)) return { event };
	}
}
async function* replayEvents(first, events) {
	yield first;
	yield* events;
}
async function* continueEvents(pending, events) {
	if (pending) {
		const first = await pending;
		if (!first.done) yield first.value;
	}
	yield* events;
}
/**
* Run one project-channel turn, optionally reusing a prefix-matched temporary
* conversation so a multi-step tool loop only sends the new tool result.
*/
async function projectReply({ access, projectId, model, messages, toolOptions, stream = false, signal, fetcher = fetch, heartbeatMs = 5e3, firstEventGraceMs = 1500, reuseSession = true, sessionTtlMs = 18e4, cloudToolGraceMs, chatMode }) {
	const started = Date.now();
	const callerFetcher = fetcher;
	const baseTools = toolOptions?.active ? toolOptions : null;
	const mode = resolveChatMode(chatMode, { toolsActive: Boolean(baseTools) });
	const effectiveGraceMs = resolveCloudToolGraceMs(cloudToolGraceMs);
	const stats = {
		seenEvents: {},
		internalToolRequests: 0,
		cloudConfirmEvents: 0,
		thinkingChars: 0,
		answerChars: 0,
		hasAnswerText: false,
		awaitingPostToolAnswer: false,
		cloudToolNames: [],
		dirty: false,
		firstEventAt: null,
		cloudToolTimedOut: false
	};
	const timings = {
		setup: 0,
		ttfb: 0
	};
	const result = {
		content: "",
		toolCalls: [],
		completed: false,
		aborted: false,
		error: null
	};
	const debug = debugEnabled();
	let reported = false;
	let promptChars = 0;
	let reused = false;
	let fallback = false;
	let finalized = false;
	const report = (status, error) => {
		if (!debug || reported) return;
		reported = true;
		try {
			console.error("[coze-home:project] " + JSON.stringify({
				model,
				stream,
				reused,
				fallback,
				setup_ms: timings.setup,
				ttfb_ms: timings.ttfb,
				first_event_ms: stats.firstEventAt == null ? 0 : stats.firstEventAt - started,
				total_ms: Date.now() - started,
				prompt_chars: promptChars,
				tool_count: toolOptions?.tools?.length ?? 0,
				thinking_chars: stats.thinkingChars,
				answer_chars: stats.answerChars,
				parsed_calls: result.toolCalls.length,
				internal_tool_requests: stats.internalToolRequests,
				cloud_confirm_events: stats.cloudConfirmEvents,
				chat_mode: mode.name,
				nonce_mismatches: parser?.nonceMismatches ?? 0,
				cloud_tool_timed_out: stats.cloudToolTimedOut,
				cloud_tool_names: stats.cloudToolNames,
				seen_events: stats.seenEvents,
				status,
				error_status: error?.status ?? null
			}));
		} catch {}
	};
	const key = sessionKey(access, projectId, model, toolOptions, mode.value);
	const leased = reuseSession ? leaseSession(key, messages) : null;
	reused = Boolean(leased);
	let currentLease = leased;
	let conversationId;
	let sessionId;
	let deviceId;
	let tag;
	let effective = null;
	let parser = null;
	let prompt = "";
	let events;
	let accepted;
	let first;
	let created;
	let attempt = 0;
	let turnController = null;
	let detachAbort = () => {};
	let cloudToolTimer = null;
	const clearCloudToolTimer = () => {
		if (!cloudToolTimer) return;
		clearTimeout(cloudToolTimer);
		cloudToolTimer = null;
	};
	const tripCloudToolBreaker = () => {
		clearCloudToolTimer();
		stats.cloudToolTimedOut = true;
		stats.dirty = true;
		cancelConversationMessage({
			access,
			projectId,
			conversationId,
			fetcher
		});
		turnController?.abort();
	};
	const armCloudToolTimer = () => {
		if (!effectiveGraceMs) return;
		if (baseTools && stats.internalToolRequests >= 2) {
			tripCloudToolBreaker();
			return;
		}
		if (cloudToolTimer) return;
		cloudToolTimer = setTimeout(() => {
			cloudToolTimer = null;
			if (!stats.awaitingPostToolAnswer) return;
			tripCloudToolBreaker();
		}, effectiveGraceMs);
		cloudToolTimer.unref?.();
	};
	const finalize = (outcome) => {
		if (finalized) return;
		finalized = true;
		detachAbort();
		clearCloudToolTimer();
		const valid = outcome.completed && !outcome.aborted && !outcome.error && !stats.dirty && (outcome.content.trim() || outcome.toolCalls.length);
		if (reuseSession && valid) poolSession({
			key,
			access,
			projectId,
			conversationId,
			sessionId,
			deviceId,
			tag,
			sentInputHashes: messages.map(messageHash),
			expectedAssistant: summarizeAssistant(outcome.content, outcome.toolCalls),
			expiresAt: 0,
			timer: void 0,
			lastUsed: Date.now(),
			fetcher
		}, sessionTtlMs);
		else if (conversationId) trackDelete(deleteConversation({
			access,
			projectId,
			conversationId,
			fetcher
		}));
	};
	for (;;) {
		const usingLease = Boolean(currentLease) && attempt === 0;
		fetcher = callerFetcher;
		const blockedTags = collectBlockedTags(messages);
		tag = usingLease ? currentLease.entry.tag : createToolTag("coze_tool_call", blockedTags);
		if (blockedTags.has(tag)) tag = createToolTag("coze_tool_call", blockedTags);
		effective = baseTools ? {
			...baseTools,
			tag
		} : null;
		parser = effective ? createToolCallParser({
			tag,
			allowedNames: effective.tools.map((tool) => tool.function.name),
			forcedName: typeof effective.toolChoice === "object" ? effective.toolChoice.function.name : "",
			parallelToolCalls: effective.parallelToolCalls !== false,
			toolChoice: effective.toolChoice,
			allowPrefixFallback: true,
			tagPrefix: "coze_tool_call_",
			blockedTags
		}) : null;
		prompt = usingLease ? projectDeltaPrompt(currentLease.deltaMessages, effective) : projectPrompt(messages, effective);
		promptChars = prompt.length;
		turnController = new AbortController();
		const currentController = turnController;
		const forwardAbort = () => currentController.abort();
		detachAbort = () => {
			signal?.removeEventListener("abort", forwardAbort);
			detachAbort = () => {};
		};
		if (signal?.aborted) currentController.abort();
		else signal?.addEventListener("abort", forwardAbort, { once: true });
		if (usingLease) {
			conversationId = currentLease.entry.conversationId;
			sessionId = currentLease.entry.sessionId;
			deviceId = currentLease.entry.deviceId;
		}
		try {
			if (!usingLease) {
				conversationId = void 0;
				created = createConversation({
					access,
					projectId,
					signal,
					fetcher
				}).then((id) => {
					conversationId = id;
					return id;
				});
				const [, device] = await Promise.all([created, frontierDevice(access, signal, fetcher)]);
				deviceId = device;
				await configureConversation({
					access,
					projectId,
					conversationId,
					model,
					chatMode: mode.value,
					signal,
					fetcher
				});
				sessionId = await initializeSession({
					access,
					projectId,
					conversationId,
					signal,
					fetcher
				});
			}
			const upstream = await sendMessage({
				access,
				projectId,
				conversationId,
				sessionId,
				prompt,
				deviceId,
				chatMode: mode.value,
				signal: turnController.signal,
				fetcher
			});
			timings.setup = Date.now() - started;
			events = observeEvents(projectEvents(upstream.body), stats, {
				onToolRequest: armCloudToolTimer,
				onAnswer: clearCloudToolTimer,
				onEnd: clearCloudToolTimer,
				onCloudConfirm: () => {
					if (effectiveGraceMs) tripCloudToolBreaker();
				}
			});
			if (stream) accepted = await acceptedEventsWithin(events, firstEventGraceMs, stats);
			else first = await acceptedEvents(events, stats);
			break;
		} catch (cause) {
			if (events) {
				try {
					await events.return();
				} catch {}
				events = void 0;
			}
			clearCloudToolTimer();
			const error = projectError(cause, stats);
			const retryable = ![
				401,
				403,
				429,
				499
			].includes(Number(error?.status)) && !stats.cloudToolTimedOut && !stats.cloudConfirmEvents;
			if (usingLease && !fallback && !signal?.aborted && retryable) {
				fallback = true;
				reused = false;
				detachAbort();
				discardSession(currentLease.entry);
				currentLease = null;
				attempt += 1;
				conversationId = void 0;
				sessionId = void 0;
				deviceId = void 0;
				stats.seenEvents = {};
				stats.internalToolRequests = 0;
				stats.cloudConfirmEvents = 0;
				stats.thinkingChars = 0;
				stats.answerChars = 0;
				stats.hasAnswerText = false;
				stats.awaitingPostToolAnswer = false;
				stats.cloudToolTimedOut = false;
				stats.cloudToolNames = [];
				stats.dirty = false;
				stats.firstEventAt = null;
				continue;
			}
			detachAbort();
			await created?.catch(() => {});
			result.error = error;
			finalize(result);
			report(error.status === 499 || signal?.aborted ? "aborted" : "error", error);
			throw error;
		}
	}
	if (stream) try {
		return openStream(accepted.early ? continueEvents(accepted.pending, events) : replayEvents(accepted.event, events), {
			model,
			signal,
			parser,
			heartbeatMs,
			stats,
			report,
			finalize,
			result,
			markTtfb: () => {
				if (!timings.ttfb) timings.ttfb = Date.now() - started;
			}
		});
	} catch (cause) {
		clearCloudToolTimer();
		const error = projectError(cause, stats);
		result.error = error;
		finalize(result);
		report(error.status === 499 || signal?.aborted ? "aborted" : "error", error);
		throw error;
	}
	const replay = replayEvents(first, events);
	try {
		const reply = await collectReply(replay, model, parser, stats);
		result.content = reply.content;
		result.toolCalls = reply.toolCalls;
		result.completed = true;
		timings.ttfb = Date.now() - started;
		finalize(result);
		report("ok");
		return Response.json(reply.body);
	} catch (cause) {
		clearCloudToolTimer();
		const error = projectError(cause, stats);
		result.error = error;
		finalize(result);
		report(error.status === 499 || signal?.aborted ? "aborted" : "error", error);
		throw error;
	}
}
// src/coze/home.mjs
var home_exports = /* @__PURE__ */ __exportAll({
	directReply: () => directReply,
	messagesOf: () => messagesOf,
	requestOf: () => requestOf
});
const ROLES = [
	"system",
	"developer",
	"user",
	"assistant",
	"tool",
	"function"
];
function textContent(content) {
	if (typeof content === "string") return content;
	if (content === null || content === void 0) return "";
	if (!Array.isArray(content)) return null;
	if (content.every((part) => part?.type === "text" && typeof part.text === "string")) return content.map((part) => part.text).join("");
	return content;
}
function toolArguments(value) {
	if (value === void 0 || value === null) return "{}";
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return "{}";
		try {
			JSON.parse(trimmed);
		} catch {
			return "{}";
		}
		return trimmed;
	}
	if (typeof value === "object") return JSON.stringify(value);
	return "{}";
}
function normalizeToolCalls(calls) {
	if (!Array.isArray(calls)) return [];
	const normalized = [];
	for (const call of calls) {
		const name = typeof call?.function?.name === "string" ? call.function.name.trim() : "";
		if (!name) continue;
		normalized.push({
			id: typeof call.id === "string" && call.id ? call.id : `call_${normalized.length}`,
			type: "function",
			function: {
				name,
				arguments: toolArguments(call.function?.arguments)
			}
		});
	}
	return normalized;
}
/**
* Normalize one request message, keeping the tool calls and tool results a
* multi-turn tool conversation needs.
* @param message - the raw request message.
* @returns the normalized message.
*/
function normalizeMessage(message) {
	const role = message?.role;
	if (!ROLES.includes(role)) throw new CozeError("扣子直连只接受 system、developer、user、assistant、tool 角色的消息。", 400);
	const content = textContent(message.content);
	if (content === null) throw new CozeError("消息内容需要使用字符串或内容片段数组。", 400);
	if (role === "assistant") {
		const toolCalls = normalizeToolCalls(message.tool_calls);
		const legacy = message.function_call ? normalizeToolCalls([{
			id: `call_${message.function_call.name ?? 0}`,
			function: {
				name: message.function_call.name,
				arguments: message.function_call.arguments
			}
		}]) : [];
		const calls = toolCalls.length ? toolCalls : legacy;
		return {
			role,
			...calls.length > 0 && content === "" ? { content: null } : { content },
			...calls.length ? { tool_calls: calls } : {}
		};
	}
	if (role === "tool" || role === "function") return {
		role: "tool",
		content: content === "" ? "" : content,
		...typeof message.tool_call_id === "string" && message.tool_call_id ? { tool_call_id: message.tool_call_id } : {},
		...typeof message.name === "string" && message.name ? { name: message.name } : {}
	};
	return {
		role,
		content
	};
}
/**
* Read the conversation of one request.
* @param body - request body.
* @returns the normalized messages.
*/
function messagesOf(body) {
	if (typeof body.model !== "string" || !body.model.trim()) throw new CozeError("请选择扣子直连供应商中的模型。", 400);
	if (body.n != null && body.n !== 1) throw new CozeError("扣子每轮生成一个回复。", 400);
	if (!Array.isArray(body.messages) || !body.messages.length) throw new CozeError("messages 至少需要一条消息。", 400);
	const messages = body.messages.map(normalizeMessage);
	const last = messages.at(-1);
	if (![
		"user",
		"tool",
		"function"
	].includes(last.role)) throw new CozeError("对话末尾需要一条用户消息或一条工具结果。", 400);
	if (messages.reduce((total, message) => total + (typeof message.content === "string" ? message.content.length : JSON.stringify(message.content).length) + (message.tool_calls ? JSON.stringify(message.tool_calls).length : 0), 0) > 1048576) throw new CozeError("这条消息超过 1,048,576 字符上限。", 413);
	return messages;
}
/**
* Read the conversation and the tool declarations of one request.
* @param body - request body.
* @returns the normalized messages and the tool options.
*/
function requestOf(body) {
	return {
		messages: messagesOf(body),
		toolOptions: normalizeTools(body)
	};
}
async function directReply({ access, body, signal, project = resolveProject, invoke = inference, extended = projectReply, route = routeOfModel }) {
	const projectId = await project(access, signal);
	const { messages, toolOptions } = requestOf(body);
	const payload = {
		...body,
		messages,
		tools: toolOptions.tools,
		tool_choice: toolOptions.toolChoice,
		parallel_tool_calls: toolOptions.parallelToolCalls
	};
	if (route === routeOfModel && invoke === inference && extended === projectReply && modelRoutes.size === 0) try {
		await directModels(access, signal, { projectId });
	} catch (error) {
		if (error?.status === 401) throw error;
	}
	const modelRoute = route(body.model);
	if (modelRoute === "project" && isNativeOnly()) throw new CozeError(`当前已启用 COZE_NATIVE_ONLY（仅原生模型模式），模型 ${body.model} 属于云端桥接通道，无法在当前模式下使用。请切换到原生工具调用通道模型，或取消 COZE_NATIVE_ONLY。`, 400);
	if (modelRoute === "project") return extended({
		access,
		projectId,
		model: body.model,
		messages,
		toolOptions,
		stream: body.stream === true,
		signal
	});
	return invoke({
		access,
		projectId,
		body: {
			...payload,
			model: upstreamModelId(body.model),
			responseModel: body.model
		},
		signal
	});
}
// src/core.ts
const core = {
	auth: auth_exports,
	models: models_exports,
	home: home_exports,
	cli: cli_exports,
	tools: tool_protocol_exports,
	projectChat: project_chat_exports
};
// src/host.ts
const PROVIDER = "coze-home";
function dshHome(env = process.env) {
	return env.DSH_HOME?.trim() || join(env.USERPROFILE || env.HOME || homedir(), ".dsh");
}
// src/credentials.ts
function authPath(env = process.env) {
	return join(dshHome(env), "plugins", "coze-home", "auth.json");
}
var FileCredentials = class {
	path;
	writes = Promise.resolve(void 0);
	constructor(path = authPath()) {
		this.path = path;
	}
	async read() {
		try {
			const data = JSON.parse(await readFile(this.path, "utf8"));
			if (typeof data.access !== "string" || typeof data.refresh !== "string") return void 0;
			return data;
		} catch (error) {
			if (error instanceof SyntaxError || error.code === "ENOENT") return;
			throw error;
		}
	}
	write(credential) {
		const task = this.writes.catch(() => void 0).then(async () => {
			await mkdir(dirname(this.path), { recursive: true });
			const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
			await writeFile(temporary, JSON.stringify(credential, null, 2) + "\n", {
				encoding: "utf8",
				mode: 384
			});
			await rename(temporary, this.path);
		});
		this.writes = task;
		return task;
	}
	async clear() {
		await this.writes.catch(() => void 0);
		await rm(this.path, { force: true });
	}
};
var DshCredentials = class {
	ctx;
	key;
	constructor(ctx, key = "coze-home/oauth") {
		this.ctx = ctx;
		this.key = key;
	}
	async read() {
		const record = await this.ctx.get("credentials")?.readRecord(this.key);
		if (record?.kind !== "grant") return void 0;
		const credential = record.payload;
		if (typeof credential?.access !== "string" || typeof credential.refresh !== "string") return;
		return credential;
	}
	async write(credential) {
		const credentials = this.ctx.get("credentials");
		if (!credentials) throw new Error("DSH 凭据服务不可用。");
		await credentials.modifyRecord(this.key, () => Promise.resolve({
			kind: "grant",
			payload: credential
		}));
	}
	async clear() {
		const credentials = this.ctx.get("credentials");
		if (!credentials) return;
		if (credentials.deleteRecord) {
			await credentials.deleteRecord(this.key);
			return;
		}
		await credentials.modifyRecord(this.key, () => Promise.resolve({
			kind: "grant",
			payload: {
				access: "",
				refresh: "",
				expires: 0,
				clientId: ""
			}
		}));
	}
};
var DynamicCredentials = class {
	ctx;
	fallback;
	constructor(ctx, fallback = new FileCredentials()) {
		this.ctx = ctx;
		this.fallback = fallback;
	}
	read() {
		return this.ctx.get("credentials") ? new DshCredentials(this.ctx).read() : this.fallback.read();
	}
	write(credential) {
		return this.ctx.get("credentials") ? new DshCredentials(this.ctx).write(credential) : this.fallback.write(credential);
	}
	async clear() {
		if (this.ctx.get("credentials")) return new DshCredentials(this.ctx).clear();
		return this.fallback.clear();
	}
};
var TokenProvider = class {
	store;
	pending;
	constructor(store) {
		this.store = store;
	}
	async get() {
		this.pending ??= this.load().finally(() => {
			this.pending = void 0;
		});
		return this.pending;
	}
	async load() {
		const current = await this.store.read();
		if (!current) return void 0;
		if (Number(current.expires) > Date.now() + 3e4) return current.access;
		const next = await core.auth.refresh(current);
		const credential = {
			...current,
			...next
		};
		await this.store.write(credential);
		return credential.access;
	}
};
// src/convert.ts
function textOf(blocks) {
	return blocks.filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
}
/**
* Convert the DSH tool schemas into the OpenAI `tools` array.
* @param tools - the DSH tool schemas.
* @returns the OpenAI tool declarations.
*/
function openAiTools(tools) {
	if (!tools?.length) return [];
	return tools.map((tool) => ({
		type: "function",
		function: {
			name: tool.name,
			...tool.description ? { description: tool.description } : {},
			...tool.parameters && typeof tool.parameters === "object" ? { parameters: tool.parameters } : { parameters: {
				type: "object",
				properties: {}
			} }
		}
	}));
}
/**
* Convert one DSH message into the OpenAI request shape.
* @param message - the DSH request message.
* @returns the OpenAI message.
*/
function openAiMessage(message) {
	if (message.role === "tool") {
		const blocks = message.content ?? [];
		const body = textOf(blocks) || (blocks.length ? JSON.stringify(blocks) : "");
		return {
			role: "tool",
			content: message.isError === true ? body ? `[Tool Error]\n${body}` : "[Tool Error]" : body,
			tool_call_id: String(message.toolCallId ?? "")
		};
	}
	if (message.role === "developer") {
		const text = textOf(message.content ?? []);
		if (!text) return null;
		return {
			role: "developer",
			content: text
		};
	}
	if (message.role === "assistant") {
		const calls = (message.content ?? []).filter((block) => block.type === "tool-call").map((block) => {
			const call = block;
			return {
				id: String(call.id ?? ""),
				type: "function",
				function: {
					name: call.name,
					arguments: typeof call.arguments === "string" && call.arguments ? call.arguments : JSON.stringify(call.arguments ?? {})
				}
			};
		});
		const text = textOf(message.content ?? []);
		return {
			role: "assistant",
			content: calls.length > 0 && text === "" ? null : text,
			...calls.length ? { tool_calls: calls } : {}
		};
	}
	if ((message.content ?? []).some((block) => block.type !== "text" && block.type !== "reasoning" && block.type !== "tool-addition" && block.type !== "tool-removal")) throw new LlmError("扣子直连当前只支持纯文本消息，不支持图片、文件或工具内容。", "UNSUPPORTED_CONTENT");
	return {
		role: message.role,
		content: textOf(message.content ?? [])
	};
}
/**
* Convert the DSH request messages into the OpenAI request shape.
* @param options - the DSH request options.
* @returns the OpenAI messages.
*/
function openAiMessages(options) {
	const messages = [];
	if (options.system) messages.push({
		role: "system",
		content: options.system
	});
	for (const message of options.messages) {
		const converted = openAiMessage(message);
		if (converted) messages.push(converted);
	}
	if (!messages.length) throw new LlmError("扣子请求需要至少一条消息。", "INVALID_REQUEST");
	return messages;
}
// src/sse.ts
async function* sseEvents(stream) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const blocks = buffer.split(/\r?\n\r?\n/);
			buffer = blocks.pop() || "";
			for (const block of blocks) {
				const raw = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
				if (raw && raw !== "[DONE]") yield parse(raw);
			}
		}
		buffer += decoder.decode();
		const raw = buffer.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
		if (raw && raw !== "[DONE]") yield parse(raw);
	} finally {
		await reader.cancel().catch(() => {});
	}
}
function parse(raw) {
	try {
		return JSON.parse(raw);
	} catch (error) {
		throw Object.assign(new Error("扣子直连模型返回了无效的流式事件。", { cause: error }), { status: 502 });
	}
}
// src/stream.ts
const ids = llm;
const toolCallId = ids.ToolCallId ?? ids.CallId;
function llmFailureCode(status) {
	if (status === 401) return "ACCOUNT_SIGN_IN_REQUIRED";
	if (status === 403) return "AUTH";
	if (status === 429) return "ACCOUNT_QUOTA";
	if (status === 499) return "ABORTED";
	if (status === 504) return "TIMEOUT";
	if (status === 400 || status === 409 || status === 413) return "INVALID_REQUEST";
	return "SERVER";
}
/**
* Allocate the next block index. Every block of one turn shares the counter so
* the indices stay unique and monotonic.
* @returns the next free block index.
*/
function createIndexAllocator(start = 0) {
	let next = start;
	return () => next++;
}
var DeltaBlocks = class {
	kind;
	currentText = "";
	currentIndex = 0;
	hasContent = false;
	allocate;
	constructor(allocate = createIndexAllocator()) {
		this.allocate = allocate;
	}
	emit(content, kind) {
		const result = [];
		if (this.kind === void 0) {
			this.kind = kind;
			this.currentText = "";
			this.currentIndex = this.allocate();
			result.push({
				type: "block-start",
				index: this.currentIndex,
				blockType: kind
			});
		}
		if (this.kind !== kind) {
			if (this.kind) result.push(this.end(this.kind));
			this.kind = kind;
			this.currentText = "";
			this.currentIndex = this.allocate();
			result.push({
				type: "block-start",
				index: this.currentIndex,
				blockType: kind
			});
		}
		this.hasContent = true;
		this.currentText += content;
		result.push({
			type: kind === "text" ? "text-delta" : "reasoning-delta",
			index: this.currentIndex,
			text: content
		});
		return result;
	}
	push(delta) {
		const result = [];
		if (typeof delta.reasoning_content === "string" && delta.reasoning_content) result.push(...this.emit(delta.reasoning_content, "reasoning"));
		if (typeof delta.content === "string" && delta.content) result.push(...this.emit(delta.content, "text"));
		return result;
	}
	finish() {
		if (!this.kind) return [];
		const result = [this.end(this.kind)];
		this.kind = void 0;
		this.currentText = "";
		return result;
	}
	end(kind) {
		return {
			type: "block-end",
			index: this.currentIndex,
			block: {
				type: kind,
				text: this.currentText
			}
		};
	}
};
var ToolCallBlocks = class {
	calls = /* @__PURE__ */ new Map();
	hasToolCalls = false;
	allocate;
	constructor(allocate = createIndexAllocator()) {
		this.allocate = allocate;
	}
	/**
	* Accept the tool call deltas of one chunk.
	* @param deltas - the upstream `delta.tool_calls` array.
	* @returns the DSH block events.
	*/
	push(deltas) {
		const result = [];
		for (const delta of deltas ?? []) {
			const key = Number.isInteger(delta?.index) ? delta.index : this.calls.size;
			const known = this.calls.get(key);
			const call = known ?? {
				id: "",
				name: "",
				arguments: "",
				blockIndex: this.allocate()
			};
			if (typeof delta.id === "string" && delta.id) call.id = delta.id;
			if (typeof delta.function?.name === "string") call.name += delta.function.name;
			if (typeof delta.function?.arguments === "string") call.arguments += delta.function.arguments;
			const callId = call.id || `call_${key}`;
			if (!known) result.push({
				type: "block-start",
				index: call.blockIndex,
				blockType: "tool-call"
			});
			result.push({
				type: "tool-call-delta",
				index: call.blockIndex,
				id: toolCallId(callId),
				...call.name ? { name: call.name } : {},
				argumentsDelta: delta.function?.arguments ?? ""
			});
			this.calls.set(key, call);
			this.hasToolCalls = true;
		}
		return result;
	}
	/**
	* Close every open tool call block.
	* @returns the DSH block events.
	*/
	finish() {
		const result = [];
		for (const call of this.calls.values()) result.push({
			type: "block-end",
			index: call.blockIndex,
			block: {
				type: "tool-call",
				id: toolCallId(call.id || `call_${call.blockIndex}`),
				name: call.name,
				arguments: call.arguments || "{}"
			}
		});
		this.calls.clear();
		return result;
	}
};
async function* toStream(response, model) {
	if (!response.ok) {
		const error = (await response.json().catch(() => null))?.error || {};
		const cause = core.cli.cozeFailure({
			code: error.code,
			message: error.message,
			status: response.status
		});
		throw new LlmError(cause.message, llmFailureCode(cause.status), { status: cause.status });
	}
	if (!response.body) throw new LlmError("扣子没有返回可读取的回复。", "SERVER");
	const allocate = createIndexAllocator();
	const blocks = new DeltaBlocks(allocate);
	const tools = new ToolCallBlocks(allocate);
	let usage;
	for await (const event of sseEvents(response.body)) {
		if (event.error) {
			const message = event.error.message || "扣子请求失败。";
			yield* blocks.finish();
			yield* tools.finish();
			const numericStatus = Number(event.error.code);
			const cause = core.cli.cozeFailure({
				code: event.error.code,
				message,
				status: Number.isFinite(numericStatus) && numericStatus >= 400 && numericStatus <= 599 ? numericStatus : 502
			});
			const code = llmFailureCode(cause.status);
			yield {
				type: "finish",
				reason: {
					kind: code === "ABORTED" ? "aborted" : "error",
					failure: {
						code,
						message: cause.message,
						status: cause.status
					}
				}
			};
			return;
		}
		const delta = event.choices?.[0]?.delta || {};
		if (delta.content || delta.reasoning_content) yield* blocks.push(delta);
		if (delta.tool_calls?.length) {
			yield* blocks.finish();
			yield* tools.push(delta.tool_calls);
		}
		if (event.usage) usage = {
			inputTokens: Number(event.usage.prompt_tokens ?? event.usage.input_tokens ?? 0) || 0,
			outputTokens: Number(event.usage.completion_tokens ?? event.usage.output_tokens ?? 0) || 0,
			totalTokens: Number(event.usage.total_tokens ?? event.usage.totalTokens ?? 0) || 0
		};
	}
	yield* blocks.finish();
	yield* tools.finish();
	if (usage) yield {
		type: "usage",
		usage
	};
	if (!blocks.hasContent && !tools.hasToolCalls) throw new LlmError(`扣子模型 ${model} 返回了空回复。`, "EMPTY_RESPONSE");
	yield {
		type: "finish",
		reason: { kind: tools.hasToolCalls ? "tool-calls" : "stop" }
	};
}
// src/adapter.ts
var CozeAdapter = class extends LlmAdapter {
	catalog = /* @__PURE__ */ new Map();
	tokens;
	refreshing;
	dependencies;
	constructor(store, dependencies = {
		catalog: core.models.directModels,
		reply: core.home.directReply
	}) {
		super();
		this.tokens = new TokenProvider(store);
		this.dependencies = dependencies;
	}
	providerInfo() {
		return {
			id: core.models.MODEL,
			name: "扣子直连"
		};
	}
	async requireToken() {
		try {
			const access = await this.tokens.get();
			if (!access) throw new LlmError("请先使用 /coze login 或在插件页登录扣子中国站账号。", "ACCOUNT_SIGN_IN_REQUIRED");
			return access;
		} catch (error) {
			throw this.fail(error);
		}
	}
	async refreshModels(signal) {
		this.refreshing ??= this.loadModels(signal).finally(() => {
			this.refreshing = void 0;
		});
		return this.refreshing;
	}
	async loadModels(signal) {
		const access = await this.requireToken();
		try {
			this.catalog = await this.dependencies.catalog(access, signal);
		} catch (error) {
			throw this.fail(error, signal);
		}
		return this.catalog;
	}
	clearCatalog() {
		this.catalog.clear();
	}
	async listModels() {
		await this.requireToken();
		if (this.catalog.size === 0) await this.refreshModels();
		return [...this.catalog].map(([id, model]) => ({
			provider: core.models.MODEL,
			id,
			name: model.name,
			...model.description ? { description: model.description } : {},
			inputModalities: ["text"]
		}));
	}
	async resolveModel(_provider, model, signal) {
		await this.requireToken();
		if (this.catalog.size === 0) await this.refreshModels(signal);
		const entry = this.catalog.get(model) ?? this.catalog.get(core.models.catalogModelId(model));
		if (!entry) throw new LlmError(`扣子账号不能使用模型 ${model}，请使用 /coze refresh。`, "UNKNOWN_MODEL");
		return {
			provider: core.models.MODEL,
			id: model,
			name: entry.name,
			inputModalities: ["text"],
			context: { contextWindow: 131072 }
		};
	}
	async *stream(options) {
		const model = options.model;
		try {
			const tools = openAiTools(options.tools);
			const messages = core.home.messagesOf({
				model,
				messages: openAiMessages(options),
				tools,
				tool_choice: tools.length ? "auto" : "none",
				parallel_tool_calls: true
			});
			yield* toStream(await this.dependencies.reply({
				access: await this.requireToken(),
				body: {
					model,
					messages,
					stream: true,
					tools,
					tool_choice: tools.length ? "auto" : "none",
					parallel_tool_calls: true
				},
				signal: options.signal
			}), model);
		} catch (error) {
			throw this.fail(error, options.signal);
		}
	}
	fail(error, signal) {
		if (error instanceof LlmError) return error;
		const raw = error && typeof error === "object" ? Reflect.get(error, "status") : void 0;
		const status = typeof raw === "number" && Number.isFinite(raw) ? raw : 502;
		const message = error instanceof Error ? error.message : String(error);
		if (signal?.aborted || error instanceof Error && error.name === "AbortError" || status === 499) return new LlmError(message || "请求已取消。", "ABORTED", { cause: error });
		const code = llmFailureCode(status);
		return new LlmError(message, code, { status });
	}
};
// src/login.ts
/**
* Register the native DSH authorization flow for the Coze account.
* @param service - the DSH authorization service.
* @param adapter - the adapter that serves the models.
* @param onModelsUpdated - called after a login refreshed the model catalog.
*/
function registerAuthorization(service, adapter, onModelsUpdated) {
	service?.registerFlow({
		key: "coze-home/oauth",
		label: "扣子中国站账号",
		methods: [{
			id: "oauth",
			label: "扣子账号（浏览器登录）"
		}],
		async run(session) {
			const grant = await core.auth.authorize(void 0, { signal: session.signal });
			session.notify({
				message: "请在扣子官方页面确认 Coze CLI 授权。",
				url: grant.url
			});
			const credential = await grant.callback(void 0, { signal: session.signal });
			if (credential.type !== "success") throw new Error("扣子授权没有完成。");
			await session.commit({
				kind: "grant",
				payload: credential
			});
			adapter.clearCatalog();
			try {
				await adapter.refreshModels();
				onModelsUpdated();
			} catch {}
		}
	});
}
let authorizeImplementation = core.auth.authorize;
let pending;
/**
* The device-code login that is still waiting for the official page.
* @returns the running login, or undefined when none is running.
*/
function currentDeviceLogin() {
	return pending;
}
/**
* Stop the running device-code login, if any.
*/
function cancelDeviceLogin() {
	if (!pending) return;
	const running = pending;
	pending = void 0;
	running.cancel();
}
/**
* Start the Coze device-code login without the DSH authorization surface, so
* the command can offer the official URL and finish the poll in the background.
* @param store - the credential store that keeps the token.
* @param adapter - the adapter that serves the models.
* @param onModelsUpdated - called after a login refreshed the model catalog.
* @returns the authorization URL and the background completion.
*/
async function startDeviceLogin(store, adapter, onModelsUpdated) {
	if (pending) return pending;
	const controller = new AbortController();
	const session = await authorizeImplementation(void 0, { signal: controller.signal });
	let cancelled = false;
	const done = session.callback(void 0, { signal: controller.signal }).then(async (credential) => {
		if (cancelled || credential.type !== "success") {
			if (credential.type !== "success") throw new Error("扣子授权没有完成。");
			return;
		}
		await store.write(credential);
		adapter.clearCatalog();
		try {
			await adapter.refreshModels();
			onModelsUpdated();
		} catch {}
	}).finally(() => {
		if (pending?.done === done) pending = void 0;
	});
	const login = {
		url: session.url,
		done,
		cancel() {
			cancelled = true;
			controller.abort(/* @__PURE__ */ new Error("扣子授权已取消"));
		}
	};
	pending = login;
	done.catch(() => {}).finally(() => {
		if (pending === login) pending = void 0;
	});
	return login;
}
// src/connector-account.ts
function text(en, zh) {
	return {
		en,
		zh
	};
}
/**
* Register the Coze account on the host's Plugins page when the host offers
* that surface. A host without the service, or with a different shape, keeps
* working through the `/coze` command.
* @param service - the host's connector account registry.
* @param store - the credential store that holds the token.
* @param adapter - the adapter that serves the models.
* @param onModelsUpdated - called after the models changed.
* @returns a disposer, or undefined when the host has no such surface.
*/
function registerConnectorAccount(service, store, adapter, onModelsUpdated, startLogin = () => startDeviceLogin(store, adapter, onModelsUpdated)) {
	if (!service?.register) return void 0;
	const listeners = /* @__PURE__ */ new Set();
	let view = { account: {
		connected: false,
		name: ""
	} };
	let running;
	const notify = () => {
		for (const listener of listeners) listener();
	};
	const publishAccount = async () => {
		const credential = await store.read();
		view = {
			...view,
			account: {
				connected: Boolean(credential),
				name: credential?.name ?? ""
			}
		};
		notify();
	};
	try {
		const disposer = service.register({
			key: "coze-home",
			packageName: "dsh-coze-home",
			source: {
				snapshot: () => view,
				observe(listener) {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
				refresh: () => {
					publishAccount();
				},
				async start(kind) {
					const operationId = randomUUID();
					if (kind === "login") {
						const session = await startLogin();
						running = session;
						view = {
							...view,
							operation: {
								id: operationId,
								kind: "login",
								phase: "connecting",
								cancellable: true,
								authorizationUrl: session.url
							}
						};
						notify();
						session.done.then(() => {
							view = {
								...view,
								operation: void 0,
								result: {
									id: operationId,
									kind: "login",
									outcome: "succeeded"
								}
							};
							publishAccount();
						}, () => {
							view = {
								...view,
								operation: void 0,
								result: {
									id: operationId,
									kind: "login",
									outcome: "cancelled"
								}
							};
							notify();
						});
						return operationId;
					}
					if (kind === "logout") {
						cancelDeviceLogin();
						if (store.clear) await store.clear();
						core.projectChat.clearProjectSessions().catch(() => {});
						adapter.clearCatalog();
						onModelsUpdated();
						view = {
							account: {
								connected: false,
								name: ""
							},
							result: {
								id: operationId,
								kind: "logout",
								outcome: "succeeded"
							}
						};
						notify();
						return operationId;
					}
					return operationId;
				},
				async cancel(id) {
					const operation = view.operation;
					if (!operation || operation.id !== id || !operation.cancellable) return;
					cancelDeviceLogin();
					running?.cancel();
					running = void 0;
					view = {
						...view,
						operation: void 0,
						result: {
							id,
							kind: operation.kind,
							outcome: "cancelled"
						}
					};
					notify();
				}
			},
			operations: [{
				kind: "login",
				notice: text("Signed in to Coze", "已登录扣子账号")
			}, {
				kind: "logout",
				notice: text("Signed out of Coze", "已退出扣子账号")
			}],
			copy: {
				title: text("Coze account", "扣子账号"),
				hint: text("Sign in with your own Coze account.", "使用你自己的扣子账号登录。"),
				activation: {
					title: text("Connect Coze", "连接扣子"),
					body: text("Sign in to use the models your Coze account can access.", "登录后即可使用该扣子账号可用的模型。"),
					connect: text("Connect", "连接")
				}
			},
			present: (current) => {
				if (current.operation?.kind === "login") return {
					phase: "connecting",
					status: text("Waiting for authorization", "等待授权"),
					badge: text("Signing in", "登录中"),
					buttons: [{
						label: text("Open authorization page", "打开授权页"),
						variant: "primary",
						command: { kind: "open" }
					}, {
						label: text("Cancel", "取消"),
						command: { kind: "cancel" }
					}],
					notes: []
				};
				if (current.account.connected) return {
					phase: "connected",
					status: text("Signed in", "已登录"),
					badge: text("Connected", "已连接"),
					buttons: [{
						label: text("Sign out", "退出登录"),
						command: {
							kind: "start",
							operation: "logout"
						}
					}],
					notes: []
				};
				return {
					phase: "disconnected",
					status: text("Not signed in", "未登录"),
					buttons: [{
						label: text("Sign in", "登录"),
						variant: "primary",
						command: {
							kind: "start",
							operation: "login"
						}
					}],
					connect: {
						kind: "start",
						operation: "login"
					},
					notes: []
				};
			}
		});
		publishAccount();
		return disposer;
	} catch {
		return;
	}
}
// src/plugin.ts
const Config = { "~standard": {
	version: 1,
	vendor: "dsh-coze-home",
	validate: (value) => ({ value })
} };
function apply(ctx, _config) {
	const store = new DynamicCredentials(ctx);
	const adapter = new CozeAdapter(store);
	ctx.llm.registerAdapter([PROVIDER], adapter);
	ctx.effect(() => () => {
		core.projectChat.clearProjectSessions().catch(() => {});
	});
	const emitModelsUpdated = () => {
		ctx.emit("llm/models-updated", PROVIDER);
	};
	ctx.llm.registerModelDiscovery(PROVIDER, async (request, signal) => {
		return [...await adapter.refreshModels(signal)].map(([id, model]) => ({
			provider: request.provider ?? "coze-home",
			id,
			name: model.name,
			description: model.description,
			inputModalities: ["text"]
		}));
	});
	ctx.inject(["authorization"], (authCtx) => {
		registerAuthorization(authCtx.get("authorization"), adapter, emitModelsUpdated);
	});
	ctx.inject(["commands"], (commandCtx) => {
		commandCtx.get("commands")?.register({
			name: "coze",
			description: "扣子账号登录、退出与模型刷新",
			input: { hint: "[login|logout|refresh|status]" },
			handler: async ({ rawInput }) => {
				const action = rawInput.trim();
				if (![
					"",
					"login",
					"logout",
					"refresh",
					"status"
				].includes(action)) return {
					kind: "error",
					text: "用法：/coze [login|logout|refresh|status]"
				};
				try {
					if (action === "login") {
						const running = currentDeviceLogin();
						if (running) return {
							kind: "success",
							text: `扣子授权正在进行，请在扣子官方页面确认：${running.url}`
						};
						return {
							kind: "success",
							text: `请在扣子官方页面确认授权：${(await startDeviceLogin(store, adapter, emitModelsUpdated)).url}\n确认后模型目录会自动刷新，也可以执行 /coze status 查看状态。`
						};
					}
					if (action === "logout") {
						cancelDeviceLogin();
						if (store.clear) await store.clear();
						core.projectChat.clearProjectSessions().catch(() => {});
						adapter.clearCatalog();
						emitModelsUpdated();
						return {
							kind: "success",
							text: "已退出扣子账号，本机保存的登录凭据已删除。"
						};
					}
					if (action === "status") {
						const running = currentDeviceLogin();
						if (running) return {
							kind: "success",
							text: `扣子授权正在进行，请在扣子官方页面确认：${running.url}`
						};
						if (!await store.read()) return {
							kind: "success",
							text: "尚未登录扣子，执行 /coze login 登录。"
						};
						return {
							kind: "success",
							text: "扣子已登录，可以使用模型选择器中的扣子直连模型。"
						};
					}
					const models = await adapter.refreshModels();
					emitModelsUpdated();
					return {
						kind: "success",
						text: `扣子模型已刷新，共 ${models.size} 个可用模型。`
					};
				} catch (error) {
					return {
						kind: "error",
						text: error instanceof Error ? error.message : String(error)
					};
				}
			}
		});
	});
	ctx.inject(["connectorAccounts"], (accountCtx) => {
		const disposer = registerConnectorAccount(accountCtx.get("connectorAccounts"), store, adapter, emitModelsUpdated);
		if (disposer) accountCtx.effect(() => disposer);
	});
	ctx.logger.info("[coze-home] DSH 扣子供应商已注册");
}
export { Config, apply };
