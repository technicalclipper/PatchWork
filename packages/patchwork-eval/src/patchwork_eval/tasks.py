"""Task definitions: how to prompt for an example and which answer is right.

Every task is scored as a choice between a fixed set of answers by comparing
the model's next-token probabilities for each answer. No sampling, so the
same model always gets the same score, and anyone can reproduce it.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

Messages = list[dict[str, str]]


@dataclass(frozen=True)
class Task:
    name: str
    #: Answers the model chooses between, in order.
    choices: tuple[str, ...]
    #: Builds the chat messages for one example.
    prompt: Callable[[dict], Messages]
    #: Index into `choices` of the correct answer for one example.
    gold: Callable[[dict], int]


# ---------------------------------------------------------------------------
# Sarcasm detection (the demo bounty)
# Example: {"id": "...", "text": "headline", "label": "sarcastic" | "not_sarcastic"}
# ---------------------------------------------------------------------------

SARCASM_LABELS = ("sarcastic", "not_sarcastic")


def _sarcasm_prompt(ex: dict) -> Messages:
    return [
        {
            "role": "user",
            "content": (
                "Is this news headline sarcastic?\n\n"
                f"Headline: {ex['text']}\n\n"
                "Answer with one word: yes or no."
            ),
        }
    ]


def _sarcasm_gold(ex: dict) -> int:
    if ex["label"] not in SARCASM_LABELS:
        raise ValueError(f"unknown sarcasm label: {ex['label']!r}")
    return 0 if ex["label"] == "sarcastic" else 1


SARCASM = Task(
    name="sarcasm",
    choices=("yes", "no"),
    prompt=_sarcasm_prompt,
    gold=_sarcasm_gold,
)


# ---------------------------------------------------------------------------
# MMLU multiple choice (the general regression check)
# Example: {"id": "...", "subject": "...", "question": "...",
#           "choices": ["...", "...", "...", "..."], "answer": 0-3}
# ---------------------------------------------------------------------------

LETTERS = ("A", "B", "C", "D")


def _mmlu_prompt(ex: dict) -> Messages:
    subject = ex["subject"].replace("_", " ")
    options = "\n".join(f"{letter}. {text}" for letter, text in zip(LETTERS, ex["choices"]))
    return [
        {
            "role": "user",
            "content": (
                f"The following is a multiple choice question about {subject}.\n\n"
                f"{ex['question']}\n{options}\n\n"
                "Answer with the letter of the correct option only."
            ),
        }
    ]


def _mmlu_gold(ex: dict) -> int:
    answer = int(ex["answer"])
    if not 0 <= answer < len(LETTERS):
        raise ValueError(f"MMLU answer out of range: {answer}")
    return answer


MMLU = Task(name="mmlu", choices=LETTERS, prompt=_mmlu_prompt, gold=_mmlu_gold)


TASKS: dict[str, Task] = {t.name: t for t in (SARCASM, MMLU)}


def get_task(name: str) -> Task:
    try:
        return TASKS[name]
    except KeyError:
        raise ValueError(f"unknown task {name!r}; known: {', '.join(TASKS)}") from None
