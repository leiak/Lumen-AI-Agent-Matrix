/**
 * 结果外置阈值判定（领域内核）测试。
 *
 * 覆盖的契约：
 *   - `docs/contracts/stream-async.md` §8：阈值 **256KB = 262144 字节**；
 *     判定对象是**结果序列化后的 UTF-8 字节数**（不是字符数、不是字段数）；
 *     超阈值时 `tasks.result` 存 `{"__ref":"s3://..."}`；
 *   - `docs/domain/state-machines.md` §8 不变量 I-16。
 *
 * 用例编号：TC-ASYNC-EXT-1 ~ TC-ASYNC-EXT-5。
 */

import {
  RESULT_EXTERNALIZATION_THRESHOLD_BYTES,
  buildResultRef,
  measureResultBytes,
  shouldExternalizeResult,
} from "../../src/domain/runtime/result-externality";

const PROJECT_ID = "prj_01HZY3K9MNPQRSTVWXYZ01234AB";
const TASK_ID = "tsk_01HZY3K9MNPQRSTVWXYZ01234AB";

describe("结果外置阈值判定", () => {
  describe("TC-ASYNC-EXT-1 阈值常量", () => {
    it("阈值是 262144 字节（256KB）", () => {
      expect(RESULT_EXTERNALIZATION_THRESHOLD_BYTES).toBe(262_144);
    });
  });

  describe("TC-ASYNC-EXT-2 按 UTF-8 字节数判定，不是字符数", () => {
    it("中文按 3 字节/字计入", () => {
      // 1 个中文字符 = 3 字节 UTF-8；JSON 序列化后是 `"中"`，再加两个引号字节。
      const single = measureResultBytes("中");

      expect(single).toBe(5);
    });

    it("ASCII 1 字符 = 1 字节（JSON 序列化后含两个引号）", () => {
      expect(measureResultBytes("a")).toBe(3);
    });

    it("对象按序列化后的 JSON 字节数计算（含结构开销）", () => {
      const bytes = measureResultBytes({ a: 1 });

      // `{"a":1}` 共 7 字节
      expect(bytes).toBe(7);
    });
  });

  describe("TC-ASYNC-EXT-3 阈值边界", () => {
    it("刚好等于阈值时内联（不外置）", () => {
      // 造一份序列化后恰好 262144 字节的结果
      const payload = "x".repeat(RESULT_EXTERNALIZATION_THRESHOLD_BYTES - 2);

      expect(measureResultBytes(payload)).toBe(RESULT_EXTERNALIZATION_THRESHOLD_BYTES);
      expect(shouldExternalizeResult(payload)).toBe(false);
    });

    it("超过阈值 1 字节时外置", () => {
      const payload = "x".repeat(RESULT_EXTERNALIZATION_THRESHOLD_BYTES - 1);

      expect(measureResultBytes(payload)).toBe(RESULT_EXTERNALIZATION_THRESHOLD_BYTES + 1);
      expect(shouldExternalizeResult(payload)).toBe(true);
    });

    it("小结果不外置", () => {
      expect(shouldExternalizeResult({ summary: "共 42 条审阅意见" })).toBe(false);
    });

    it("大结果外置", () => {
      const payload = { items: Array.from({ length: 40_000 }, (_unused, index) => ({ index })) };

      expect(shouldExternalizeResult(payload)).toBe(true);
    });
  });

  describe("TC-ASYNC-EXT-4 引用格式", () => {
    it("外置引用路径为 s3://agentvisor-results/{project_id}/{task_id}/result.json", () => {
      expect(buildResultRef(PROJECT_ID, TASK_ID)).toEqual({
        __ref: `s3://agentvisor-results/${PROJECT_ID}/${TASK_ID}/result.json`,
      });
    });

    it("引用对象的字段集恒为 __ref 一项", () => {
      expect(Object.keys(buildResultRef(PROJECT_ID, TASK_ID))).toEqual(["__ref"]);
    });
  });

  describe("TC-ASYNC-EXT-5 不可序列化的结果不炸掉判定", () => {
    it("undefined 结果按 0 字节计（不外置）", () => {
      expect(measureResultBytes(undefined)).toBe(0);
      expect(shouldExternalizeResult(undefined)).toBe(false);
    });

    it("含循环引用的对象不抛异常", () => {
      const cyclic: Record<string, unknown> = { name: "loop" };
      cyclic["self"] = cyclic;

      expect(() => measureResultBytes(cyclic)).not.toThrow();
      expect(shouldExternalizeResult(cyclic)).toBe(false);
    });
  });
});
