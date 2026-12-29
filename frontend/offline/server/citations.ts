/** CSL-JSON → APA 7, MLA 9, BibTeX. Port of backend services/citations.py. */

import type { Citation, Csl, CslName } from "@/lib/api";

import { ApiProblem } from "./http";

const MONTHS = "Jan. Feb. Mar. Apr. May June July Aug. Sept. Oct. Nov. Dec.".split(" ");
const MONTHS_FULL = "January February March April May June July August September October November December".split(" ");
const ALIASES: Record<string, string> = {
  "journal-article": "article-journal", article: "article-journal", "book-chapter": "chapter", "proceedings-article": "chapter",
  "paper-conference": "chapter", monograph: "book", "edited-book": "book", "reference-book": "book", "posted-content": "report",
  dissertation: "thesis", web: "webpage", "post-weblog": "webpage",
}; // prettier-ignore
const typeOf = (c: Csl) => ALIASES[c.type ?? "book"] ?? c.type ?? "book";
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
const authorsOf = (c: Csl) => (c.author ?? []).filter((a) => a.family || a.literal);
const family = (a: CslName) => a.family || a.literal || "";
const editors = (c: Csl) => (c.editor as CslName[] | undefined) ?? [];
const initials = (given = "") =>
  given
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.split("-").filter(Boolean).map((s) => `${s[0]}.`).join("-"))
    .join(" ");
const dateParts = (c: Csl) => (c.issued?.["date-parts"]?.[0] ?? []).map(Number).filter((n) => Number.isInteger(n));
const year = (c: Csl) => String(dateParts(c)[0] ?? "n.d.");
const end = (s: string) => (!s || /[.?!]$/.test(s) ? s : `${s}.`);
const doiUrl = (c: Csl) => (c.DOI ? `https://doi.org/${c.DOI.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}` : str(c.URL));

function sentenceCase(title: string): string {
  let start = true;
  return title
    .split(" ")
    .map((w) => {
      const own = start ? w.slice(0, 1).toUpperCase() + w.slice(1) : w.slice(1) !== w.slice(1).toLowerCase() ? w : w.toLowerCase();
      start = /[:?!]$/.test(w);
      return own;
    })
    .join(" ");
}

function apaNames(authors: CslName[]): string {
  const names = authors.map((a) => a.literal || [a.family, initials(a.given)].filter(Boolean).join(", "));
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 20) return `${names.slice(0, -1).join(", ")}, & ${names.at(-1)}`;
  return `${names.slice(0, 19).join(", ")}, . . . ${names.at(-1)}`;
}

export function apa(c: Csl): string {
  const t = typeOf(c);
  const authors = apaNames(authorsOf(c));
  const p = dateParts(c);
  let date = year(c);
  if (["article-newspaper", "article-magazine", "webpage"].includes(t) && p.length >= 2) date += `, ${MONTHS_FULL[p[1] - 1]}${p[2] ? ` ${p[2]}` : ""}`;
  const title = sentenceCase(str(c.title));
  const container = str(c["container-title"]);
  const link = doiUrl(c);
  const pages = str(c.page).replaceAll("-", "–");
  let body: string;
  if (t.startsWith("article")) {
    let tail = container ? `*${container}*` : "";
    if (c.volume) tail += `, *${c.volume}*`;
    if (c.issue) tail += `(${c.issue})`;
    if (pages) tail += `, ${pages}`;
    body = tail ? `${end(title)} ${end(tail)}` : end(title);
  } else if (t === "chapter") {
    const eds = editors(c);
    const by = eds.length ? `In ${eds.map((e) => `${initials(e.given)} ${family(e)}`.trim()).join(" & ")} (Ed${eds.length > 1 ? "s" : ""}.), ` : "In ";
    body = `${end(title)} ${by}*${container}*${pages ? ` (pp. ${pages})` : ""}.`;
    if (c.publisher) body += ` ${end(c.publisher)}`;
  } else if (t === "webpage") {
    body = `*${title}*.`;
    if (container && !authors.includes(container)) body += ` ${end(container)}`;
  } else {
    body = `*${title}*${c.edition ? ` (${c.edition} ed.)` : ""}.`;
    if (c.publisher) body += ` ${end(c.publisher)}`;
  }
  if (!authors) return `${body.replace(/\.+$/, "")} (${date}). ${link}`.trim();
  return `${end(authors)} (${date}). ${body} ${link}`.trim();
}

export function mla(c: Csl): string {
  const t = typeOf(c);
  const a = authorsOf(c);
  let names = "";
  if (a[0]?.literal) names = a[0].literal;
  else if (a.length) {
    const first = [a[0].family, a[0].given].filter(Boolean).join(", ");
    names = a.length === 1 ? first : a.length === 2 ? `${first}, and ${`${a[1].given ?? ""} ${family(a[1])}`.trim()}` : `${first}, et al`;
  }
  const title = str(c.title);
  const p = dateParts(c);
  const date = p.length ? `${p[2] ? `${p[2]} ` : ""}${p[1] ? `${MONTHS[p[1] - 1]} ` : ""}${p[0]}` : "";
  const parts = names ? [end(names)] : [];
  const elems: string[] = [];
  if (t.startsWith("article") || t === "chapter" || t === "webpage") {
    parts.push(`“${end(title)}”`);
    if (c["container-title"]) elems.push(`*${str(c["container-title"])}*`);
    if (t === "chapter" && editors(c).length) elems.push(`edited by ${editors(c).map((e) => `${e.given ?? ""} ${family(e)}`.trim()).join(" and ")}`);
    if (c.volume) elems.push(`vol. ${c.volume}`);
    if (c.issue) elems.push(`no. ${c.issue}`);
    if (c.publisher && !t.startsWith("article")) elems.push(c.publisher);
    if (date) elems.push(date);
    if (c.page) {
      const pg = str(c.page).replaceAll("-", "–");
      elems.push(`${pg.includes("–") ? "pp" : "p"}. ${pg}`);
    }
    const link = doiUrl(c).replace("https://", "");
    if (link) elems.push(link);
  } else {
    parts.push(`*${title}*.`);
    if (c.edition) elems.push(`${c.edition} ed.`);
    if (c.publisher) elems.push(c.publisher);
    if (p.length) elems.push(String(p[0]));
  }
  if (elems.length) parts.push(end(elems.join(", ")));
  return parts.join(" ");
}

function inTextName(c: Csl, and: string): string {
  const a = authorsOf(c);
  if (!a.length) return `*${str(c.title).slice(0, 40)}*`;
  if (a.length > 2) return `${family(a[0])} et al.`;
  return a.map(family).join(` ${and} `);
}

const ascii = (s: string) => s.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");

export function bibtexKey(c: Csl): string {
  const a = authorsOf(c);
  const word = (ascii(str(c.title)).match(/[A-Za-z]+/g) ?? []).find((w) => w.length > 3) ?? "untitled";
  const y = year(c);
  return `${a.length ? ascii(family(a[0])).toLowerCase() : ""}${y === "n.d." ? "" : y}${word.toLowerCase()}`.replace(/[^A-Za-z0-9]/g, "");
}

const BIB: Record<string, string> = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", chapter: "incollection",
  report: "techreport", thesis: "phdthesis", webpage: "misc", book: "book",
}; // prettier-ignore
const escape = (s: unknown) => String(s).replace(/([&%$#_{}])/g, "\\$1");

export function bibtex(c: Csl, key?: string | null): string {
  const kind = BIB[typeOf(c)] ?? "misc";
  const fields: [string, string][] = [];
  const a = authorsOf(c);
  if (a.length) fields.push(["author", a.map((x) => x.literal || [x.family, x.given].filter(Boolean).join(", ")).join(" and ")]);
  if (c.title) fields.push(["title", `{${escape(c.title)}}`]);
  if (c["container-title"]) fields.push([kind === "article" ? "journal" : "booktitle", escape(c["container-title"])]);
  const rest = { volume: "volume", issue: "number", page: "pages", publisher: "publisher", "publisher-place": "address", edition: "edition", DOI: "doi", URL: "url" };
  for (const [from, to] of Object.entries(rest)) {
    const v = c[from];
    if (!v) continue;
    fields.push([to, from === "DOI" || from === "URL" ? String(v) : from === "page" ? escape(String(v).replace(/[–-]+/g, "--")) : escape(v)]);
  }
  if (dateParts(c).length) fields.push(["year", year(c)]);
  return `@${kind}{${key || bibtexKey(c)},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")}\n}`;
}

export const formatted = (c: Csl, key: string | null): Citation["formatted"] => ({
  apa: apa(c),
  mla: mla(c),
  bibtex: bibtex(c, key),
  apa_in_text: `(${inTextName(c, "&")}, ${year(c)})`,
  mla_in_text: `(${inTextName(c, "and")})`,
});

export function bibliography(items: { csl: Csl; bibtex_key: string | null }[], style: string): string {
  if (style === "bibtex") return items.map((i) => bibtex(i.csl, i.bibtex_key)).join("\n\n") + (items.length ? "\n" : "");
  const key = (c: Csl) => [(authorsOf(c).length ? family(authorsOf(c)[0]) : str(c.title)).toLowerCase(), year(c)];
  const sorted = items.map((i) => i.csl).sort((a, b) => key(a)[0].localeCompare(key(b)[0]) || key(a)[1].localeCompare(key(b)[1]));
  return `## ${style === "apa" ? "References" : "Works Cited"}\n\n${sorted.map(style === "apa" ? apa : mla).join("\n\n")}\n`;
}

function nameFrom(s: string): CslName {
  if (s.includes(",")) {
    const [f, ...g] = s.split(",");
    return { family: f.trim(), given: g.join(",").trim() };
  }
  const parts = s.trim().split(/\s+/);
  return parts.length === 1 ? { family: parts[0] } : { family: parts.at(-1), given: parts.slice(0, -1).join(" ") };
}

export function fromDocument(title: string, author: string | null, creationDate?: unknown): Csl {
  const csl: Csl = { type: "book", title };
  if (author) csl.author = author.split(/;|\band\b|&/).filter((a) => a.trim()).map(nameFrom);
  const y = typeof creationDate === "string" && /(\d{4})/.exec(creationDate);
  if (y) csl.issued = { "date-parts": [[Number(y[1])]] };
  return csl;
}

const KEEP = "type title author editor issued container-title publisher publisher-place volume issue page DOI URL edition ISBN ISSN".split(" ");

/** The only feature that uses the internet, and only when the person asks for a DOI. */
export async function fetchDoi(input: string): Promise<Csl> {
  const doi = input.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/i, "");
  if (!/^10\.\d{4,9}\/\S+$/.test(doi)) throw new ApiProblem(422, "That doesn't look like a DOI (it starts with 10.)");
  let res: Response;
  try {
    res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/vnd.citationstyles.csl+json`);
  } catch {
    throw new ApiProblem(502, "Looking up a DOI needs an internet connection. You can add the source by hand.");
  }
  if (!res.ok) throw new ApiProblem(502, res.status === 404 ? "DOI not found" : `Lookup service answered ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;
  const csl = Object.fromEntries(Object.entries(data).filter(([k]) => KEEP.includes(k))) as Csl;
  for (const k of ["title", "container-title"]) if (Array.isArray(csl[k])) csl[k] = (csl[k] as string[])[0] ?? "";
  if (!csl.issued && data.published) csl.issued = data.published as Csl["issued"];
  csl.type = typeOf(csl);
  return csl;
}
