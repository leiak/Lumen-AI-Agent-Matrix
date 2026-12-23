"use strict";
/**
 * local/no-missing-request-context
 *
 * 规则：仓储方法（Repository）首参必须是 `ctx: RequestContext`。
 *
 * 依据：docs/engineering/engineering-standards.md §2.3「租户边界」强制点；
 *       docs/domain/tenancy-isolation.md（C-10）。
 * 背景：RLS 对不可见行是**静默过滤**（C-64），越权判定不能依赖"影响行数 = 0"，
 *       必须在查询前拿到租户上下文。
 *
 * 生效范围：
 *   ① 路径中包含 `repositories` / `repository` 目录或 `*.repository.ts` 文件；或
 *   ② 类名以 `Repository` 结尾。
 *
 * 只检查**公开方法**。以下两类不在检查范围内，理由不同：
 *   - **构造器**：它接收的是连接池等基础设施对象，不是租户上下文；
 *   - **`private` / `protected` 内部方法**：它们只在**已经建立租户上下文**的事务内
 *     运行（如 `client.query` 这类拿到 `PoolClient` 的内部步骤）。
 *     真正暴露给应用层的入口方法仍然必须带 `ctx: RequestContext`，
 *     否则应用层就可能在没有租户上下文的情况下触达数据库。
 */

const REPO_PATH = /(^|[\/])(repositories?|.*\.repository)\b/i;
const REPO_CLASS = /Repository$/;
const CTX_TYPE = /^(RequestContext|.*RequestContext)$/;

function isRepositoryFile(filename) {
  return REPO_PATH.test(filename);
}

function typeAnnotationText(param) {
  if (!param || !param.typeAnnotation || !param.typeAnnotation.typeAnnotation) {
    return null;
  }
  const t = param.typeAnnotation.typeAnnotation;
  if (t.type === "TSTypeReference" && t.typeName) {
    if (t.typeName.type === "Identifier") return t.typeName.name;
    if (t.typeName.type === "TSQualifiedName") return t.typeName.right.name;
  }
  return t.type;
}

module.exports = {
  meta: {
    type: "problem",
    docs: {
      description: "仓储方法首参必须是 ctx: RequestContext",
      recommended: true,
    },
    schema: [],
    messages: {
      missing:
        "仓储方法「{{method}}」的首参必须是 `ctx: RequestContext`（C-10 租户边界强制点；仓储方法不得隐式读取租户）。",
      wrongType: "仓储方法「{{method}}」的首参类型必须是 `RequestContext`，当前为 `{{actual}}`。",
    },
  },
  create(context) {
    const filename = context.getFilename() || "";
    const fileIsRepository = isRepositoryFile(filename);
    if (!fileIsRepository) {
      // 仍需检查类名以 Repository 结尾的情况
    }

    return {
      MethodDefinition(node) {
        // 构造器接收的是连接池等基础设施对象，不是租户上下文。
        if (node.kind === "constructor") return;

        // 私有/受保护方法只在已建立租户上下文的事务内运行，不构成对外入口。
        if (node.accessibility === "private" || node.accessibility === "protected") return;

        const cls = node.parent && node.parent.parent;
        const className = cls && cls.id && cls.id.type === "Identifier" ? cls.id.name : "";
        const applies = fileIsRepository || REPO_CLASS.test(className);
        if (!applies) return;

        const method = node.key ? node.key.name : "<unknown>";
        const params = node.value.params || [];

        if (params.length === 0) {
          context.report({ node, messageId: "missing", data: { method } });
          return;
        }
        const first = params[0];
        const annotation = typeAnnotationText(first);
        if (annotation === null) {
          context.report({ node: first, messageId: "missing", data: { method } });
          return;
        }
        if (!CTX_TYPE.test(annotation)) {
          context.report({
            node: first,
            messageId: "wrongType",
            data: { method, actual: annotation },
          });
        }
      },
    };
  },
};
