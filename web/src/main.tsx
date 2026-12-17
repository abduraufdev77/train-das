import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

// the phone app carries its fonts (the web loads them from Google Fonts) and a compact driver display
if (import.meta.env.MODE === "app") {
  document.documentElement.classList.add("in-app");
  import("./app/fonts.css");
  import("./app/compact.css");
}

createRoot(document.getElementById("root")!).render(<App />);
