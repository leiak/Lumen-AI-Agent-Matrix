# 本地密钥材料

> 真源：[密钥与配置](../../../docs/security/secrets-config.md) §4.2 ·
> [环境变量清单](../../../docs/operations/config-env.md) §8 ·
> [本地开发](../../../docs/engineering/local-dev.md) §3

本目录在 compose 里以 **只读** 方式挂载到容器的 `/run/secrets`
（见 `docker-compose.yml` 的 `api` 服务）。

## `kms-master-key`

`KMS_PROVIDER=local` 时，信封加密的 **KEK**（主密钥）来自这个文件。

**KEK 永不离开进程**——它只是本地环境里"扮演" KMS 的角色。信封结构（密文格式、
`kek_id` 语义、轮换行为）与生产走 Vault Transit 时**完全一致**，所以本地跑出来的
密文结构可以拿去做生产回归。

### 生成

```bash
# 在 deploy/compose/ 下执行
openssl rand -base64 32 > secrets/kms-master-key
chmod 600 secrets/kms-master-key
```

### 约束

- 必须是 **32 字节**（AES-256 的 KEK 长度）。长度不对时封解会失败。
- 文件**不存在**时进程**仍能启动**（主密钥是**按操作**读取的，不是启动时读取），
  但**第一次封解出向凭证时**才报错——这是刻意的：规则 **SC-15** 要求密钥服务不可用
  时**不得降级硬解**，所以宁可在用的时候失败，也不静默降级。
- **不要提交到版本库**。`.gitignore` 已排除 `deploy/compose/secrets/` 下的密钥文件
  （本 README 除外）。

### 换密钥（模拟 KEK 轮换）

直接覆盖文件即可：

```bash
openssl rand -base64 32 > secrets/kms-master-key
```

旧密文**解不开了**——除非它记录了 `kek_id` 且旧 KEK 仍在 `KMS_VAULT_TRANSIT_KEY`
轮换链上（本地实现只持有一把 KEK，无法复现生产的 KEK 链）。**本地换密钥等于清空
所有出向凭证**，仅供开发调试。

生产环境的 KEK 轮换流程见 [密钥管理 §4.4](../../../docs/engineering/secrets-management.md)。
