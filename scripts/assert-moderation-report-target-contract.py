#!/usr/bin/env python3
"""Compare DIS-371 wire models with the real DIS-370 Servers consumer."""

import json
import subprocess
import sys
from pathlib import Path

EXPECTED_REQUEST_FIELDS = {"server_id", "channel_id", "message_id"}
EXPECTED_RESPONSE_FIELDS = {
    "server_id",
    "channel_id",
    "message_id",
    "author_user_id",
    "message_created_at",
}


def _run(command: list[str], cwd: Path) -> str:
    """Run one bounded repository command and retain only its ordinary output."""
    completed = subprocess.run(
        command,
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
        timeout=120,
    )
    return completed.stdout


def _shape(schema: dict[str, object]) -> dict[str, object]:
    """Remove documentation titles while preserving the JSON wire constraints."""
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        raise AssertionError("contract schema has no properties")
    return {
        "additionalProperties": schema.get("additionalProperties"),
        "required": sorted(schema.get("required", [])),
        "properties": {
            name: {key: value for key, value in definition.items() if key in {"type", "format"}}
            for name, definition in properties.items()
        },
    }


def main() -> None:
    """Reject drift, then execute the actual Servers adapter test module."""
    root = Path(__file__).resolve().parents[1]
    sys.path.insert(0, str(root))
    from app.core.internal_service_auth import MESSAGE_REPORT_TARGET_DECISION_PATH
    from app.modules.messages.schemas import (
        MessageReportTargetDecisionRequest,
        MessageReportTargetDecisionResponse,
    )

    if len(sys.argv) != 2:
        raise SystemExit("usage: assert-moderation-report-target-contract.py SERVERS_DIRECTORY")
    servers = Path(sys.argv[1]).resolve()
    consumer = servers / "app/integrations/communications.py"
    consumer_tests = servers / "tests/integrations/test_communications.py"
    if not consumer.is_file() or not consumer_tests.is_file():
        raise SystemExit("the supplied Servers checkout does not contain DIS-370")

    request_schema = MessageReportTargetDecisionRequest.model_json_schema()
    provider_schema = MessageReportTargetDecisionResponse.model_json_schema()
    assert set(request_schema["properties"]) == EXPECTED_REQUEST_FIELDS
    assert set(request_schema["required"]) == EXPECTED_REQUEST_FIELDS
    assert request_schema["additionalProperties"] is False

    consumer_program = """
import json
from app.integrations.communications import (
    MESSAGE_REPORT_TARGET_PATH,
    _MessageReportTargetResponse,
)
print(json.dumps({
    "path": MESSAGE_REPORT_TARGET_PATH,
    "response": _MessageReportTargetResponse.model_json_schema(),
}))
"""
    observed = json.loads(_run(["uv", "run", "python", "-c", consumer_program], servers))
    assert observed["path"] == MESSAGE_REPORT_TARGET_DECISION_PATH
    assert set(provider_schema["properties"]) == EXPECTED_RESPONSE_FIELDS
    assert _shape(provider_schema) == _shape(observed["response"])

    test_output = _run(
        ["uv", "run", "pytest", "-q", "tests/integrations/test_communications.py"],
        servers,
    )
    if "passed" not in test_output:
        raise AssertionError("Servers adapter tests did not report a passing result")
    revision = _run(["git", "rev-parse", "HEAD"], servers).strip()
    print(f"DIS-371 matches the real Servers consumer at {revision}; {test_output.strip()}")


if __name__ == "__main__":
    main()
