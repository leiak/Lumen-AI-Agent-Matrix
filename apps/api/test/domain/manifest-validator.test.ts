/**
 * Manifest 校验器的单元测试。
 *
 * 断言的**预期码位**来自样例文件名（如 `invalid-...-20007.json`），
 * 而样例本身是真源语料——因此本测试与 Python 侧的
 * `verify-contracts.py --samples`（V6 项）守的是**同一条规则**，
 * 两侧结论不一致时说明实现漂移了。
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { ERROR_CODES } from "@agentvisor/protocol";

import {
  supportedSchemaVersions,
  validateManifest,
} from "../../src/domain/registration/manifest-validator";

const ROOT = resolve(__dirname, "../../../..");
const SAMPLES = join(ROOT, "docs", "contracts", "samples", "agent-manifest");

function readSample(...segments: string[]): unknown {
  return JSON.parse(readFileSync(join(SAMPLES, ...segments), "utf-8"));
}

function listSamples(dir: string): string[] {
  return readdirSync(join(SAMPLES, dir))
    .filter((name) => name.endsWith(".json"))
    .sort();
}

/** 从样例文件名尾部解析预期错误码（`...-20007.json` → 20007）。 */
function expectedCode(fileName: string): number {
  const match = /-(\d{5})\.json$/.exec(fileName);
  if (!match?.[1]) {
    throw new Error(`样例文件名里没有预期错误码：${fileName}`);
  }
  return Number(match[1]);
}

describe("validateManifest —— 正样例", () => {
  it.each(listSamples("valid"))("%s 校验通过", (fileName) => {
    const result = validateManifest(readSample("valid", fileName));
    expect(result.ok).toBe(true);
  });
});

describe("validateManifest —— 反样例（结构与 Schema 规则）", () => {
  it.each(listSamples("invalid"))("%s 命中预期错误码", (fileName) => {
    const result = validateManifest(readSample("invalid", fileName));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const codes = result.errors.map((error) => error.code);
    expect(codes).toContain(expectedCode(fileName));
  });
});

describe("validateManifest —— 反样例（跨字段平台规则）", () => {
  // R-10（名称在租户内唯一）与 R-11（依赖的能力必须存在）需要查库才能判定，
  // 不属于领域层的校验范围，由应用层用例处理。
  const APP_LAYER_SAMPLES = [
    "invalid-agent-name-conflict-20005.json",
    "invalid-agent-name-conflict-peer-20005.json",
    "invalid-dependency-capability-missing-20017.json",
  ];

  it.each(
    listSamples("invalid-platform-rules").filter((name) => !APP_LAYER_SAMPLES.includes(name)),
  )("%s 命中预期错误码", (fileName) => {
    const result = validateManifest(readSample("invalid-platform-rules", fileName));
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const codes = result.errors.map((error) => error.code);
    expect(codes).toContain(expectedCode(fileName));
  });

  it("R-10 / R-11 样例在领域层不被判失败（留给应用层查库判定）", () => {
    for (const name of APP_LAYER_SAMPLES) {
      const result = validateManifest(readSample("invalid-platform-rules", name));
      // 允许领域层通过（这些规则需要查库），但**不允许**报出别的错误码
      if (!result.ok) {
        expect(result.errors.every((error) => error.code === expectedCode(name))).toBe(true);
      }
    }
  });
});

describe("validateManifest —— 跨字段规则的定位", () => {
  it("R-01：offline_timeout_sec 小于两倍心跳间隔", () => {
    const manifest = readSample("valid", "valid-full.json") as Record<string, unknown>;
    (manifest["health"] as Record<string, unknown>)["offline_timeout_sec"] = 31;
    const result = validateManifest(manifest);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const error = result.errors.find((item) => item.rule_id === "R-01");
    expect(error).toBeDefined();
    expect(error?.code).toBe(ERROR_CODES.MANIFEST_INVALID);
    expect(error?.path).toBe("/health/offline_timeout_sec");
  });

  it("R-03：能力名重复报 20006", () => {
    const manifest = readSample("valid", "valid-full.json") as Record<string, unknown>;
    const capabilities = manifest["capabilities"] as Record<string, unknown>[];
    capabilities.push({ ...capabilities[0] });
    const result = validateManifest(manifest);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const error = result.errors.find((item) => item.rule_id === "R-03");
    expect(error?.code).toBe(ERROR_CODES.CAPABILITY_DUPLICATE);
  });

  it("R-07：协议与 base_url 不一致", () => {
    const manifest = readSample("valid", "valid-full.json") as Record<string, unknown>;
    (manifest["runtime"] as Record<string, unknown>)["base_url"] =
      "http://agents.internal.example.com";
    const result = validateManifest(manifest);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors.some((item) => item.rule_id === "R-07")).toBe(true);
  });

  it("R-09：禁止自依赖", () => {
    const manifest = readSample("valid", "valid-full.json") as Record<string, unknown>;
    const dependencies = manifest["dependencies"] as Record<string, unknown>[];
    dependencies[0] = { ...dependencies[0], agent_name: "contract-reviewer" };
    const result = validateManifest(manifest);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const error = result.errors.find((item) => item.rule_id === "R-09");
    expect(error?.code).toBe(ERROR_CODES.DEPENDENCY_INVALID);
  });
});

describe("validateManifest —— 出向认证的两种形态（R-12）", () => {
  // 1.0 = **承载式**：`auth` 只声明"用哪种认证 + 密钥放在哪个头"，
  // 密钥由平台自己的出向凭证承载，Manifest 不引用密钥服务；
  // 1.1 = **引用式**：`auth` 必须给出 `secret_ref`。
  // 两种形态的分野由真源的 R-12 表达（见 version-compat.md §2.1）。

  it("TC-MANIFEST-AUTH-1 schema_version=1.0：auth 不带 secret_ref 合法（承载式）", () => {
    const result = validateManifest(
      readSample("valid", "valid-schema-1.0-auth-without-secret-ref.json"),
    );
    expect(result.ok).toBe(true);
  });

  it("TC-MANIFEST-AUTH-2 schema_version=1.1：auth 缺 secret_ref 被 R-12 拒绝，报 20001", () => {
    const result = validateManifest(
      readSample("invalid", "invalid-schema-1.1-auth-missing-secret-ref-20001.json"),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const error = result.errors.find((item) => item.rule_id === "R-12");
    expect(error).toBeDefined();
    expect(error?.code).toBe(ERROR_CODES.MANIFEST_INVALID);
  });

  it("TC-MANIFEST-AUTH-3 schema_version=1.1：auth 带 secret_ref 合法（引用式）", () => {
    const manifest = readSample(
      "invalid",
      "invalid-schema-1.1-auth-missing-secret-ref-20001.json",
    ) as Record<string, unknown>;
    manifest["auth"] = {
      type: "api_key",
      header: "X-Agent-Key",
      secret_ref: "secret://project/prj_01HZY7K9Q2M4N6P8R0T2V4X6Y8/reviewer_key",
    };
    const result = validateManifest(manifest);
    expect(result.ok).toBe(true);
  });
});

describe("validateManifest —— 版本与输入形态", () => {
  it("支持的 schema_version 集合来自真源", () => {
    expect(supportedSchemaVersions()).toEqual(["1.0", "1.1"]);
  });

  it("schema_version 不支持时报 20016", () => {
    const result = validateManifest(
      readSample("invalid", "invalid-schema-version-unsupported-20016.json"),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors.map((error) => error.code)).toContain(
      ERROR_CODES.MANIFEST_VERSION_UNSUPPORTED,
    );
  });

  it("非对象输入报 20001", () => {
    for (const input of [null, "x", 42, [], undefined]) {
      const result = validateManifest(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors[0]?.code).toBe(ERROR_CODES.MANIFEST_INVALID);
      }
    }
  });

  it("input_schema 不是 object 时报 20007 而不是 20001", () => {
    const manifest = readSample("valid", "valid-full.json") as Record<string, unknown>;
    const capabilities = manifest["capabilities"] as Record<string, unknown>[];
    (capabilities[0] as Record<string, unknown>)["input_schema"] = { type: "string" };
    const result = validateManifest(manifest);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const codes = result.errors.map((error) => error.code);
    expect(codes).toContain(ERROR_CODES.SCHEMA_INVALID);
  });

  it("contract_mode=adapted 缺 adapter 时报 20015", () => {
    const result = validateManifest(
      readSample("invalid", "invalid-contract-mode-adapted-without-adapter-20015.json"),
    );
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.errors.map((error) => error.code)).toContain(
      ERROR_CODES.CONTRACT_MODE_UNSUPPORTED,
    );
  });
});
