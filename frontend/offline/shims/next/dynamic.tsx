import { lazy, Suspense, type ComponentType } from "react";

export default function dynamic<P extends object>(
  load: () => Promise<{ default: ComponentType<P> } | ComponentType<P>>,
  options: { ssr?: boolean; loading?: ComponentType } = {},
) {
  const Lazy = lazy(async () => {
    const m = await load();
    return "default" in m ? m : { default: m };
  }) as unknown as ComponentType<P>;
  const Loading = options.loading;
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={Loading ? <Loading /> : null}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}
