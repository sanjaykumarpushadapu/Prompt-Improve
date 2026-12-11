import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ThemeProvider } from "./theme/ThemeProvider";
import "./styles.css";

// App entry point. ThemeProvider wraps App so every component can read/toggle the theme;
// StrictMode double-invokes effects in dev to surface missing cleanups.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>,
);
