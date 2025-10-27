import { signal } from "./reactive";
import { render } from "./renderer";

function App() {
  const [count, setCount] = signal(1);

  return {
    tag: "button",
    onClick: () => setCount(count() + 1),
    children: [() => `Count ${count()}`],
  };
}

render(App, document.getElementById("app")!);
