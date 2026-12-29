import { useMemo } from "react";

import { navigate, useRoute } from "../../router";

const router = { push: (href: string) => navigate(href), replace: (href: string) => navigate(href, true) };
export const useRouter = () => router;

export function useSearchParams() {
  const { query } = useRoute();
  return useMemo(() => new URLSearchParams(query), [query]);
}
