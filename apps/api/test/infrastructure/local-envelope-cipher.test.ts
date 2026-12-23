/**
 * 本地信封加密实现测试。
 *
 * 契约依据：
 *   - `docs/security/secrets-config.md` §4.2（信封加密流程：KEK 包裹 DEK、DEK 加密密钥本体、
 *     密文与 `kek_id` 分离以支持 KEK 轮换）；
 *   - 规则 SC-15：KMS 不可用**不得**降级为"用旧缓存硬解"，直接返回 `50007`。
 *
 * 用例编号：TC-CRED-OUT-KMS-1 ~ TC-CRED-OUT-KMS-8。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { ERROR_CODES } from "@agentvisor/protocol";

import { LocalEnvelopeCipher } from "../../src/infrastructure/credentials/local-envelope-cipher";

const KEK_MATERIAL = randomBytes(32).toString("hex");
const AAD = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8:cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8";

describe("本地信封加密（KMS_PROVIDER=local）", () => {
  let dir: string;
  let masterKeyFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentvisor-kms-"));
    masterKeyFile = join(dir, "kek.hex");
    writeFileSync(masterKeyFile, KEK_MATERIAL, "utf8");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const cipher = (): LocalEnvelopeCipher =>
    new LocalEnvelopeCipher({ kekId: "agentvisor-kek", masterKeyFile });

  describe("TC-CRED-OUT-KMS-1 往返", () => {
    it("seal → open 还原出明文", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);

      await expect(cipher().open(sealed, AAD)).resolves.toBe("sk_live_ab12_secret");
    });

    it("密文里**不含**明文", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);

      expect(sealed.ciphertext.toString("utf8")).not.toContain("sk_live_ab12_secret");
    });

    it("kek_id 随密文一起记录（KEK 轮换靠它找到旧 KEK）", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);

      expect(sealed.kek_id).toBe("agentvisor-kek");
    });
  });

  describe("TC-CRED-OUT-KMS-2 随机性", () => {
    it("同一明文两次封装 → 密文不同（DEK 与 nonce 都是随机的）", async () => {
      const first = await cipher().seal("same", AAD);
      const second = await cipher().seal("same", AAD);

      expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
      expect(await cipher().open(first, AAD)).toBe(await cipher().open(second, AAD));
    });
  });

  describe("TC-CRED-OUT-KMS-3 AAD 绑定", () => {
    it("AAD 不匹配 → 解封失败（密文被搬到别的租户 / 别的凭证行上会被挡住）", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);

      await expect(cipher().open(sealed, "other-tenant:other-credential")).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
    });
  });

  describe("TC-CRED-OUT-KMS-4 篡改检测", () => {
    it("密文被改动一个字节 → 解封失败（GCM 认证标签）", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);
      const tampered = Buffer.from(sealed.ciphertext);
      tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;

      await expect(cipher().open({ ...sealed, ciphertext: tampered }, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
    });

    it("密文格式被破坏 → 解封失败", async () => {
      const sealed = await cipher().seal("sk_live_ab12_secret", AAD);

      await expect(
        cipher().open({ ...sealed, ciphertext: Buffer.from("not-a-sealed-blob") }, AAD),
      ).rejects.toMatchObject({ code: ERROR_CODES.INTERNAL_ERROR });
    });
  });

  describe("TC-CRED-OUT-KMS-5 KEK 不可用", () => {
    it("主密钥文件不存在 → 50007 SECRET_UNAVAILABLE（不降级、不硬解）", async () => {
      const broken = new LocalEnvelopeCipher({
        kekId: "agentvisor-kek",
        masterKeyFile: join(dir, "missing.hex"),
      });

      await expect(broken.seal("secret", AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
      await expect(
        broken.open({ ciphertext: Buffer.alloc(8), kek_id: "agentvisor-kek" }, AAD),
      ).rejects.toMatchObject({ code: ERROR_CODES.SECRET_UNAVAILABLE });
    });

    it("主密钥文件内容不是合法密钥 → 50007 SECRET_UNAVAILABLE", async () => {
      const badFile = join(dir, "bad.hex");
      writeFileSync(badFile, "not-hex-at-all", "utf8");
      const broken = new LocalEnvelopeCipher({ kekId: "agentvisor-kek", masterKeyFile: badFile });

      await expect(broken.seal("secret", AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });
  });

  describe("TC-CRED-OUT-KMS-6 密钥材料长度", () => {
    it("短于 32 字节的主密钥 → 50007（拒绝弱密钥）", async () => {
      const shortFile = join(dir, "short.hex");
      writeFileSync(shortFile, randomBytes(16).toString("hex"), "utf8");
      const broken = new LocalEnvelopeCipher({ kekId: "agentvisor-kek", masterKeyFile: shortFile });

      await expect(broken.seal("secret", AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });
  });

  describe("TC-CRED-OUT-KMS-7 base64 主密钥", () => {
    it("主密钥写成 base64 也能读懂（运维两种写法都常见）", async () => {
      const b64File = join(dir, "kek.b64");
      writeFileSync(b64File, randomBytes(32).toString("base64"), "utf8");
      const b64Cipher = new LocalEnvelopeCipher({
        kekId: "agentvisor-kek",
        masterKeyFile: b64File,
      });

      const sealed = await b64Cipher.seal("sk_live_ab12_secret", AAD);

      await expect(b64Cipher.open(sealed, AAD)).resolves.toBe("sk_live_ab12_secret");
    });
  });

  describe("TC-CRED-OUT-KMS-8 密钥不落日志", () => {
    it("错误信息里不含主密钥材料", async () => {
      const broken = new LocalEnvelopeCipher({
        kekId: "agentvisor-kek",
        masterKeyFile: join(dir, "missing.hex"),
      });

      const error = await broken.seal("secret", AAD).catch((caught: unknown) => caught);

      expect(String(error)).not.toContain(KEK_MATERIAL);
    });
  });
});
