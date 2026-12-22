/** Lexer of the reactions condition language (grammar: 26_contracts/condition-grammar.md). */

export class ConditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConditionError";
  }
}

export type Token =
  | { t: "num"; v: number; pos: number }
  | { t: "str"; v: string; pos: number }
  | { t: "ident"; v: string; pos: number }
  | { t: "op"; v: string; pos: number }
  | { t: "eof"; pos: number };

export const MAX_CONDITION_LENGTH = 500;

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;

export function tokenize(src: string): Token[] {
  if (src.length > MAX_CONDITION_LENGTH) {
    throw new ConditionError(`condition longer than ${MAX_CONDITION_LENGTH} chars`);
  }
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    const pos = i;
    if (c === '"') {
      // JSON string: find the closing quote honouring backslash escapes, then JSON.parse it.
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) throw new ConditionError(`unterminated string at ${pos}`);
      try {
        out.push({ t: "str", v: JSON.parse(src.slice(i, j + 1)) as string, pos });
      } catch {
        throw new ConditionError(`bad string escape at ${pos}`);
      }
      i = j + 1;
      continue;
    }
    if (DIGIT.test(c) || (c === "-" && DIGIT.test(src[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < src.length && DIGIT.test(src[j] as string)) j++;
      if (src[j] === "." && DIGIT.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && DIGIT.test(src[j] as string)) j++;
      }
      out.push({ t: "num", v: Number(src.slice(i, j)), pos });
      i = j;
      continue;
    }
    if (IDENT_START.test(c)) {
      let j = i + 1;
      while (j < src.length && IDENT_PART.test(src[j] as string)) j++;
      out.push({ t: "ident", v: src.slice(i, j), pos });
      i = j;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === "<=" || two === ">=") {
      out.push({ t: "op", v: two, pos });
      i += 2;
      continue;
    }
    if ("<>()[],.".includes(c)) {
      out.push({ t: "op", v: c, pos });
      i++;
      continue;
    }
    throw new ConditionError(`unexpected character ${JSON.stringify(c)} at ${pos}`);
  }
  out.push({ t: "eof", pos: src.length });
  return out;
}
