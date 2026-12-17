#!/usr/bin/env python3

"""Expose one Playwright MCP whose browser mode can be selected at runtime."""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any


MODE_TOOL = "browser_set_mode"
VALID_MODES = {"headless", "visible"}


def emit(message: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(message, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def tool_result(request_id: Any, text: str, *, is_error: bool = False) -> None:
    emit(
        {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "content": [{"type": "text", "text": text}],
                "isError": is_error,
            },
        }
    )


class PlaywrightUpstream:
    def __init__(self, managed_node: tuple[str, str] | None = None) -> None:
        self.managed_node = managed_node
        self.mode = "headless"
        self.process: subprocess.Popen[str] | None = None
        self.initialize_params: dict[str, Any] | None = None

    def _command(self) -> list[str]:
        # Optional operator-owned, already installed entry point. V1's npx
        # behavior is unchanged when absent; no fallback download when explicit.
        cli = os.environ.get("PLAYWRIGHT_MCP_CLI")
        if self.managed_node and not cli:
            raise RuntimeError("Missing managed Playwright CLI")
        if cli:
            if self.managed_node:
                # Recheck on every spawn, including after changing browser mode.
                from managed_runtime import digest, no_links
                node, expected = self.managed_node
                file = Path(node)
                no_links(file)
                if not file.is_absolute() or file.name != 'node' or file.resolve() != file or not file.is_file() or \
                        file.stat().st_uid not in (0, os.getuid()) or file.stat().st_mode & 0o022 or \
                        not os.access(file, os.X_OK) or digest(file) != expected:
                    raise RuntimeError("Managed Playwright Node changed; no fallback")
            else:
                node = shutil.which("node")
            if not node or not Path(cli).is_absolute() or not Path(cli).is_file():
                raise RuntimeError("El entry point Playwright explícito no está disponible")
            command = [node, cli, "--isolated"]
        else:
            npx = shutil.which("npx")
            if not npx:
                raise RuntimeError("npx no está disponible para iniciar @playwright/mcp")
            package = os.environ.get("PLAYWRIGHT_MCP_PACKAGE", "@playwright/mcp@latest")
            command = [npx, "-y", package, "--isolated"]
        if self.mode == "headless":
            command.append("--headless")

        output_dir = os.path.expanduser(
            os.environ.get(
                "PLAYWRIGHT_MCP_OUTPUT_DIR",
                "~/.cache/opencode/playwright-mcp",
            )
        )
        command.extend(["--output-dir", output_dir])

        executable = os.environ.get("PLAYWRIGHT_MCP_EXECUTABLE_PATH", "")
        if executable:
            command.extend(["--executable-path", executable])
        return command

    def start(self) -> None:
        if self.process and self.process.poll() is None:
            return
        self.process = subprocess.Popen(
            self._command(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            bufsize=1,
            start_new_session=True,
        )

    def stop(self) -> None:
        process = self.process
        self.process = None
        if not process or process.poll() is not None:
            return
        try:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=5)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=5)

    def send(self, message: dict[str, Any]) -> None:
        self.start()
        assert self.process and self.process.stdin
        self.process.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
        self.process.stdin.flush()

    def receive(self) -> dict[str, Any]:
        assert self.process and self.process.stdout
        line = self.process.stdout.readline()
        if not line:
            code = self.process.poll()
            raise RuntimeError(f"@playwright/mcp cerró la conexión (exit={code})")
        return json.loads(line)

    def relay_client_response(self, request_id: Any) -> None:
        """Relay client messages until it answers an upstream server request."""
        for line in sys.stdin:
            if not line.strip():
                continue
            message = json.loads(line)
            self.send(message)
            if message.get("id") == request_id and "method" not in message:
                return
        raise RuntimeError(
            "OpenCode cerró la conexión antes de responder una solicitud de Playwright"
        )

    def request(self, message: dict[str, Any]) -> dict[str, Any]:
        self.send(message)
        request_id = message.get("id")
        while True:
            response = self.receive()
            if response.get("id") == request_id:
                return response
            emit(response)
            if "id" in response and "method" in response:
                self.relay_client_response(response["id"])

    def initialize(self, params: dict[str, Any]) -> dict[str, Any]:
        self.initialize_params = params
        response = self.request(
            {
                "jsonrpc": "2.0",
                "id": "playwright-mode-router-initialize",
                "method": "initialize",
                "params": params,
            }
        )
        if "error" in response:
            raise RuntimeError(str(response["error"]))
        self.send(
            {
                "jsonrpc": "2.0",
                "method": "notifications/initialized",
                "params": {},
            }
        )
        return response["result"]

    def switch_mode(self, mode: str) -> bool:
        if mode == self.mode:
            return False
        if mode == "visible" and not (
            os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
        ):
            raise RuntimeError(
                "No hay DISPLAY ni WAYLAND_DISPLAY; el navegador visible no puede abrirse"
            )
        if self.initialize_params is None:
            raise RuntimeError("El MCP todavía no fue inicializado")

        self.stop()
        self.mode = mode
        try:
            self.start()
            self.initialize(self.initialize_params)
        except Exception:
            self.stop()
            self.mode = "headless"
            self.start()
            self.initialize(self.initialize_params)
            raise
        return True


def mode_tool_definition() -> dict[str, Any]:
    return {
        "name": MODE_TOOL,
        "description": (
            "Select Playwright browser mode before starting a browser workflow. "
            "Changing mode closes the current browser and loses its isolated session."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "mode": {
                    "type": "string",
                    "enum": ["headless", "visible"],
                    "description": "Browser mode for subsequent Playwright actions.",
                }
            },
            "required": ["mode"],
            "additionalProperties": False,
        },
    }


def main(managed_node: tuple[str, str] | None = None, *, upstream=None, describe_mode=mode_tool_definition) -> int:
    if upstream is None:
        upstream = PlaywrightUpstream(managed_node)
    elif not managed_node or upstream.managed_node != managed_node:
        raise ValueError("Owner router must retain the managed Node binding")
    try:
        for line in sys.stdin:
            if not line.strip():
                continue
            message = json.loads(line)
            method = message.get("method")

            if method == "initialize":
                try:
                    result = upstream.initialize(message.get("params", {}))
                    emit({"jsonrpc": "2.0", "id": message.get("id"), "result": result})
                except Exception as exc:
                    emit(
                        {
                            "jsonrpc": "2.0",
                            "id": message.get("id"),
                            "error": {"code": -32000, "message": str(exc)},
                        }
                    )
                continue

            if method == "notifications/initialized":
                continue

            if method == "tools/list":
                response = upstream.request(message)
                tools = response.get("result", {}).get("tools")
                if isinstance(tools, list) and not any(
                    tool.get("name") == MODE_TOOL for tool in tools
                ):
                    tools.append(describe_mode())
                emit(response)
                continue

            if method == "tools/call" and message.get("params", {}).get("name") == MODE_TOOL:
                mode = message.get("params", {}).get("arguments", {}).get("mode")
                if mode not in VALID_MODES:
                    tool_result(
                        message.get("id"),
                        "mode debe ser 'headless' o 'visible'",
                        is_error=True,
                    )
                    continue
                try:
                    changed = upstream.switch_mode(mode)
                    state = "cambiado" if changed else "ya estaba seleccionado"
                    tool_result(
                        message.get("id"),
                        f"Modo Playwright {mode}: {state}. Las próximas acciones usarán este modo.",
                    )
                except Exception as exc:
                    tool_result(message.get("id"), str(exc), is_error=True)
                continue

            if "id" in message:
                emit(upstream.request(message))
            else:
                upstream.send(message)
    except (BrokenPipeError, KeyboardInterrupt):
        return 0
    except Exception as exc:
        sys.stderr.write(f"playwright-mode-router: {exc}\n")
        return 1
    finally:
        upstream.stop()
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--managed-node"]:
        if len(sys.argv) != 4:
            raise SystemExit(2)
        raise SystemExit(main((sys.argv[2], sys.argv[3])))
    raise SystemExit(main())
