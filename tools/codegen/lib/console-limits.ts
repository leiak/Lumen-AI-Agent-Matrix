/**
 * 控制台限值生成器的**纯逻辑**部分。
 *
 * 真源：`docs/contracts/openapi.yaml` → `components.schemas.DeploymentUpdate.weight`。
 *
 * ## 为什么要有这一层生成
 *
 * 规则 **CV-11**（`docs/platform/console-views.md` §4.2）：
 * `DeploymentUpdate.weight` 的取值范围由 OpenAPI schema 约束决定
 * （`minimum: 0`、`maximum: 10000`），前端**必须**从 schema 读约束，
 * **不得**硬编码常量。
 *
 * 硬编码的真实代价不是"多写一个数字"，而是**契约改了前端不会跟着变**：
 * 真源把上限从 10000 调到 1000，前端仍然放行 9999，
 * 而服务端会拒——于是错误出现在服务端、看起来像"后端坏了"。
 * 走代码生成 + `pnpm codegen:check`，这条漂移会变成一次**确定性失败**。
 *
 * 与 CLI（`tools/codegen/console-limits.ts`）分离的理由同 `error-codes.ts`：
 * CLI 依赖 `import.meta.url` 定位仓库根目录，Jest（CommonJS）加载不了。
 */

import { parse } from "yaml";

export interface ConsoleLimits {
  /** `DeploymentUpdate.weight.minimum`。 */
  readonly deploymentWeightMin: number;
  /** `DeploymentUpdate.weight.maximum`。 */
  readonly deploymentWeightMax: number;
  /** `DeploymentUpdate.weight.default`。 */
  readonly deploymentWeightDefault: number;
}

/** 生成器名字——写进文件头，供"这段代码是谁生成的"追溯。 */
export const GENERATOR = "tools/codegen/console-limits.ts";

/** 真源里限值所在的 schema 路径（写进生成物，方便读者一眼定位）。 */
export const SOURCE_POINTER = "docs/contracts/openapi.yaml#/components/schemas/DeploymentUpdate";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 取整数边界；缺失或不是整数都算**真源坏了**，必须报错而不是猜一个默认值。 */
function readBound(
  weight: Record<string, unknown>,
  key: "minimum" | "maximum" | "default",
): number {
  const raw = weight[key];
  if (raw === undefined) {
    throw new Error(`DeploymentUpdate.weight 缺少 ${key}，真源已损坏`);
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) {
    // `raw` 是 `unknown`——不能直接 `String(raw)`（对象会变成 "[object Object]"，
    // 对排查没有价值）。这里显式区分"是字符串"和"是别的类型"两种情况。
    const shown = typeof raw === "string" ? raw : (JSON.stringify(raw) ?? "undefined");
    throw new Error(`DeploymentUpdate.weight.${key} 必须是整数，实际是 ${shown}`);
  }
  return raw;
}

/**
 * 解析 OpenAPI 真源，取出控制台需要的限值。
 *
 * 任何"取不到"的场合都**抛错**——生成器宁可失败，也不产出带猜测值的产物：
 * 猜出来的上下界会让前端静默放行越界值，而这正是 CV-11 要防的事。
 */
export function parseConsoleLimits(raw: string, source: string): ConsoleLimits {
  const document = parse(raw) as unknown;
  if (!isRecord(document)) {
    throw new Error(`OpenAPI 真源格式不对：${source}`);
  }
  const components = document["components"];
  if (!isRecord(components)) {
    throw new Error(`OpenAPI 真源缺少 components：${source}`);
  }
  const schemas = components["schemas"];
  if (!isRecord(schemas)) {
    throw new Error(`OpenAPI 真源缺少 components.schemas：${source}`);
  }
  const deploymentUpdate = schemas["DeploymentUpdate"];
  if (!isRecord(deploymentUpdate)) {
    throw new Error(`OpenAPI 真源缺少 components.schemas.DeploymentUpdate：${source}`);
  }
  const properties = deploymentUpdate["properties"];
  if (!isRecord(properties)) {
    throw new Error(`DeploymentUpdate 缺少 properties：${source}`);
  }
  const weight = properties["weight"];
  if (!isRecord(weight)) {
    throw new Error(`DeploymentUpdate 缺少 properties.weight：${source}`);
  }

  const min = readBound(weight, "minimum");
  const max = readBound(weight, "maximum");
  const fallback = readBound(weight, "default");
  if (min > max) {
    throw new Error(`DeploymentUpdate.weight 的区间非法：minimum(${min}) > maximum(${max})`);
  }
  if (fallback < min || fallback > max) {
    throw new Error(`DeploymentUpdate.weight 的默认值 ${fallback} 不在区间 [${min}, ${max}] 内`);
  }
  return {
    deploymentWeightMin: min,
    deploymentWeightMax: max,
    deploymentWeightDefault: fallback,
  };
}

/**
 * 仓库 `.prettierrc.json` 的 `printWidth`。
 *
 * 生成物必须**与 Prettier 幂等**——跑一次 Prettier 不该改变它一个字符。
 * 原因：Prettier 的 ignore 文件（`.prettierignore`）按**当前工作目录**解析，
 * **不向上查找父目录**。因此在 `apps/console/` 里跑一次 `prettier --write`
 * 就会绕过根目录的 `.prettierignore`，把生成物重排一遍，
 * `pnpm codegen:check` 随即报漂移（见 VERIFICATION §27.4 缺陷 1）。
 * 让生成物**本身就是** Prettier 的排版结果，就彻底免疫这个问题。
 */
export const PRINT_WIDTH = 100;

/**
 * 渲染一条 `export const NAME = <字符串字面量>;`。
 *
 * 超长时按 Prettier 的排法拆成两行（赋值号后换行 + 两格缩进）——
 * 这正是 Prettier 对"赋一个放不下的字符串字面量"给出的排版。
 */
function renderStringConst(name: string, value: string): string[] {
  const literal = JSON.stringify(value);
  const single = `export const ${name} = ${literal};`;
  if (single.length <= PRINT_WIDTH) {
    return [single];
  }
  return [`export const ${name} =`, `  ${literal};`];
}

/**
 * 渲染 TypeScript 常量。
 *
 * 生成物**不带** `eslint-disable`：它只导出几个常量，能直接通过仓库的
 * ESLint 规则；ES-22 / ES-77 禁止整文件 `eslint-disable`，生成物也不例外。
 */
export function renderConsoleLimits(limits: ConsoleLimits): string {
  const lines: string[] = [];
  lines.push("// " + "-".repeat(74));
  lines.push("// 本文件由代码生成器自动生成 —— **禁止手工编辑**（ES-03 / ES-52）。");
  lines.push(`// 生成器：${GENERATOR}`);
  lines.push(`// 真源：  ${SOURCE_POINTER}`);
  lines.push("// " + "-".repeat(74));
  lines.push("");
  lines.push("/** 灰度权重下界（`DeploymentUpdate.weight.minimum`）。 */");
  lines.push(`export const DEPLOYMENT_WEIGHT_MIN = ${limits.deploymentWeightMin};`);
  lines.push("");
  lines.push("/** 灰度权重上界（`DeploymentUpdate.weight.maximum`）。 */");
  lines.push(`export const DEPLOYMENT_WEIGHT_MAX = ${limits.deploymentWeightMax};`);
  lines.push("");
  lines.push("/** 灰度权重默认值（`DeploymentUpdate.weight.default`）。 */");
  lines.push(`export const DEPLOYMENT_WEIGHT_DEFAULT = ${limits.deploymentWeightDefault};`);
  lines.push("");
  lines.push("/** 真源指针——排查时按它回查契约。 */");
  lines.push(...renderStringConst("CONSOLE_LIMITS_SOURCE", SOURCE_POINTER));
  lines.push("");
  return lines.join("\n");
}
