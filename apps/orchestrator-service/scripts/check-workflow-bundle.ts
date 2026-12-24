/**
 * 工作流**打包**自检脚本。
 *
 * ## 它守什么
 *
 * Temporal 不是 `require` 你的工作流文件，而是用 webpack 把它**打成一个包**，
 * 再放进一个 V8 隔离区里跑。沙箱只认 Temporal 的**模块白名单**——
 * `node:fs`、`pg`、`axios` 这些一个都不许进（`@temporalio/worker` 的
 * `disallowedModules`）。
 *
 * 所以"工作流代码是纯的"这件事**不能靠嘴说**：它必须**真的能被 Temporal 的
 * 打包器打成一个包**。本脚本跑一遍真正的 `bundleWorkflowCode`——
 * 打包失败 = 沙箱里加载即崩 = 编排永远跑不起来，而且**极难排查**
 * （错误发生在引擎的沙箱里，报错信息是一段 webpack 堆栈）。
 *
 * ## 为什么它是**独立脚本**而不是 jest 用例
 *
 * `bundleWorkflowCode` 内部是 `await import('./bundler.js')`——**动态 import**。
 * jest 的 VM 沙箱默认不开 `--experimental-vm-modules`，动态 import 在里面会直接
 * 抛 "A dynamic import callback was invoked without --experimental-vm-modules"。
 * 所以这个检查只能在**普通 Node 进程**里跑。
 *
 * 用例侧（`test/workflow-bundle.test.ts`）改为**拉起本脚本**并断言退出码——
 * 这样它既能被 jest 覆盖，也能被人直接跑。
 *
 * ## 为什么先确保 `packages/protocol/dist` 存在
 *
 * 工作流 import `@agentvisor/protocol`，而那个包的 `main` 指向 `dist/index.js`。
 * 全新 clone 里 `dist` 是不存在的（被 `.gitignore` 排除），此时打包会报
 * "Module not found"——那是**环境没准备好**，不是"工作流不纯"。
 * 所以这里缺了就先构建一次（几秒），把两种失败区分开。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { bundleWorkflowCode } from "@temporalio/worker";

/** app 目录。 */
const APP_DIR = join(__dirname, "..");
/** 仓库根目录。 */
const ROOT = join(APP_DIR, "..", "..");
/** 契约层的编译产物入口。 */
const PROTOCOL_DIST = join(ROOT, "packages", "protocol", "dist", "index.js");

/** 缺 `dist` 就先构建契约层（把"环境没准备好"和"工作流不纯"分开）。 */
function ensureProtocolBuilt(): void {
  if (existsSync(PROTOCOL_DIST)) {
    return;
  }
  const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  const project = join(ROOT, "packages", "protocol", "tsconfig.build.json");
  process.stdout.write("packages/protocol/dist 缺失，先构建一次……\n");
  execFileSync(process.execPath, [tsc, "-p", project], { cwd: ROOT, stdio: "inherit" });
}

/** 跑一遍真正的打包。 */
async function main(): Promise<void> {
  ensureProtocolBuilt();
  const entry = join(APP_DIR, "src", "workflow", "workflows.ts");
  if (!existsSync(entry)) {
    throw new Error(`找不到工作流入口模块：${entry}`);
  }
  const bundle = await bundleWorkflowCode({ workflowsPath: entry });
  // 打成的是**非空**的包——空包意味着"什么工作流都没进去"。
  if (typeof bundle.code !== "string" || bundle.code.length === 0) {
    throw new Error("打包结果为空：没有任何工作流被打进包里");
  }
  process.stdout.write(`工作流打包通过：${bundle.code.length} 字节（入口 ${entry}）\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`工作流打包失败：${message}\n`);
  process.exit(1);
});
