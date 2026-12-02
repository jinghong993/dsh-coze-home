import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import z from "@deepseek-ai/schemastery";
import * as llm from "@deepseek-ai/dsh-llm";
import { LlmAdapter, LlmError } from "@deepseek-ai/dsh-llm";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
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
async function authorize(_inputs, { signal } = {}, { request = post, client = cliClientId, profile = accountProfile, pause = (ms, abort) => setTimeout(ms, void 0, { signal: abort }) } = {}) {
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
	createToolCallParser: () => createToolCallParser,
	createToolTag: () => createToolTag,
	normalizeTools: () => normalizeTools,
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
* @returns the tag name.
*/
function createToolTag(prefix = "coze_tool_call") {
	return `${prefix}_${randomBytes(2).toString("hex")}`;
}
function describeTool(tool) {
	const lines = [`- ${tool.function.name}`];
	if (tool.function.description) lines.push(`  说明：${tool.function.description}`);
	if (tool.function.parameters) lines.push(`  参数（JSON Schema）：${JSON.stringify(tool.function.parameters)}`);
	return lines.join("\n");
}
/**
* Build the system instructions that tell a model how to ask the client for a
* tool call.
* @param options - tools, tool choice, parallelism, and the reply tag.
* @returns the instruction text.
*/
function toolInstructions({ tools, toolChoice, parallelToolCalls, tag }) {
	const open = `<${tag}>`;
	const close = `</${tag}>`;
	const rules = [
		"你可以直接回答用户，也可以请求调用客户端提供的工具。",
		parallelToolCalls ? "调用工具时，输出一个或多个标签，每个标签内是合法的 JSON 对象，例如：" : "调用工具时，只输出一个标签，标签内是合法的 JSON 对象，例如：",
		`${open}{"name":"工具名","arguments":{"参数名":"参数值"}}${close}`,
		"标签内不要使用 Markdown 代码块，不要在标签前后添加解释文字。",
		"输出工具调用后立即停止，不要编造工具的执行结果。"
	];
	if (toolChoice === "required") rules.push("本轮必须至少输出一个工具调用标签，不要直接回答用户。");
	else if (toolChoice === "auto") rules.push("需要工具时输出工具调用标签，否则直接回答用户。");
	else if (typeof toolChoice === "object" && toolChoice?.function?.name) rules.push(`本轮必须调用工具 ${toolChoice.function.name}。`);
	if (!parallelToolCalls) rules.push("本轮最多输出一个工具调用标签。");
	rules.push("不要调用扣子平台自带的工具，也不要修改扣子编程项目中的文件。");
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
function stripFence(text) {
	const trimmed = text.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
	return fenced ? fenced[1] : trimmed;
}
function parseArguments(value) {
	if (value === void 0 || value === null) return "{}";
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return "{}";
		try {
			JSON.parse(trimmed);
		} catch {
			return;
		}
		return trimmed;
	}
	if (typeof value === "object") return JSON.stringify(value);
}
/**
* Create the incremental parser that turns tagged model output into ordinary
* text plus OpenAI tool calls.
* @param options - tag, allowed tool names, forced tool name, parallelism, id maker.
* @returns an object with `push` and `flush`.
*/
function createToolCallParser({ tag, allowedNames = [], forcedName = "", parallelToolCalls = true, makeId = () => `call_${randomBytes(12).toString("hex")}` }) {
	const open = `<${tag}>`;
	const close = `</${tag}>`;
	let buffer = "";
	let inTag = false;
	let index = 0;
	let emitted = 0;
	const parseCall = (raw) => {
		let payload;
		try {
			payload = JSON.parse(stripFence(raw));
		} catch {
			return null;
		}
		if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
		const name = typeof payload.name === "string" ? payload.name.trim() : "";
		if (!name) return null;
		if (allowedNames.length && !allowedNames.includes(name)) return null;
		if (forcedName && name !== forcedName) return null;
		const args = parseArguments(payload.arguments);
		if (args === void 0) return null;
		return {
			index,
			id: makeId(),
			type: "function",
			function: {
				name,
				arguments: args
			}
		};
	};
	return {
		/** How many tool calls were produced so far. */
		get toolCalls() {
			return emitted;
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
					const start = buffer.indexOf(open);
					if (start === -1) {
						const keep = partialMarker(buffer, open);
						const head = keep ? buffer.slice(0, buffer.length - keep) : buffer;
						if (head) events.push({
							type: "text",
							text: head
						});
						buffer = keep ? buffer.slice(buffer.length - keep) : "";
						return events;
					}
					if (start > 0) events.push({
						type: "text",
						text: buffer.slice(0, start)
					});
					buffer = buffer.slice(start + open.length);
					inTag = true;
					continue;
				}
				const end = buffer.indexOf(close);
				if (end === -1) {
					if (buffer.length > 1048576) {
						events.push({
							type: "text",
							text: `${open}${buffer}`
						});
						buffer = "";
						inTag = false;
					}
					return events;
				}
				const raw = buffer.slice(0, end);
				buffer = buffer.slice(end + close.length);
				inTag = false;
				const call = parseCall(raw);
				if (call && (parallelToolCalls || emitted === 0)) {
					index += 1;
					emitted += 1;
					events.push({
						type: "tool_call",
						call
					});
				} else if (call) continue;
				else events.push({
					type: "text",
					text: `${open}${raw}${close}`
				});
			}
		},
		/**
		* Emit whatever is left when the model stops.
		* @returns the remaining events.
		*/
		flush() {
			const events = [];
			if (buffer) {
				events.push({
					type: "text",
					text: inTag ? `${open}${buffer}` : buffer
				});
				buffer = "";
			}
			inTag = false;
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
	out.messages = (out.messages ?? []).map((message) => message?.role === "developer" ? {
		...message,
		role: "system"
	} : message);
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
		model: body.model,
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
	directModels: () => directModels,
	modelRoutes: () => modelRoutes,
	readProjectModels: () => readProjectModels,
	resolveProject: () => resolveProject,
	resolveProjectScope: () => resolveProjectScope,
	routeOfModel: () => routeOfModel
});
const MODEL = "coze-home";
const DEFAULT_MODEL = "doubao-seed-2-1-turbo-260628";
const projectCache = /* @__PURE__ */ new Map();
const scopeCache = /* @__PURE__ */ new Map();
const modelRoutes = /* @__PURE__ */ new Map();
const autoCreate = () => /^(1|true|yes)$/i.test(String(process.env.COZE_AUTO_CREATE_PROJECT || ""));
function failure(payload, status, fallback) {
	return cozeFailure({
		code: payload?.code ?? payload?.error?.code,
		message: redact(payload?.msg ?? payload?.message ?? payload?.error?.message),
		status,
		fallback
	});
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
function rememberRoutes(rows) {
	for (const [id, route] of rows) modelRoutes.set(id, route);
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
	const cached = projectCache.get(access);
	if (cached?.expires > Date.now()) return cached.value;
	let id = await existingProject(access, signal, {
		listProjects,
		cli
	});
	if (!id && autoCreate()) id = await createdProject(access, signal, { cli });
	if (!id) throw new CozeError("扣子直连需要一个扣子编程项目作为模型授权范围。在扣子网页新建一个编程项目，或在 Magpie 启动前设置 COZE_AUTO_CREATE_PROJECT=1 让插件代建，也可以设置 COZE_PROJECT_ID 指定现有项目 ID。", 409);
	projectCache.set(access, {
		value: id,
		expires: Date.now() + 3e5
	});
	if (projectCache.size > 16) projectCache.delete(projectCache.keys().next().value);
	return id;
}
async function existingProject(access, signal, { listProjects, cli }) {
	const list = listProjects ? await listProjects(access, signal) : await cli(access, (run) => run([
		"code",
		"project",
		"list",
		"--size",
		"20",
		"--order-by",
		"0",
		"--order-type",
		"0"
	], { signal }));
	const valid = (Array.isArray(list) ? list : [
		list?.projects,
		list?.items,
		list?.project_list,
		list?.list
	].find(Array.isArray) ?? []).filter((row) => /^\d+$/.test(String(row?.id ?? row?.project_id ?? "")));
	const coding = valid.find(isCodingProject);
	if (coding) return String(coding.id ?? coding.project_id);
	const untyped = valid.find((row) => !row?.type && row?.project_type === void 0);
	if (untyped) return String(untyped.id ?? untyped.project_id);
	return "";
}
async function createdProject(access, signal, { cli }) {
	const row = await cli(access, (run) => run([
		"code",
		"project",
		"create",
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
	if (!response.ok) throw failure(payload, response.status, "读取扣子项目信息失败。");
	if (!payload || Number(payload.code) !== 0) throw failure(payload, 502, "扣子没有返回可识别的项目信息。");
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
async function directModels(access, signal, options = {}) {
	const projectId = options.projectId ?? await resolveProject(access, signal, options);
	const scope = await resolveProjectScope(access, projectId, signal, options);
	const projectRows = await readProjectModels({
		access,
		signal,
		fetcher: options.fetcher,
		...scope
	});
	const choices = /* @__PURE__ */ new Map();
	const routeRows = /* @__PURE__ */ new Map();
	for (const row of projectRows) {
		const choice = modelChoice(row, "project");
		if (!choice.id) continue;
		choices.set(choice.id, {
			...choice,
			providerID: MODEL
		});
		routeRows.set(choice.id, "project");
	}
	try {
		const integrationRows = await readInferenceModels({
			access,
			projectId,
			signal,
			fetcher: options.fetcher
		});
		const visible = new Set([...choices.values()].map((choice) => normalizeName(choice.name)));
		for (const row of integrationRows) {
			if (!row?.model_id || row.is_offline) continue;
			const choice = modelChoice(row, "integration");
			const key = normalizeName(choice.name);
			if (!choice.id || visible.has(key)) continue;
			visible.add(key);
			choices.set(choice.id, {
				...choice,
				providerID: MODEL
			});
			routeRows.set(choice.id, "integration");
		}
	} catch (error) {
		if (error?.status === 401) throw error;
	}
	modelRoutes.clear();
	rememberRoutes(routeRows);
	return choices;
}
function routeOfModel(id) {
	return modelRoutes.get(id) ?? (/^doubao-seed-2-[0-9]-.+\d{6}$/.test(id) ? "integration" : "project");
}
// src/coze/project-chat.mjs
const CODE_ORIGIN = "https://code.coze.cn";
const WEB_ORIGIN = "https://www.coze.cn";
const PROJECT_API = "/v1/api/project";
const CHAT_MODE_ASK = 1;
const FRONTIER_AID = "1008033";
const TEMP_TITLE = "Magpie 临时推理";
const CLEANUP_DELAYS = [
	0,
	150,
	500,
	1e3
];
const devices = /* @__PURE__ */ new Map();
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
async function configureConversation({ access, projectId, conversationId, model, signal, fetcher }) {
	await requestJson(fetcher, `${CODE_ORIGIN}${PROJECT_API}/${projectId}/conversation/${conversationId}/update_setting`, {
		method: "POST",
		headers: apiHeaders(access),
		body: JSON.stringify({
			mode: CHAT_MODE_ASK,
			model_setting: { model_name: model },
			agent_tools: {
				enable_image_gen: false,
				enable_web_search: false
			}
		}),
		signal
	}, "设置扣子临时推理模型");
}
async function initializeSession({ access, projectId, conversationId, signal, fetcher }) {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const row = await requestJson(fetcher, `${CODE_ORIGIN}${PROJECT_API}/${projectId}/chat/history?limit=10&conversation_id=${encodeURIComponent(conversationId)}`, {
			method: "GET",
			headers: apiHeaders(access),
			signal
		}, "初始化扣子临时推理会话");
		if (typeof row?.session_id === "string" && row.session_id) return row.session_id;
		if (attempt < 2) await setTimeout(150 * (attempt + 1), void 0, { signal });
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
function projectPrompt(messages, toolOptions) {
	const transcript = messages.map((message) => {
		if (message.role === "assistant" && message.tool_calls?.length) {
			const calls = message.tool_calls.map((call) => `[ASSISTANT_TOOL_CALL id="${call.id}" name="${call.function.name}"]\n${call.function.arguments}`).join("\n");
			const text = contentText(message.content);
			const body = text ? `[ASSISTANT]\n${text}` : "";
			return body ? `${body}\n${calls}` : calls;
		}
		if (message.role === "tool") return `[TOOL_RESULT${message.tool_call_id ? ` tool_call_id="${message.tool_call_id}"` : ""}${message.name ? ` name="${message.name}"` : ""}]\n${contentText(message.content)}`;
		return `[${message.role.toUpperCase()}]\n${contentText(message.content)}`;
	}).join("\n\n");
	const active = toolOptions?.active === true;
	const head = active ? [
		"这是一个由 Magpie 转发的模型推理请求，不是编程任务。",
		"请把下面的客户端对话记录作为完整上下文，回答最后一条消息。",
		"如果需要调用客户端工具，请按下面规定的标签格式输出；否则直接给出回复。",
		"不要修改项目文件，也不要把任务继续交给其他代理。",
		"只输出回复本身，不要复述角色标签或这段说明。"
	] : [
		"这是一个由 Magpie 转发的纯文本模型推理请求，不是编程任务。",
		"请把下面的客户端对话记录作为完整上下文，直接回答最后一条 USER 消息。",
		"不要使用或调用任何工具，不要修改项目文件，也不要把任务继续交给其他代理。",
		"只输出 ASSISTANT 下一条回复本身，不要复述角色标签或这段说明。"
	];
	const instructions = active ? [
		"",
		"===== CLIENT TOOL INSTRUCTIONS START =====",
		toolInstructions(toolOptions),
		"===== CLIENT TOOL INSTRUCTIONS END ====="
	] : [];
	return [
		...head,
		...instructions,
		"",
		"===== CLIENT CONVERSATION START =====",
		transcript,
		"===== CLIENT CONVERSATION END ====="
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
async function sendMessage({ access, projectId, conversationId, sessionId, prompt, deviceId, signal, fetcher }) {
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
			context: { agent: { chat_mode: CHAT_MODE_ASK } },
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
		if (wait) await setTimeout(wait);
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
function safeError(error, status = 502) {
	if (error instanceof CozeError) return error;
	const message = String(error?.message || "");
	if (error?.name === "AbortError" || /aborted/i.test(message)) return new CozeError("扣子扩展模型请求已取消。", 499);
	if (error?.name === "TimeoutError" || /timeout/i.test(message)) return new CozeError("等待扣子扩展模型回复超时。", 504);
	return new CozeError("扣子扩展模型请求失败。", status);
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
function openStream(events, { model, cleanup, signal, parser }) {
	const id = "chatcmpl-" + randomUUID().replaceAll("-", "");
	const created = Math.floor(Date.now() / 1e3);
	const encoder = new TextEncoder();
	let cleanupPromise;
	const finish = () => {
		cleanupPromise ??= (async () => {
			try {
				await events.return();
			} catch {}
			await cleanup();
		})();
		return cleanupPromise;
	};
	const onAbort = () => {
		finish();
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	const body = new ReadableStream({
		async start(controller) {
			let emittedFinish = false;
			let hasContent = false;
			try {
				controller.enqueue(encoder.encode(chunk({
					id,
					created,
					model,
					delta: {
						role: "assistant",
						content: ""
					}
				})));
				for await (const event of events) {
					const error = eventError(event);
					if (error) throw error;
					if (event.type === "answer" && parser) for (const parsed of parser.push(String(event.content?.answer ?? ""))) if (parsed.type === "text") {
						hasContent = true;
						controller.enqueue(encoder.encode(chunk({
							id,
							created,
							model,
							delta: { content: parsed.text }
						})));
					} else {
						hasContent = true;
						controller.enqueue(encoder.encode(chunk({
							id,
							created,
							model,
							delta: { tool_calls: [parsed.call] }
						})));
					}
					else {
						const delta = replyDelta(event);
						if (delta) {
							hasContent = true;
							controller.enqueue(encoder.encode(chunk({
								id,
								created,
								model,
								delta
							})));
						}
					}
					if (event.type === "message_end") {
						emittedFinish = true;
						for (const parsed of parser?.flush() ?? []) {
							if (parsed.type !== "text" || !parsed.text) continue;
							hasContent = true;
							controller.enqueue(encoder.encode(chunk({
								id,
								created,
								model,
								delta: { content: parsed.text }
							})));
						}
						controller.enqueue(encoder.encode(chunk({
							id,
							created,
							model,
							delta: {},
							finishReason: parser?.toolCalls ? "tool_calls" : "stop",
							usage: usageOf(event)
						})));
					}
				}
				if (signal?.aborted) throw new CozeError("扣子扩展模型请求已取消。", 499);
				if (!emittedFinish) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
				if (!hasContent) throw new CozeError("扣子扩展模型未返回文本。", 502);
				await finish();
				controller.enqueue(encoder.encode("data: [DONE]\n\n"));
				controller.close();
			} catch (cause) {
				const error = safeError(cause);
				await finish();
				try {
					controller.enqueue(encoder.encode("data: " + JSON.stringify(errorBody(error)) + "\n\n"));
					controller.enqueue(encoder.encode("data: [DONE]\n\n"));
					controller.close();
				} catch {}
			} finally {
				signal?.removeEventListener("abort", onAbort);
				await finish();
			}
		},
		async cancel() {
			await finish();
		}
	});
	return new Response(body, { headers: {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache"
	} });
}
async function collectReply(events, model, parser) {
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
		}
	}
	if (!ended) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
	for (const parsed of parser?.flush() ?? []) if (parsed.type === "text") content += parsed.text;
	else toolCalls.push(parsed.call);
	if (!content && !reasoning && !toolCalls.length) throw new CozeError("扣子扩展模型未返回文本。", 502);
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
	};
}
async function acceptedEvents(events) {
	let hasContent = false;
	for (;;) {
		const { value: event, done } = await events.next();
		if (done) throw new CozeError("扣子扩展模型在回复完成前断开了连接。", 502);
		const error = eventError(event);
		if (error) throw error;
		if (replyDelta(event)) hasContent = true;
		if (event?.type === "message_end" && !hasContent) throw new CozeError("扣子扩展模型未返回文本。", 502);
		if ([
			"thinking",
			"answer",
			"message_end"
		].includes(event?.type)) return event;
	}
}
async function* replayEvents(first, events) {
	yield first;
	yield* events;
}
async function projectReply({ access, projectId, model, messages, toolOptions, stream = false, signal, fetcher = fetch }) {
	const tools = toolOptions?.active ? toolOptions : null;
	const effective = tools ? {
		...tools,
		tag: createToolTag()
	} : null;
	const prompt = projectPrompt(messages, effective);
	const parser = effective ? createToolCallParser({
		tag: effective.tag,
		allowedNames: effective.tools.map((tool) => tool.function.name),
		forcedName: typeof effective.toolChoice === "object" ? effective.toolChoice.function.name : "",
		parallelToolCalls: effective.parallelToolCalls !== false
	}) : null;
	let conversationId;
	let cleanupStarted = false;
	const cleanup = async () => {
		if (!conversationId || cleanupStarted) return;
		cleanupStarted = true;
		await deleteConversation({
			access,
			projectId,
			conversationId,
			fetcher
		});
	};
	try {
		conversationId = await createConversation({
			access,
			projectId,
			signal,
			fetcher
		});
		await configureConversation({
			access,
			projectId,
			conversationId,
			model,
			signal,
			fetcher
		});
		const sessionId = await initializeSession({
			access,
			projectId,
			conversationId,
			signal,
			fetcher
		});
		const deviceId = await frontierDevice(access, signal, fetcher);
		const events = projectEvents((await sendMessage({
			access,
			projectId,
			conversationId,
			sessionId,
			prompt,
			deviceId,
			signal,
			fetcher
		})).body);
		const replay = replayEvents(await acceptedEvents(events), events);
		if (stream) return openStream(replay, {
			model,
			cleanup,
			signal,
			parser
		});
		try {
			return Response.json(await collectReply(replay, model, parser));
		} finally {
			await cleanup();
		}
	} catch (cause) {
		await cleanup();
		throw safeError(cause);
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
	if (route(body.model) === "project") return extended({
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
		body: payload,
		signal
	});
}
// src/core.ts
const core = {
	auth: auth_exports,
	models: models_exports,
	home: home_exports,
	cli: cli_exports,
	tools: tool_protocol_exports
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
			inputModalities: ["text"]
		}));
	}
	async resolveModel(_provider, model, signal) {
		await this.requireToken();
		if (this.catalog.size === 0) await this.refreshModels(signal);
		const entry = this.catalog.get(model);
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
const Config = z.object({});
function apply(ctx, _config) {
	const store = new DynamicCredentials(ctx);
	const adapter = new CozeAdapter(store);
	ctx.llm.registerAdapter([PROVIDER], adapter);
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
