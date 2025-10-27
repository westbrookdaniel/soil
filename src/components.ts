import type { NodeSpec, SuspenseSpec, ErrorBoundarySpec } from "./renderer";

export function Suspense(props: {
  fallback: NodeSpec;
  children: NodeSpec[];
}): SuspenseSpec {
  return { Suspense: true, fallback: props.fallback, children: props.children };
}

export function ErrorBoundary(props: {
  fallback: (err: any) => NodeSpec | NodeSpec;
  children: NodeSpec[];
}): ErrorBoundarySpec {
  return {
    ErrorBoundary: true,
    fallback: props.fallback,
    children: props.children,
  };
}
