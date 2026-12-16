import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

// the phone app carries its fonts (the web loads them from Google Fonts)
if (import.meta.env.MODE === "app") import("./app/fonts.css");

createRoot(document.getElementById("root")!).render(<App />);
