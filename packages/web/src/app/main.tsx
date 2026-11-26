import "./styles.css";
import { render } from "@solidjs/web";
import { App } from "./App.js";

// Static agent-onboarding text in index.html is only for JS-less fetchers
document.getElementById("agent-onboarding")?.remove();

const root = document.getElementById("root");
if (root) {
  render(() => <App />, root);
}
