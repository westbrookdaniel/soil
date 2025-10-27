import { signal } from "./reactive";
import { render } from "./renderer";
import { Suspense, ErrorBoundary } from "./components";

const [id, setId] = signal(1);

const [user] = signal(async () => {
  const res = await fetch(`https://jsonplaceholder.typicode.com/users/1`);
  await new Promise((r) => setTimeout(r, 500));
  if (!res.ok) throw new Error("Failed user");
  return res.json() as Promise<{ name: string }>;
});

const [post] = signal(async () => {
  const res = await fetch(`https://jsonplaceholder.typicode.com/posts/${id()}`);
  await new Promise((r) => setTimeout(r, 500));
  if (!res.ok) throw new Error("Failed post " + id());
  return res.json() as Promise<{ id: number; title: string }>;
});

function UserCard() {
  return {
    tag: "div",
    children: [
      { tag: "h3", children: ["User"] },
      // reading async value throws Promise first time, then returns value
      () => `Name: ${user().name}`,
    ],
  };
}

function PostCard() {
  return {
    tag: "div",
    children: [
      { tag: "h3", children: ["Post"] },
      () => `#${post().id}: ${post().title}`,
    ],
  };
}

function Controls() {
  return {
    tag: "div",
    children: [
      {
        tag: "button",
        onClick: () => setId(Math.max(1, id() - 1)),
        children: ["Prev"],
      },
      { tag: "button", onClick: () => setId(id() + 1), children: ["Next"] },
      { tag: "span", children: [() => ` id=${id()}`] },
    ],
  };
}

function App() {
  return ErrorBoundary({
    fallback: (err) => ({
      tag: "div",
      children: [`Oops: ${String(err?.message ?? err)}`],
    }),
    children: [
      Controls,
      Suspense({
        fallback: { tag: "div", children: ["Loading..."] },
        children: [UserCard, PostCard],
      }),
    ],
  });
}

render(App, document.getElementById("app")!);
