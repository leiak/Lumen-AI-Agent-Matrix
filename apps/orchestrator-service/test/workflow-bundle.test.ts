/**
 * 工作流**打包**冒烟测试。
 *
 * ## 它证明什么
 *
 * Temporal 不是 `require` 你的工作流文件，而是用 webpack 把它**打成一个包**，
 * 再放进一个 V8 隔离区里跑。沙箱只认 Temporal 的模块白名单——
 * `node:fs`、`pg`、`axios` 这些**一个都不许进**。
 *
 * 所以"工作流代码是纯的"这件事**不能靠嘴说**：它必须**真的能被 Temporal 的
 * 打包器打成一个包**。本用例拉起 `scripts/check-workflow-bundle.ts`
 * （在**普通 Node 进程**里跑，因为打包器内部是动态 `import`，jest 的 VM 沙箱
 * 默认不支持），断言它成功退出。
 *
 * ## 为什么它证明的是**够用**而不是**正确**
 *
 * 打包成功只说明"没有踩到沙箱的雷"，不说明"工作流的行为是对的"。
 * 行为由 `workflow-*.test.ts` 那些单元测试管。这里守的是**另一条轴**：
 * 依赖的**形状**合规。
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** 仓库根目录（`apps/orchestrator-service/test` → 上三层）。 */
const ROOT = join(__dirname, "..", "..", "..");
/** 自检脚本。 */
const SCRIPT = join(__dirname, "..", "scripts", "check-workflow-bundle.ts");
/** tsx（跑 TS 脚本；仓库里没有装 `ts-node` 之外的第二选择）。 */
const TSX = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");

describe("工作流打包（Temporal 沙箱准入）", () => {
  it("TC-ORC-BUNDLE-1：自检脚本存在", () => {
    expect(existsSync(SCRIPT)).toBe(true);
    expect(existsSync(TSX)).toBe(true);
  });

  it("TC-ORC-BUNDLE-2：能被 Temporal 的打包器打成包（没有踩到沙箱白名单）", () => {
    // 失败时把子进程的输出带上来——否则只看到一个 exit code，等于没信息。
    let output = "";
    let failed = false;
    try {
      output = execFileSync(process.execPath, [TSX, SCRIPT], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      failed = true;
      const err = error as { stdout?: string; stderr?: string; message?: string };
      output = `${err.stdout ?? ""}${err.stderr ?? ""}${err.message ?? ""}`;
    }
    expect(failed ? output : "").toBe("");
    expect(output).toContain("工作流打包通过");
  }, 300_000);
});
