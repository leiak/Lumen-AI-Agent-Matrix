/**
 * 控制台限值生成器的单元测试（规则 ES-40：生成脚本本身必须有测试）。
 *
 * 被测对象：`tools/codegen/lib/console-limits.ts` 的纯逻辑部分
 * （读真源 → 校验 → 渲染）。
 *
 * 为什么需要它（规则 CV-11）：
 * `DeploymentUpdate.weight` 的取值范围**由 openapi.yaml 的 schema 约束决定**，
 * 前端**必须**从 schema 读约束，**不得**硬编码常量。
 * 一旦前端把 `0..10000` 抄成字面量，契约改了前端就会静默放行越界值——
 * 所以这条范围必须走**代码生成**，并由 `pnpm codegen:check` 保证零漂移。
 */

import { parseConsoleLimits, renderConsoleLimits } from "../lib/console-limits";

/** 仓库 `.prettierrc.json` 的 `printWidth`——排版断言以它为准。 */
const PRINT_WIDTH = 100;

const VALID_OPENAPI = `
openapi: 3.1.0
components:
  schemas:
    DeploymentUpdate:
      type: object
      properties:
        weight:
          type: integer
          minimum: 0
          maximum: 10000
          default: 100
`;

describe("parseConsoleLimits", () => {
  it("从 DeploymentUpdate.weight 读出上下界与默认值", () => {
    const limits = parseConsoleLimits(VALID_OPENAPI, "openapi.yaml");

    expect(limits.deploymentWeightMin).toBe(0);
    expect(limits.deploymentWeightMax).toBe(10000);
    expect(limits.deploymentWeightDefault).toBe(100);
  });

  it("缺少 minimum 时抛错（不得默认为 0）", () => {
    const yaml = `
components:
  schemas:
    DeploymentUpdate:
      properties:
        weight:
          type: integer
          maximum: 10000
`;

    expect(() => {
      parseConsoleLimits(yaml, "openapi.yaml");
    }).toThrow(/minimum/);
  });

  it("缺少 maximum 时抛错（不得默认为 Infinity）", () => {
    const yaml = `
components:
  schemas:
    DeploymentUpdate:
      properties:
        weight:
          type: integer
          minimum: 0
`;

    expect(() => {
      parseConsoleLimits(yaml, "openapi.yaml");
    }).toThrow(/maximum/);
  });

  it("schema 整体缺失时抛错", () => {
    const yaml = `
components:
  schemas:
    AgentSummary:
      type: object
`;

    expect(() => {
      parseConsoleLimits(yaml, "openapi.yaml");
    }).toThrow(/DeploymentUpdate/);
  });

  it("minimum 大于 maximum 时抛错", () => {
    const yaml = `
components:
  schemas:
    DeploymentUpdate:
      properties:
        weight:
          type: integer
          minimum: 100
          maximum: 10
          default: 50
`;

    expect(() => {
      parseConsoleLimits(yaml, "openapi.yaml");
    }).toThrow(/区间/);
  });

  it("边界不是整数时抛错", () => {
    const yaml = `
components:
  schemas:
    DeploymentUpdate:
      properties:
        weight:
          type: integer
          minimum: 0.5
          maximum: 10000
`;

    expect(() => {
      parseConsoleLimits(yaml, "openapi.yaml");
    }).toThrow(/整数/);
  });
});

describe("renderConsoleLimits", () => {
  it("渲染出三个常量", () => {
    const rendered = renderConsoleLimits({
      deploymentWeightMin: 0,
      deploymentWeightMax: 10000,
      deploymentWeightDefault: 100,
    });

    expect(rendered).toContain("export const DEPLOYMENT_WEIGHT_MIN = 0;");
    expect(rendered).toContain("export const DEPLOYMENT_WEIGHT_MAX = 10000;");
    expect(rendered).toContain("export const DEPLOYMENT_WEIGHT_DEFAULT = 100;");
  });

  it("生成物与 Prettier 幂等：没有超过 printWidth 的行，超长赋值按 Prettier 的方式拆行", () => {
    const rendered = renderConsoleLimits({
      deploymentWeightMin: 0,
      deploymentWeightMax: 10000,
      deploymentWeightDefault: 100,
    });

    // Prettier 的 ignore 文件按 **当前工作目录** 解析，不向上查找——
    // 在子目录里跑一次 `prettier --write` 就会绕过 `.prettierignore`，
    // 把生成物重排一遍，`pnpm codegen:check` 随即报漂移（VERIFICATION §27.4 缺陷 1）。
    // 因此生成物本身必须**已经是 Prettier 的排版结果**：跑一次 Prettier 不该改变任何字符。
    const lines = rendered.split("\n");
    const tooLong = lines.filter((line) => line.length > PRINT_WIDTH);
    expect(tooLong).toEqual([]);

    // 超长的字符串赋值，Prettier 的排法是"赋值号后换行 + 两格缩进"。
    expect(rendered).toContain(
      'export const CONSOLE_LIMITS_SOURCE =\n  "docs/contracts/openapi.yaml#/components/schemas/DeploymentUpdate";',
    );
  });

  it("带真源指针与禁改标记", () => {
    const rendered = renderConsoleLimits({
      deploymentWeightMin: 0,
      deploymentWeightMax: 10000,
      deploymentWeightDefault: 100,
    });

    expect(rendered).toContain("docs/contracts/openapi.yaml");
    expect(rendered).toContain("禁止手工编辑");
  });
});
