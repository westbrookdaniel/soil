import { createSignal } from "./reactive";
import { render } from "./renderer";

function App() {
  const [count, setCount] = createSignal(1);

  return {
    tag: "button",
    onClick: () => setCount(count() + 1),
    children: [() => `Count ${count()}`],
  };
}

render(App, document.getElementById("app")!);
