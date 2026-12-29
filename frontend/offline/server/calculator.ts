/** Talking Calculator. Port of backend services/calculator.py (grammar documented there). */

import type { CalcResult } from "@/lib/api";

const EN = {
  "+": "plus", "-": "minus", "*": "times", "/": "divided by", "^": "to the power of", "%": "percent",
  "(": "open parenthesis", ")": "close parenthesis", "√": "the square root of", "=": "equals", ".": "point", neg: "negative",
  error: "Error", div0: "You cannot divide by zero.", incomplete: "The expression is not complete.",
  too_big: "The number is too large.", bad: "That is not a valid expression.",
}; // prettier-ignore
const ES: typeof EN = {
  "+": "más", "-": "menos", "*": "por", "/": "dividido entre", "^": "elevado a", "%": "por ciento",
  "(": "abre paréntesis", ")": "cierra paréntesis", "√": "la raíz cuadrada de", "=": "es igual a", ".": "coma", neg: "menos",
  error: "Error", div0: "No se puede dividir entre cero.", incomplete: "La expresión no está completa.",
  too_big: "El número es demasiado grande.", bad: "Esa expresión no es válida.",
}; // prettier-ignore

type Code = "div0" | "incomplete" | "too_big" | "bad";
class CalcError extends Error {
  constructor(public code: Code) {
    super(code);
  }
}
const fail = (code: Code): never => {
  throw new CalcError(code);
};

function tokenize(expr: string): string[] {
  let s = expr.replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-").replaceAll("**", "^").replace(/x/gi, "*");
  if (s.includes(",") && !s.includes(".")) s = s.replaceAll(",", ".");
  s = s.replaceAll(",", "");
  if (s.length > 500) fail("bad");
  const re = /\s*(\d+(?:\.\d*)?|\.\d+|sqrt|[-+*/^%()√])/y;
  const out: string[] = [];
  while (s.slice(re.lastIndex).trim()) {
    const m = re.exec(s);
    if (!m) return fail("bad");
    out.push(m[1]);
  }
  return out;
}

function evaluate(toks: string[]): number {
  let i = 0;
  const peek = () => toks[i];
  const take = () => toks[i++] ?? fail("incomplete");
  const sqrt = (v: number) => (v < 0 ? fail("bad") : Math.sqrt(v));
  const close = (v: number) => (take() === ")" ? v : fail("bad"));
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") v = take() === "+" ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = power();
    while (peek() === "*" || peek() === "/") {
      const op = take();
      const rhs = power();
      if (op === "/" && rhs === 0) fail("div0");
      v = op === "*" ? v * rhs : v / rhs;
    }
    return v;
  };
  const power = (): number => {
    const base = unary();
    if (peek() !== "^") return base;
    take();
    const v = Math.pow(base, power());
    return Number.isNaN(v) ? fail("bad") : Number.isFinite(v) ? v : fail(base === 0 ? "bad" : "too_big");
  };
  const unary = (): number => {
    if (peek() !== "+" && peek() !== "-") return postfix();
    return take() === "-" ? -unary() : unary();
  };
  const postfix = (): number => {
    let v = atom();
    while (peek() === "%") {
      take();
      v /= 100;
    }
    return v;
  };
  const atom = (): number => {
    const t = take();
    if (t === "(") return close(expr());
    if (t === "√") return sqrt(unary());
    if (t === "sqrt") return take() === "(" ? sqrt(close(expr())) : fail("bad");
    return /^[\d.]/.test(t) ? Number(t) : fail("+-*/^".includes(t) ? "incomplete" : "bad");
  };
  if (!toks.length) fail("incomplete");
  const v = expr();
  if (peek() !== undefined) fail("bad");
  if (!Number.isFinite(v) || Math.abs(v) > 1e15) fail("too_big");
  return v;
}

/** Up to 10 significant digits, no trailing zeros, no exponent. */
function formatNumber(v: number): string {
  if (v === 0) return "0";
  const digits = Math.min(100, Math.max(0, 9 - Math.floor(Math.log10(Math.abs(v)))));
  const s = Number(v.toPrecision(10)).toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

export function calculate(expression: string, language = "en"): CalcResult {
  const w = language.startsWith("es") ? ES : EN;
  let said = expression;
  try {
    const toks = tokenize(expression);
    said = toks
      .map((t, i) => {
        if (t === "-" && (i === 0 || "+-*/^(√".includes(toks[i - 1]))) return w.neg;
        if (/^[\d.]/.test(t)) return t.replace(".", ` ${w["."]} `).trim();
        return t === "sqrt" ? w["√"] : w[t as "+"];
      })
      .join(" ");
    const value = evaluate(toks);
    const display = formatNumber(value);
    const spoken = display.replace(/^-/, `${w.neg} `).replace(".", ` ${w["."]} `);
    return { value, display, spoken: `${said} ${w["="]} ${spoken}`, expression_spoken: said, error: null };
  } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    return { value: null, display: w.error, spoken: w[e.code], expression_spoken: said, error: e.code };
  }
}
