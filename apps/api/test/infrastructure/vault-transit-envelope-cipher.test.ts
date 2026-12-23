/**
 * Vault Transit 信封加密实现测试。
 *
 * 契约依据：
 *   - `docs/security/secrets-config.md` §4.2（信封加密流程：KEK 包裹 DEK、DEK 加密密钥本体、
 *     密文与 `kek_id` 分离以支持 KEK 轮换）；
 *   - `docs/operations/config-env.md` §8（`KMS_PROVIDER=vault`、`KMS_VAULT_*`）；
 *   - 规则 SC-15：KMS 不可用**不得**降级为"用旧缓存硬解"，直接返回 `50007`。
 *
 * ## 关键不变式
 *
 * **业务明文永远不出进程**——发给 Vault 的只有 DEK（数据密钥），
 * 密钥本体在本地用 DEK 加密。这是信封加密的意义所在。
 *
 * 用例编号：TC-CRED-OUT-VAULT-1 ~ TC-CRED-OUT-VAULT-6。
 */

import { ERROR_CODES } from "@agentvisor/protocol";

import { VaultTransitEnvelopeCipher } from "../../src/infrastructure/credentials/vault-transit-envelope-cipher";

const AAD = "tn_01HZY7K9Q2M4N6P8R0T2V4X6Y8:cred_01HZY7K9Q2M4N6P8R0T2V4X6Y8";
const PLAINTEXT = "sk_live_ab12_00112233445566778899aabbccddeeff";

/** 从 `RequestInit` 里取出请求体文本（只处理字符串 / 字节数组）。 */
function bodyText(init?: RequestInit): string {
  const body = init?.body;
  if (typeof body === "string") {
    return body;
  }
  if (body instanceof Uint8Array) {
    return new TextDecoder().decode(body);
  }
  return "";
}

/** 假 Vault：记录请求，按路径回放响应。 */
class FakeVault {
  readonly calls: { url: string; init?: RequestInit }[] = [];
  /** Transit 加密回放：返回固定密文（base64）。 */
  encryptResponse: unknown = { data: { ciphertext: "vault:v1:ZmFrZS13cmFwcGVkLWRlaw==" } };
  decryptResponse: unknown = { data: { plaintext: "" } };
  /** 指定路径上的失败（模拟 500 / 403）。 */
  failOn: { path: string; status: number } | undefined;
  loginResponse: unknown = { auth: { client_token: "hvs.test-token" } };

  readonly fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const href = String(url);
    this.calls.push({ url: href, init });

    if (this.failOn !== undefined && href.includes(this.failOn.path)) {
      return new Response(JSON.stringify({ errors: ["boom"] }), { status: this.failOn.status });
    }
    if (href.includes("/v1/auth/approle/login")) {
      return new Response(JSON.stringify(this.loginResponse), { status: 200 });
    }
    if (href.includes("/transit/encrypt/")) {
      return new Response(JSON.stringify(this.encryptResponse), { status: 200 });
    }
    if (href.includes("/transit/decrypt/")) {
      return new Response(JSON.stringify(this.decryptResponse), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  /** Transit 加密请求体里送出去的 base64（应当是 DEK，不是业务明文）。 */
  encryptedPayload(): string {
    const call = this.calls.find((entry) => entry.url.includes("/transit/encrypt/"));
    const body = bodyText(call?.init);
    return (JSON.parse(body) as { plaintext: string }).plaintext;
  }

  /** Transit 解密请求体里送出去的密文串。 */
  decryptedPayload(): string {
    const call = this.calls.find((entry) => entry.url.includes("/transit/decrypt/"));
    const body = bodyText(call?.init);
    return (JSON.parse(body) as { ciphertext: string }).ciphertext;
  }
}

describe("Vault Transit 信封加密", () => {
  let vault: FakeVault;
  const originalFetch = global.fetch;

  const cipher = (
    options: Partial<{
      addr: string;
      transitKey: string;
      authMethod: "approle" | "token";
      roleId: string;
      secretId: string;
      token: string;
    }> = {},
  ): VaultTransitEnvelopeCipher =>
    new VaultTransitEnvelopeCipher({
      addr: options.addr ?? "http://vault:8200",
      transitKey: options.transitKey ?? "agentvisor-kek",
      authMethod: options.authMethod ?? "token",
      roleId: options.roleId ?? "role-test",
      secretId: options.secretId ?? "secret-test",
      token: options.token ?? "hvs.static-token",
    });

  beforeEach(() => {
    vault = new FakeVault();
    global.fetch = vault.fetch as unknown as typeof global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe("TC-CRED-OUT-VAULT-1 明文不出进程", () => {
    it("发给 Vault 的是 DEK（base64），**不是**业务明文", async () => {
      await cipher().seal(PLAINTEXT, AAD);

      const sent = vault.encryptedPayload();
      expect(sent.length).toBeGreaterThan(0);
      expect(Buffer.from(sent, "base64").toString("utf8")).not.toContain(PLAINTEXT);
    });

    it("落库的密文里不含业务明文", async () => {
      const sealed = await cipher().seal(PLAINTEXT, AAD);

      expect(sealed.ciphertext.toString("utf8")).not.toContain(PLAINTEXT);
    });

    it("kek_id 记的是 Transit key 名（KEK 轮换靠它指路）", async () => {
      const sealed = await cipher({ transitKey: "agentvisor-kek-v2" }).seal(PLAINTEXT, AAD);

      expect(sealed.kek_id).toBe("agentvisor-kek-v2");
    });
  });

  describe("TC-CRED-OUT-VAULT-2 往返", () => {
    it("seal → open 还原出明文（Vault 存住 DEK 再送回来）", async () => {
      const target = cipher();
      const vault2 = vault;

      // 第一次 seal：把 Vault 侧看到的 DEK 记下来。
      let dekBase64 = "";
      const originalFetch = vault2.fetch;
      global.fetch = (async (url: string | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.includes("/transit/encrypt/")) {
          const body = bodyText(init);
          dekBase64 = (JSON.parse(body) as { plaintext: string }).plaintext;
        }
        if (href.includes("/transit/decrypt/")) {
          vault2.decryptResponse = { data: { plaintext: dekBase64 } };
        }
        return originalFetch(url, init);
      }) as unknown as typeof global.fetch;

      const sealed = await target.seal(PLAINTEXT, AAD);

      await expect(target.open(sealed, AAD)).resolves.toBe(PLAINTEXT);
    });

    it("open 时把密文串原样交给 Vault 解密", async () => {
      const target = cipher();
      const sealed = await target.seal(PLAINTEXT, AAD);

      await target.open(sealed, AAD).catch(() => undefined);

      expect(vault.decryptedPayload()).toContain("vault:v1:");
    });
  });

  describe("TC-CRED-OUT-VAULT-3 AAD 绑定", () => {
    it("AAD 不匹配 → 解封失败（50001，数据完整性问题）", async () => {
      const target = cipher();
      let dekBase64 = "";
      const originalFetch = vault.fetch;
      global.fetch = (async (url: string | URL, init?: RequestInit) => {
        const href = String(url);
        if (href.includes("/transit/encrypt/")) {
          dekBase64 = (JSON.parse(bodyText(init)) as { plaintext: string }).plaintext;
        }
        if (href.includes("/transit/decrypt/")) {
          vault.decryptResponse = { data: { plaintext: dekBase64 } };
        }
        return originalFetch(url, init);
      }) as unknown as typeof global.fetch;

      const sealed = await target.seal(PLAINTEXT, AAD);

      await expect(target.open(sealed, "other:other")).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
    });
  });

  describe("TC-CRED-OUT-VAULT-4 密钥服务不可用", () => {
    it("Vault 不可达（网络异常）→ 50007 SECRET_UNAVAILABLE", async () => {
      global.fetch = async () => {
        throw new Error("ECONNREFUSED");
      };

      await expect(cipher().seal(PLAINTEXT, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });

    it("Vault 返回 5xx → 50007 SECRET_UNAVAILABLE", async () => {
      vault.failOn = { path: "/transit/encrypt/", status: 500 };

      await expect(cipher().seal(PLAINTEXT, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });

    it("Vault 返回体不是预期形状 → 50007（不降级、不硬解）", async () => {
      vault.encryptResponse = { nope: true };

      await expect(cipher().seal(PLAINTEXT, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });

    it("错误信息里不含密钥材料", async () => {
      global.fetch = async () => {
        throw new Error("ECONNREFUSED");
      };

      const error = await cipher()
        .seal(PLAINTEXT, AAD)
        .catch((caught: unknown) => caught);

      expect(String(error)).not.toContain(PLAINTEXT);
    });
  });

  describe("TC-CRED-OUT-VAULT-5 认证", () => {
    it("token 方式 → 请求带 X-Vault-Token 头", async () => {
      await cipher({ authMethod: "token", token: "hvs.static-token" }).seal(PLAINTEXT, AAD);

      const call = vault.calls.find((entry) => entry.url.includes("/transit/encrypt/"));
      const headers = call?.init?.headers as Record<string, string> | undefined;
      expect(headers?.["X-Vault-Token"]).toBe("hvs.static-token");
    });

    it("approle 方式 → 先登录换 token，再用 token 调 Transit", async () => {
      await cipher({ authMethod: "approle" }).seal(PLAINTEXT, AAD);

      const urls = vault.calls.map((entry) => entry.url);
      expect(urls[0]).toContain("/v1/auth/approle/login");

      const call = vault.calls.find((entry) => entry.url.includes("/transit/encrypt/"));
      const headers = call?.init?.headers as Record<string, string> | undefined;
      expect(headers?.["X-Vault-Token"]).toBe("hvs.test-token");
    });

    it("登录失败 → 50007", async () => {
      vault.failOn = { path: "/v1/auth/approle/login", status: 403 };

      await expect(cipher({ authMethod: "approle" }).seal(PLAINTEXT, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.SECRET_UNAVAILABLE,
      });
    });
  });

  describe("TC-CRED-OUT-VAULT-6 封装格式", () => {
    it("密文带格式版本头，解封时版本不认识 → 50001", async () => {
      const target = cipher();
      const sealed = await target.seal(PLAINTEXT, AAD);
      const tampered = Buffer.from(sealed.ciphertext);
      tampered[0] = 0x02;

      await expect(target.open({ ...sealed, ciphertext: tampered }, AAD)).rejects.toMatchObject({
        code: ERROR_CODES.INTERNAL_ERROR,
      });
    });

    it("密文格式被破坏（长度不足）→ 50001", async () => {
      const target = cipher();
      const sealed = await target.seal(PLAINTEXT, AAD);

      await expect(
        target.open({ ...sealed, ciphertext: Buffer.from("short") }, AAD),
      ).rejects.toMatchObject({ code: ERROR_CODES.INTERNAL_ERROR });
    });
  });
});
