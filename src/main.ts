import { render } from "./renderer";
import { createSignal } from "./reactive";
import { installDevOverlay } from "./dev/overlay";
import { ErrorBoundary, Suspense } from "./components";

// Simple delay helper
const delay = (ms: number) => new Promise((res) => setTimeout(res, ms));

type Todo = { key: string; title: string; done: boolean };

// Signals - some sync, some async
const [count, setCount] = createSignal(0);
const [enabled, setEnabled] = createSignal(true);

// Async list - recomputes based on count
const [todos, refetchTodos] = createSignal(async () => {
  const base = count();
  await delay(300);
  return Array.from({ length: 5 }, (_, i) => ({
    key: `${base}-${i}`,
    title: `Item ${base}-${i}`,
    done: (base + i) % 2 === 0,
  })) as Todo[];
});

// Async fancy value that sometimes fails
const [maybeFails, recomputeMaybeFails] = createSignal(async () => {
  const n = count();
  await delay(250);
  if (n % 4 === 3) throw new Error("Simulated failure from async compute");
  return `OK at ${n}`;
});

function Controls() {
  return {
    tag: "div",
    children: [
      { tag: "h3", children: ["Controls"] },
      {
        tag: "div",
        class: "row",
        children: [
          {
            tag: "button",
            onClick: () => setCount(count() + 1),
            children: ["Increment"],
          },
          {
            tag: "button",
            onClick: () => setCount(Math.max(0, count() - 1)),
            children: ["Decrement"],
          },
          {
            tag: "button",
            onClick: () => setEnabled(!enabled()),
            children: [() => (enabled() ? "Disable" : "Enable")],
          },
          {
            tag: "button",
            onClick: () => refetchTodos(),
            children: ["Refetch Todos"],
          },
          {
            tag: "button",
            onClick: () => recomputeMaybeFails(),
            children: ["Retry MaybeFails"],
          },
        ],
      },
      {
        tag: "div",
        class: "small",
        children: ["Try count values like 3, 7, 11 to trigger async error"],
      },
    ],
  };
}

function CounterCard() {
  return {
    tag: "div",
    class: "card",
    style: {
      borderColor: () => (enabled() ? "#1d2430" : "#483b10"),
      background: () => (enabled() ? "#10131a" : "#1a1510"),
      transition: "all .25s ease",
    },
    children: [
      { tag: "h3", children: ["Counter"] },
      { tag: "p", children: [() => `Count: ${count()}`] },
      { tag: "p", children: [() => `Enabled: ${enabled()}`] },
      {
        portal: "#sidebar",
        children: [
          { tag: "div", children: [() => `Sidebar count: ${count()}`] },
        ],
      },
    ],
  };
}

function ListCard() {
  return {
    tag: "div",
    class: "card",
    children: [
      { tag: "h3", children: ["Keyed list with async source"] },
      // Suspense around list
      Suspense({
        fallback: { tag: "div", children: ["Loading todos..."] },
        children: [
          () => ({
            tag: "ul",
            children: todos().map((todo) => ({
              tag: "li",
              key: todo.key,
              style: { opacity: () => (todo.done ? 0.6 : 1) },
              children: [
                {
                  tag: "input",
                  type: "checkbox",
                  checked: todo.done,
                  disabled: true,
                },
                " ",
                todo.title,
              ],
            })),
          }),
        ],
      }),
    ],
  };
}

function MaybeFailsCard() {
  return {
    tag: "div",
    class: "card",
    children: [
      { tag: "h3", children: ["Async signal - may fail"] },
      ErrorBoundary({
        fallback: (e) => ({
          tag: "div",
          style: { color: "#ffb4a3" },
          children: [`Error: ${String(e.message || e)}`],
        }),
        children: [
          Suspense({
            fallback: { tag: "div", children: ["Loading..."] },
            children: [
              { tag: "p", children: [() => `Result: ${maybeFails()}`] },
            ],
          }),
        ],
      }),
    ],
  };
}

function App() {
  return {
    tag: "div",
    children: [
      Controls,
      { children: [CounterCard()] },
      { children: [ListCard()] },
      { children: [MaybeFailsCard()] },
    ],
  };
}

const root = document.getElementById("root")!;
render(App, root);

// Install overlay
installDevOverlay({
  showOutlines: false,
  flashUpdates: false,
  flashMs: 100,
  markAnchors: false,
  slowMoMs: 0,
});
