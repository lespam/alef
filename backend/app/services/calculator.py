"""Talking Calculator: a safe arithmetic evaluator (no eval) plus spoken wording.

Grammar (precedence low → high):
    expr   := term (('+' | '-') term)*
    term   := power (('*' | '/') power)*
    power  := unary ('^' power)?             right-associative
    unary  := ('+' | '-') unary | postfix
    postfix:= atom '%'*                       50% = 0.5
    atom   := number | '(' expr ')' | '√' unary | 'sqrt' '(' expr ')'
Accepts ×, ÷, −, and ',' as a decimal mark when no '.' is present ("2,5").
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from decimal import Decimal

WORDS = {
    "en": {
        "+": "plus", "-": "minus", "*": "times", "/": "divided by", "^": "to the power of",
        "%": "percent", "(": "open parenthesis", ")": "close parenthesis",
        "√": "the square root of", "=": "equals", ".": "point", "neg": "negative",
        "error": "Error", "div0": "You cannot divide by zero.",
        "incomplete": "The expression is not complete.", "too_big": "The number is too large.",
        "bad": "That is not a valid expression.",
    },
    "es": {
        "+": "más", "-": "menos", "*": "por", "/": "dividido entre", "^": "elevado a",
        "%": "por ciento", "(": "abre paréntesis", ")": "cierra paréntesis",
        "√": "la raíz cuadrada de", "=": "es igual a", ".": "coma", "neg": "menos",
        "error": "Error", "div0": "No se puede dividir entre cero.",
        "incomplete": "La expresión no está completa.", "too_big": "El número es demasiado grande.",
        "bad": "Esa expresión no es válida.",
    },
}  # fmt: skip

_TOKEN = re.compile(r"\s*(\d+(?:\.\d*)?|\.\d+|sqrt|[-+*/^%()√])")
MAX_LEN = 500


class CalcError(ValueError):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def normalize(expr: str) -> str:
    s = expr.replace("×", "*").replace("÷", "/").replace("−", "-").replace("**", "^")
    s = s.replace("x", "*").replace("X", "*")
    if "," in s and "." not in s:
        s = s.replace(",", ".")
    return s.replace(",", "")  # thousands separators


def tokenize(expr: str) -> list[str]:
    s = normalize(expr)
    if len(s) > MAX_LEN:
        raise CalcError("bad")
    pos, out = 0, []
    while pos < len(s):
        if s[pos:].strip() == "":
            break
        m = _TOKEN.match(s, pos)
        if not m:
            raise CalcError("bad")
        out.append(m.group(1))
        pos = m.end()
    return out


@dataclass
class _Parser:
    toks: list[str]
    i: int = 0

    def peek(self) -> str | None:
        return self.toks[self.i] if self.i < len(self.toks) else None

    def take(self) -> str:
        if self.i >= len(self.toks):
            raise CalcError("incomplete")
        self.i += 1
        return self.toks[self.i - 1]

    def expr(self) -> float:
        v = self.term()
        while self.peek() in ("+", "-"):
            v = v + self.term() if self.take() == "+" else v - self.term()
        return v

    def term(self) -> float:
        v = self.power()
        while self.peek() in ("*", "/"):
            op = self.take()
            rhs = self.power()
            if op == "/" and rhs == 0:
                raise CalcError("div0")
            v = v * rhs if op == "*" else v / rhs
        return v

    def power(self) -> float:
        base = self.unary()
        if self.peek() == "^":
            self.take()
            exp = self.power()
            try:
                return math.pow(base, exp)
            except (OverflowError, ValueError) as exc:
                raise CalcError("too_big" if isinstance(exc, OverflowError) else "bad") from exc
        return base

    def unary(self) -> float:
        if self.peek() in ("+", "-"):
            return -self.unary() if self.take() == "-" else self.unary()
        return self.postfix()

    def postfix(self) -> float:
        v = self.atom()
        while self.peek() == "%":
            self.take()
            v /= 100
        return v

    def atom(self) -> float:
        t = self.take()
        if t == "(":
            v = self.expr()
            if self.take() != ")":
                raise CalcError("bad")
            return v
        if t == "√":
            return _sqrt(self.unary())
        if t == "sqrt":
            if self.take() != "(":
                raise CalcError("bad")
            v = self.expr()
            if self.take() != ")":
                raise CalcError("bad")
            return _sqrt(v)
        try:
            return float(t)
        except ValueError as exc:
            raise CalcError("incomplete" if t in "+-*/^" else "bad") from exc


def _sqrt(v: float) -> float:
    if v < 0:
        raise CalcError("bad")
    return math.sqrt(v)


def evaluate(expr: str) -> float:
    toks = tokenize(expr)
    if not toks:
        raise CalcError("incomplete")
    p = _Parser(toks)
    v = p.expr()
    if p.peek() is not None:
        raise CalcError("bad")
    if math.isinf(v) or math.isnan(v) or abs(v) > 1e15:
        raise CalcError("too_big")
    return v


def format_number(v: float) -> str:
    """Up to 10 significant digits, no trailing zeros, no exponent for normal sizes."""
    if v == 0:
        return "0"
    d = Decimal(repr(round(v, 10 - int(math.floor(math.log10(abs(v)))) - 1)))
    s = format(d.normalize(), "f")
    return "0" if s in ("-0", "") else s


def spoken_expression(expr: str, lang: str = "en") -> str:
    w = WORDS.get(lang.split("-")[0], WORDS["en"])
    try:
        toks = tokenize(expr)
    except CalcError:
        return expr
    out: list[str] = []
    prev: str | None = None
    for t in toks:
        unary_minus = t == "-" and (prev is None or prev in "+-*/^(√")
        if unary_minus:
            out.append(w["neg"])
        elif t[0].isdigit() or t[0] == ".":
            out.append(t.replace(".", f" {w['.']} "))
        else:
            out.append(w.get(t, w["√"] if t == "sqrt" else t))
        prev = t
    return " ".join(x.strip() for x in out if x.strip())


def calculate(expr: str, lang: str = "en") -> dict:
    w = WORDS.get(lang.split("-")[0], WORDS["en"])
    said = spoken_expression(expr, lang)
    try:
        value = evaluate(expr)
    except CalcError as exc:
        return {
            "value": None,
            "display": w["error"],
            "spoken": w[exc.code],
            "expression_spoken": said,
            "error": exc.code,
        }
    display = format_number(value)
    spoken_value = display.replace("-", f"{w['neg']} ", 1) if display.startswith("-") else display
    if "." in spoken_value:
        spoken_value = spoken_value.replace(".", f" {w['.']} ")
    return {
        "value": value,
        "display": display,
        "spoken": f"{said} {w['=']} {spoken_value}",
        "expression_spoken": said,
        "error": None,
    }
