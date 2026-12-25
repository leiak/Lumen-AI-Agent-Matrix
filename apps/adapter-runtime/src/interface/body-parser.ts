/**
 * 宿主自己的**请求体解析中间件**。
 *
 * ## 为什么不用 NestJS 的默认 body parser
 *
 * 两个理由：
 *
 *   ① **上限要来自配置**（`PLATFORM_MAX_PAYLOAD_BYTES`）。
 *      框架默认是 100KB 硬编码，与平台其它服务的口径不一致。
 *      所以宿主用 `NestFactory.create(..., { bodyParser: false })` 关掉默认解析器，
 *      自己挂一个**上限可配**的解析器。
 *
 *   ② **"请求体不是合法 JSON"必须落 `10002` 而不是 `10001`**（契约 §6）。
 *      body-parser 抛的是 `SyntaxError`，框架会把它包成 `BadRequestException`——
 *      一旦被包成框架异常，我们自己的过滤器就**认不出**它是解析失败，
 *      只能按通用 400 落成 `10001`（"字段不合法"）。
 *      两者排障方向完全不同：`10001` 查平台侧拼装，`10002` 查传输层截断。
 *      所以这里**自己接住**解析错误，直接抛 `PlatformError(INVALID_JSON)`。
 *
 * 本文件属于 `interface` 层：它只做 HTTP 解析与错误翻译，不含业务判断。
 */

import { json, urlencoded, type RequestHandler } from "express";
import { ERROR_CODES, PlatformError } from "@agentvisor/protocol";

/**
 * 造一个"上限可配"的 JSON 请求体解析器。
 *
 * @param limit 请求体字节上限。
 */
export function createJsonBodyParser(limit: number): RequestHandler {
  const parser = json({ limit });
  return (request, response, next) => {
    parser(request, response, (error?: unknown) => {
      if (error !== undefined && error !== null) {
        next(new PlatformError(ERROR_CODES.INVALID_JSON, "请求体不是合法 JSON"));
        return;
      }
      next();
    });
  };
}

/**
 * 造一个"上限可配"的表单请求体解析器。
 *
 * 表单解析失败同样属于"请求体不是合法 JSON"以外的另一种情况——
 * 但它**不是** JSON，契约里没有单独的码，统一按 `10001`（参数不合法）处理。
 */
export function createUrlencodedBodyParser(limit: number): RequestHandler {
  return urlencoded({ extended: true, limit });
}
