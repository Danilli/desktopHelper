/**
 * Parser + type checker of the reactions condition language (26_contracts/condition-grammar.md).
 *
 * `parseCondition` is used at config load time: any syntax/type error throws a ConditionError and
 * the whole reactions.json is rejected. A parsed condition never fails at runtime (see eval.ts).
 */
import { ConditionError, MAX_CONDITION_LENGTH, type Token, tokenize } from "./lexer";

export { ConditionError, MAX_CONDITION_LENGTH };

export const MAX_DEPTH = 16;
export const MAX_NODES = 200;
export const MAX_REGEX_LENGTH = 80;

export type Ty = "number" | "string" | "bool" | "null";
export type LitValue = number | string | boolean | null;

export type CondNode =
  | { k: "lit"; v: LitValue }
  | { k: "list"; items: LitValue[] }
  | { k: "ref"; name: string }
  | { k: "call"; name: string; args: CondNode[] }
  | { k: "cmp"; op: CmpOp; l: CondNode; r: CondNode; re?: RegExp }
  | { k: "and" | "or"; l: CondNode; r: CondNode }
  | { k: "not"; e: CondNode };

export type CmpOp = "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "not in" | "matches";

/** Reference whitelist: name → possible value types. `counters.<name>` is handled separately. */
const REFS: Record<string, readonly Ty[]> = {
  status: ["string"],
  turn_active: ["bool"],
  pending: ["number"],
  panic: ["bool"],
  offline: ["bool"],
  charge: ["number"],
  state_age_ms: ["number"],
  zone: ["string", "null"],
  action: ["string", "null"],
  trigger: ["string"],
  now: ["number"],
  hour: ["number"],
  weekday: ["number"],
};

const EVENT_KEYS = new Set(["any", "user", "tap", "pat", "pat_end"]);
const ACTION_IDS = new Set(["encourage", "pat", "praise", "rest", "call", "stop_turn", "stop"]);

interface FnSig {
  args: Array<"key" | "number">;
  ret: Ty;
}
const FUNCS: Record<string, FnSig> = {
  count: { args: ["key"], ret: "number" },
  recent: { args: ["key", "number"], ret: "number" },
  since_last: { args: ["key"], ret: "number" },
  chance: { args: ["number"], ret: "bool" },
  min: { args: ["number", "number"], ret: "number" },
  max: { args: ["number", "number"], ret: "number" },
  abs: { args: ["number"], ret: "number" },
};

export interface ParseContext {
  /** Declared zone ids: `count("tap.<zone>")` must name one of them. */
  zones: ReadonlySet<string>;
}

class Parser {
  private i = 0;
  private nodes = 0;
  private depth = 0;
  private readonly toks: Token[];
  private readonly ctx: ParseContext;

  constructor(toks: Token[], ctx: ParseContext) {
    this.toks = toks;
    this.ctx = ctx;
  }

  private peek(): Token {
    return this.toks[this.i] as Token;
  }

  private next(): Token {
    return this.toks[this.i++] as Token;
  }

  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === "op" && t.v === v;
  }

  private isWord(v: string): boolean {
    const t = this.peek();
    return t.t === "ident" && t.v === v;
  }

  private node<T extends CondNode>(n: T): T {
    if (++this.nodes > MAX_NODES) throw new ConditionError(`condition has more than ${MAX_NODES} nodes`);
    return n;
  }

  private enter(): void {
    if (++this.depth > MAX_DEPTH) throw new ConditionError(`condition nested deeper than ${MAX_DEPTH}`);
  }

  private leave(): void {
    this.depth--;
  }

  parseAll(): CondNode {
    const e = this.parseOr();
    const t = this.peek();
    if (t.t !== "eof") throw new ConditionError(`unexpected ${describe(t)} at ${t.pos}`);
    if (!isBool(typeOf(e))) throw new ConditionError("condition must be a boolean expression");
    return e;
  }

  private parseOr(): CondNode {
    this.enter();
    let l = this.parseAnd();
    while (this.isWord("or")) {
      this.next();
      const r = this.parseAnd();
      l = this.node({ k: "or", l, r });
    }
    this.leave();
    return l;
  }

  private parseAnd(): CondNode {
    let l = this.parseNot();
    while (this.isWord("and")) {
      this.next();
      const r = this.parseNot();
      l = this.node({ k: "and", l, r });
    }
    return l;
  }

  private parseNot(): CondNode {
    if (this.isWord("not")) {
      // `not in` is a comparison operator and never starts a term; a leading `not` is negation.
      this.next();
      this.enter();
      const e = this.parseNot();
      this.leave();
      if (!isBool(typeOf(e))) throw new ConditionError("`not` needs a boolean operand");
      return this.node({ k: "not", e });
    }
    return this.parsePrimary();
  }

  private parsePrimary(): CondNode {
    if (this.isOp("(")) {
      this.next();
      const e = this.parseOr();
      if (!this.isOp(")")) throw new ConditionError(`expected ")" at ${this.peek().pos}`);
      this.next();
      return e;
    }
    const l = this.parseOperand();
    const op = this.tryCompOp();
    if (op === null) {
      // A bare operand is a condition only when it is boolean (`panic`, `chance(0.2)`).
      if (!isBool(typeOf(l))) {
        throw new ConditionError(`operand at ${this.peek().pos} is not a boolean; add a comparison`);
      }
      return l;
    }
    const r = this.parseOperand(op === "in" || op === "not in");
    return this.checkCmp(op, l, r);
  }

  private tryCompOp(): CmpOp | null {
    const t = this.peek();
    if (t.t === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.v)) {
      this.next();
      return t.v as CmpOp;
    }
    if (t.t === "ident" && t.v === "in") {
      this.next();
      return "in";
    }
    if (t.t === "ident" && t.v === "matches") {
      this.next();
      return "matches";
    }
    if (t.t === "ident" && t.v === "not") {
      const n = this.toks[this.i + 1];
      if (n && n.t === "ident" && n.v === "in") {
        this.i += 2;
        return "not in";
      }
    }
    return null;
  }

  private checkCmp(op: CmpOp, l: CondNode, r: CondNode): CondNode {
    const lt = typeOf(l);
    const rt = typeOf(r);
    let re: RegExp | undefined;
    if (op === "in" || op === "not in") {
      if (r.k !== "list") throw new ConditionError(`\`${op}\` needs a list literal on the right`);
      for (const item of r.items) {
        if (!overlap(lt, [litType(item)])) {
          throw new ConditionError(`\`${op}\` list item ${JSON.stringify(item)} does not match the left type`);
        }
      }
    } else if (op === "matches") {
      if (!lt.includes("string")) throw new ConditionError("`matches` needs a string on the left");
      if (r.k !== "lit" || typeof r.v !== "string") {
        throw new ConditionError("`matches` needs a string literal pattern on the right");
      }
      if (r.v.length > MAX_REGEX_LENGTH) throw new ConditionError(`regex longer than ${MAX_REGEX_LENGTH}`);
      try {
        re = new RegExp(r.v);
      } catch {
        throw new ConditionError(`invalid regex ${JSON.stringify(r.v)}`);
      }
    } else if (op === "==" || op === "!=") {
      if (r.k === "list" || !overlap(lt, rt)) {
        throw new ConditionError(`cannot compare ${lt.join("|")} ${op} ${rt.join("|")}`);
      }
    } else if (!isNumber(lt) || !isNumber(rt)) {
      throw new ConditionError(`\`${op}\` compares numbers only`);
    }
    return this.node({ k: "cmp", op, l, r, ...(re ? { re } : {}) });
  }

  private parseOperand(allowList = false): CondNode {
    const t = this.next();
    if (t.t === "num") return this.node({ k: "lit", v: t.v });
    if (t.t === "str") return this.node({ k: "lit", v: t.v });
    if (t.t === "op" && t.v === "[") {
      if (!allowList) throw new ConditionError(`list literal is allowed only after \`in\` (at ${t.pos})`);
      const items: LitValue[] = [];
      if (!this.isOp("]")) {
        for (;;) {
          items.push(this.parseLiteral());
          if (this.isOp(",")) {
            this.next();
            continue;
          }
          break;
        }
      }
      if (!this.isOp("]")) throw new ConditionError(`expected "]" at ${this.peek().pos}`);
      this.next();
      return this.node({ k: "list", items });
    }
    if (t.t === "ident") {
      if (t.v === "true") return this.node({ k: "lit", v: true });
      if (t.v === "false") return this.node({ k: "lit", v: false });
      if (t.v === "null") return this.node({ k: "lit", v: null });
      if (this.isOp("(")) return this.parseCall(t.v, t.pos);
      return this.parseRef(t.v, t.pos);
    }
    throw new ConditionError(`unexpected ${describe(t)} at ${t.pos}`);
  }

  private parseLiteral(): LitValue {
    const t = this.next();
    if (t.t === "num" || t.t === "str") return t.v;
    if (t.t === "ident" && t.v === "true") return true;
    if (t.t === "ident" && t.v === "false") return false;
    if (t.t === "ident" && t.v === "null") return null;
    throw new ConditionError(`list items must be literals (at ${t.pos})`);
  }

  private parseRef(first: string, pos: number): CondNode {
    let name = first;
    while (this.isOp(".")) {
      this.next();
      const part = this.next();
      if (part.t !== "ident") throw new ConditionError(`expected a name after "." at ${part.pos}`);
      name += `.${part.v}`;
    }
    if (name in REFS) return this.node({ k: "ref", name });
    if (/^counters\.[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return this.node({ k: "ref", name });
    throw new ConditionError(`unknown reference \`${name}\` at ${pos}`);
  }

  private parseCall(name: string, pos: number): CondNode {
    const sig = FUNCS[name];
    if (!sig) throw new ConditionError(`unknown function \`${name}\` at ${pos}`);
    this.next(); // (
    const args: CondNode[] = [];
    if (!this.isOp(")")) {
      for (;;) {
        args.push(this.parseOperand());
        if (this.isOp(",")) {
          this.next();
          continue;
        }
        break;
      }
    }
    if (!this.isOp(")")) throw new ConditionError(`expected ")" at ${this.peek().pos}`);
    this.next();
    if (args.length !== sig.args.length) {
      throw new ConditionError(`\`${name}\` takes ${sig.args.length} argument(s), got ${args.length}`);
    }
    sig.args.forEach((want, idx) => {
      const a = args[idx] as CondNode;
      if (want === "key") this.checkEventKey(name, a);
      else if (!isNumber(typeOf(a))) throw new ConditionError(`\`${name}\` argument ${idx + 1} must be a number`);
    });
    if (name === "chance") {
      const a = args[0] as CondNode;
      if (a.k === "lit" && typeof a.v === "number" && (a.v < 0 || a.v > 1)) {
        throw new ConditionError("chance(p) needs 0 <= p <= 1");
      }
    }
    return this.node({ k: "call", name, args });
  }

  private checkEventKey(fn: string, a: CondNode): void {
    if (a.k !== "lit" || typeof a.v !== "string") {
      throw new ConditionError(`\`${fn}\` needs a string literal event key`);
    }
    const key = a.v;
    if (EVENT_KEYS.has(key)) return;
    if (key.startsWith("tap.") && this.ctx.zones.has(key.slice(4))) return;
    if (key.startsWith("action.") && ACTION_IDS.has(key.slice(7))) return;
    throw new ConditionError(`unknown event key ${JSON.stringify(key)}`);
  }
}

function describe(t: Token): string {
  return t.t === "eof" ? "end of expression" : `\`${"v" in t ? String(t.v) : ""}\``;
}

function litType(v: LitValue): Ty {
  if (v === null) return "null";
  if (typeof v === "number") return "number";
  if (typeof v === "string") return "string";
  return "bool";
}

const overlap = (a: readonly Ty[], b: readonly Ty[]): boolean => a.some((t) => b.includes(t));
const isBool = (t: readonly Ty[]): boolean => t.length === 1 && t[0] === "bool";
const isNumber = (t: readonly Ty[]): boolean => t.length === 1 && t[0] === "number";

export function typeOf(n: CondNode): readonly Ty[] {
  switch (n.k) {
    case "lit":
      return [litType(n.v)];
    case "list":
      return ["string"]; // only meaningful as the right side of `in`; never used as a value
    case "ref":
      return REFS[n.name] ?? ["number"];
    case "call":
      return [(FUNCS[n.name] as FnSig).ret];
    default:
      return ["bool"];
  }
}

/** Parses and type-checks one condition. Throws ConditionError. */
export function parseCondition(src: string, ctx: ParseContext): CondNode {
  return new Parser(tokenize(src), ctx).parseAll();
}
