import { registerHooks } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// src/bootstrap.ts
const PACKAGES = /* @__PURE__ */ new Set([
	"@deepseek-ai/cordis",
	"@deepseek-ai/dsh-llm",
	"@deepseek-ai/schemastery",
	"@deepseek-ai/dsh-authorization",
	"@deepseek-ai/dsh-credentials",
	"@deepseek-ai/dsh-commands"
]);
const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let installed = false;
let resolvingFallback = false;
function packageName(specifier) {
	return specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
}
function isPluginParent(parentURL) {
	if (!parentURL?.startsWith("file:")) return false;
	try {
		const path = relative(pluginRoot, fileURLToPath(parentURL));
		return path !== "" && !path.startsWith("..") && !isAbsolute(path);
	} catch {
		return false;
	}
}
function hostRoots() {
	const roots = [];
	if (process.env.DSH_HOST_ROOT) roots.push(process.env.DSH_HOST_ROOT);
	const executable = dirname(process.execPath);
	roots.push(resolve(executable, "..", "Resources", "app.asar", "dsh"), resolve(executable, "..", "Resources", "app", "dsh"), resolve(executable, "resources", "app.asar", "dsh"), resolve(executable, "resources", "app", "dsh"));
	const resourcesPath = process.resourcesPath;
	if (resourcesPath) roots.push(join(resourcesPath, "app.asar", "dsh"), join(resourcesPath, "app", "dsh"));
	return [...new Set(roots)];
}
function initPeerResolution() {
	if (installed) return;
	installed = true;
	const roots = hostRoots();
	registerHooks({ resolve(specifier, context, nextResolve) {
		if (!PACKAGES.has(packageName(specifier)) || !isPluginParent(context.parentURL)) return nextResolve(specifier, context);
		try {
			return nextResolve(specifier, context);
		} catch (primaryError) {
			if (resolvingFallback) throw primaryError;
			for (const root of roots) try {
				resolvingFallback = true;
				return nextResolve(specifier, {
					...context,
					parentURL: pathToFileURL(join(root, "package.json")).href
				});
			} catch {} finally {
				resolvingFallback = false;
			}
			throw primaryError;
		}
	} });
}
// src/index.ts
initPeerResolution();
const plugin = await import("./plugin-4CVH_b__.js");
const name = "coze-home";
const inject = ["llm"];
const Config = plugin.Config;
const apply = plugin.apply;
export { Config, apply, inject, name };
