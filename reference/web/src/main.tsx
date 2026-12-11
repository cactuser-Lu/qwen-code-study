import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("未找到 Web Shell 的 React 容器。");
createRoot(container).render(<App />);
