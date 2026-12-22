"""Config patches: fixes that change how the model is prompted, not its weights.

A config patch is a `patch.json`:

    {
      "type": "config_patch",
      "version": 1,
      "task": "sarcasm",
      "system_prompt": "You are an editor who spots irony ...",
      "few_shot": [{"text": "...", "label": "sarcastic"}, ...]
    }

- `system_prompt` is the deployed model's system message. It applies to every
  prompt, the regression set included, so a prompt that wrecks other skills
  fails the regression check like a bad adapter would.
- `few_shot` are worked examples of the bounty's task, in the task's own row
  format. They go before the question as earlier user/assistant turns, for
  the bounty's task only.

Decoding settings are not part of the format: scoring picks the most likely
answer token, so temperature or top-p can't change a score. Answers are
already constrained to the task's choices.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field, replace

from .tasks import Messages, Task

PATCH_TYPE = "config_patch"
PATCH_VERSION = 1
MAX_PATCH_BYTES = 64 * 1024
MAX_SYSTEM_PROMPT_CHARS = 4000
MAX_FEW_SHOT = 16
_KEYS = {"type", "version", "task", "system_prompt", "few_shot"}


class PatchError(ValueError):
    """A config patch is malformed or does not fit the bounty's task."""


@dataclass(frozen=True)
class ConfigPatch:
    task: str
    system_prompt: str | None = None
    few_shot: tuple[dict, ...] = field(default_factory=tuple)

    def to_json(self) -> dict:
        out: dict = {"type": PATCH_TYPE, "version": PATCH_VERSION, "task": self.task}
        if self.system_prompt:
            out["system_prompt"] = self.system_prompt
        if self.few_shot:
            out["few_shot"] = list(self.few_shot)
        return out

    def dumps(self) -> str:
        return json.dumps(self.to_json(), indent=2, ensure_ascii=False, sort_keys=True) + "\n"

    def apply(self, task: Task, with_examples: bool = True) -> Task:
        """The task with this patch applied: same answers, patched prompt.

        `with_examples=False` adds the system prompt only (for other tasks,
        such as the regression set).
        """
        system = self.system_prompt
        shots = self.few_shot if with_examples else ()
        if not system and not shots:
            return task
        base_prompt = task.prompt

        def prompt(ex: dict) -> Messages:
            messages: Messages = []
            if system:
                messages.append({"role": "system", "content": system})
            for shot in shots:
                messages.extend(base_prompt(shot))
                messages.append({"role": "assistant", "content": task.choices[task.gold(shot)]})
            messages.extend(m for m in base_prompt(ex) if m["role"] != "system" or not system)
            return messages

        return replace(task, prompt=prompt)


def parse_patch(raw: bytes | str | dict, task: Task) -> ConfigPatch:
    """Reads and checks a patch for `task`. Raises PatchError."""
    if isinstance(raw, (bytes, str)):
        if len(raw) > MAX_PATCH_BYTES:
            raise PatchError(f"patch.json is larger than {MAX_PATCH_BYTES} bytes")
        try:
            data = json.loads(raw)
        except (ValueError, UnicodeDecodeError) as e:
            raise PatchError("patch.json is not valid JSON") from e
    else:
        data = raw
    if not isinstance(data, dict):
        raise PatchError("patch.json must be an object")
    unknown = set(data) - _KEYS
    if unknown:
        raise PatchError(f"patch.json has unknown fields: {', '.join(sorted(unknown))}")
    if data.get("type") != PATCH_TYPE or data.get("version") != PATCH_VERSION:
        raise PatchError(f"patch.json must have type {PATCH_TYPE!r} and version {PATCH_VERSION}")
    if data.get("task") != task.name:
        raise PatchError(f"patch is for task {data.get('task')!r}, the bounty's task is {task.name!r}")

    system = data.get("system_prompt")
    if system is not None:
        if not isinstance(system, str) or not system.strip():
            raise PatchError("system_prompt must be a non-empty string")
        if len(system) > MAX_SYSTEM_PROMPT_CHARS:
            raise PatchError(f"system_prompt is longer than {MAX_SYSTEM_PROMPT_CHARS} characters")

    shots = data.get("few_shot", [])
    if not isinstance(shots, list) or len(shots) > MAX_FEW_SHOT:
        raise PatchError(f"few_shot must be a list of at most {MAX_FEW_SHOT} examples")
    for i, shot in enumerate(shots, 1):
        if not isinstance(shot, dict):
            raise PatchError(f"few_shot example {i} must be an object")
        try:
            task.prompt(shot)
            task.gold(shot)
        except (KeyError, ValueError, TypeError) as e:
            raise PatchError(f"few_shot example {i} is not a valid {task.name} example: {e}") from e
    if system is None and not shots:
        raise PatchError("a patch needs a system_prompt, few_shot examples, or both")
    return ConfigPatch(task=task.name, system_prompt=system, few_shot=tuple(shots))
