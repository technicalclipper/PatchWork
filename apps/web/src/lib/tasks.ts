/**
 * The task types an owner can post: the ones the evaluator can score
 * (packages/patchwork-eval tasks.py). Each one says what a data row looks
 * like and checks uploaded JSONL against it. Pure: tested under Node.
 */

export interface TaskType {
  id: "sarcasm" | "mmlu";
  name: string;
  summary: string;
  /** Default scoring prompt shown in the spec (the scorer builds it). */
  prompt: string;
  scorer: string;
  /** One example row, shown in the upload help. */
  example: string;
  /** True if an agent strategy ships for it (strategies/). */
  hasStrategy: boolean;
  validate: (row: unknown) => string | null;
}

const isObj = (r: unknown): r is Record<string, unknown> => typeof r === "object" && r !== null && !Array.isArray(r);

export const TASKS: TaskType[] = [
  {
    id: "sarcasm",
    name: "Yes / no: sarcastic headline",
    summary: "The model reads a headline and answers yes or no. Scored by which answer it finds more likely.",
    prompt: "Is this news headline sarcastic?\n\nHeadline: {text}\n\nAnswer with one word: yes or no.",
    scorer: "choice_accuracy",
    example: '{"id": "ex-1", "text": "area man wins argument with his toaster", "label": "sarcastic"}',
    hasStrategy: true,
    validate: (r) => {
      if (!isObj(r)) return "each line must be a JSON object";
      if (typeof r.text !== "string" || !r.text.trim()) return '"text" must be a non-empty string';
      if (r.label !== "sarcastic" && r.label !== "not_sarcastic") return '"label" must be "sarcastic" or "not_sarcastic"';
      return null;
    },
  },
  {
    id: "mmlu",
    name: "Multiple choice (A–D)",
    summary: "A question with four options; the model answers with a letter.",
    prompt:
      "The following is a multiple choice question about {subject}.\n\n{question}\nA. …\nB. …\nC. …\nD. …\n\nAnswer with the letter of the correct option only.",
    scorer: "choice_accuracy",
    example:
      '{"id": "q-1", "subject": "chemistry", "question": "Which is a noble gas?", "choices": ["Neon", "Iron", "Sodium", "Carbon"], "answer": 0}',
    hasStrategy: false,
    validate: (r) => {
      if (!isObj(r)) return "each line must be a JSON object";
      if (typeof r.question !== "string" || !r.question.trim()) return '"question" must be a non-empty string';
      if (typeof r.subject !== "string") return '"subject" must be a string';
      if (!Array.isArray(r.choices) || r.choices.length !== 4 || !r.choices.every((c) => typeof c === "string"))
        return '"choices" must be four strings';
      if (!Number.isInteger(r.answer) || (r.answer as number) < 0 || (r.answer as number) > 3) return '"answer" must be 0, 1, 2 or 3';
      return null;
    },
  },
];

export function taskType(id: string): TaskType | undefined {
  return TASKS.find((t) => t.id === id);
}

export interface Parsed {
  rows: Record<string, unknown>[];
  /** Problems grouped by message: "\"label\" must be ... (lines 3, 9 and 12 more)". */
  errors: string[];
  /** Lines that failed. */
  bad: number;
}

/** Parses JSONL and checks every row against the task. Blank lines are skipped. */
export function parseJsonl(text: string, task: TaskType, maxErrors = 3): Parsed {
  const rows: Record<string, unknown>[] = [];
  const problems = new Map<string, number[]>();
  let bad = 0;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      row = undefined;
    }
    const problem = row === undefined ? "not valid JSON" : task.validate(row);
    if (problem) {
      bad++;
      problems.set(problem, [...(problems.get(problem) ?? []), i + 1]);
    } else rows.push(row as Record<string, unknown>);
  });
  const errors = [...problems.entries()].slice(0, maxErrors).map(([msg, lines]) => {
    const shown = lines.slice(0, 2).join(", ");
    return `${msg} (line${lines.length > 1 ? "s" : ""} ${shown}${lines.length > 2 ? ` and ${lines.length - 2} more` : ""})`;
  });
  return { rows, errors, bad };
}

/** How the labels split, for a quick sanity check in the UI: {sarcastic: 20, not_sarcastic: 20}. */
export function labelCounts(rows: Record<string, unknown>[], task: TaskType): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) {
    const key = task.id === "sarcasm" ? String(r.label) : "ABCD"[Number(r.answer)] ?? "?";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
