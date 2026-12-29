/** Hash routing ("#/read/<id>?page=3"): works on any static host and without a connection. */

import { useSyncExternalStore } from "react";

export interface Route {
  path: string;
  query: string;
  anchor: string;
}
function parse(hash: string): Route {
  const [, path = "/", query = "", anchor = ""] = /^#(\/[^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(hash) ?? [];
  return { path, query, anchor };
}

let current = parse(typeof window === "undefined" ? "" : window.location.hash);
const subscribe = (changed: () => void) => {
  const update = () => {
    const { hash } = window.location;
    if (hash && !hash.startsWith("#/")) return; // links inside the page, such as "Skip to content"
    current = parse(hash);
    changed();
  };
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
};
export const useRoute = () => useSyncExternalStore(subscribe, () => current);

export function navigate(href: string, replace = false) {
  if (replace) window.location.replace(`#${href}`);
  else window.location.hash = href;
}
