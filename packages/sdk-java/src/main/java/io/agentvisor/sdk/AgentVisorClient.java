package io.agentvisor.sdk;

import io.agentvisor.sdk.generated.ErrorCode;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/**
 * AgentVisor 平台 API 调用方。
 *
 * <p>依赖约束（ES-13）：只依赖 protocol 层（错误码常量），不依赖 db / tenancy / adapter-sdk。
 */
public final class AgentVisorClient {

    private final String baseUrl;
    private final String token;
    private final HttpClient httpClient;

    public AgentVisorClient(String baseUrl, String token) {
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        this.token = token;
        this.httpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    }

    /**
     * 返回给定码值对应的 HTTP 状态码；未登记时返回 {@code null}。
     */
    public static Integer httpStatusFor(int code) {
        return ErrorCode.httpStatusFor(code);
    }

    /**
     * 发起一次同步调用，返回原始响应体字符串。
     *
     * <p>失败（含非 2xx 与 code 非 0）由调用方按响应体中的 code 判定。
     */
    public String invoke(String projectId, String agentId, String jsonBody) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder()
                .uri(URI.create(this.baseUrl + "/v1/projects/" + projectId + "/agents/" + agentId + "/invocations"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
                .timeout(Duration.ofSeconds(30));
        if (this.token != null) {
            builder.header("Authorization", "Bearer " + this.token);
        }
        HttpResponse<String> response = this.httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        return response.body();
    }
}
