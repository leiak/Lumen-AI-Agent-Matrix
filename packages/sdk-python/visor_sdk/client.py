"""平台 API 调用方客户端。"""

from __future__ import annotations

from typing import Any, Dict, Optional

import httpx

from .generated.error_codes import ERROR_CODES


class AgentVisorError(Exception):
    """平台侧失败（code 非 0）时抛出。"""

    def __init__(self, code: int, message: str, details: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details or {}


class AgentVisorClient:
    """AgentVisor 平台 API 调用方。"""

    def __init__(
        self,
        base_url: str,
        token: Optional[str] = None,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _headers(self) -> Dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def invoke(self, project_id: str, agent_id: str, payload: Dict[str, Any]) -> Any:
        """同步调用一个智能体，返回 ``data``；失败抛 :class:`AgentVisorError`。"""
        url = f"{self.base_url}/v1/projects/{project_id}/agents/{agent_id}/invocations"
        response = httpx.post(url, json=payload, headers=self._headers(), timeout=self.timeout)
        envelope = response.json()
        if envelope.get("code") != ERROR_CODES.OK:
            raise AgentVisorError(
                envelope.get("code", 0),
                envelope.get("message", "unknown error"),
                envelope.get("details"),
            )
        return envelope.get("data")
