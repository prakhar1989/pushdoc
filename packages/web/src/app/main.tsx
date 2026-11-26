import "./styles.css";
import { render } from "@solidjs/web";
import { App } from "./App.js";
import { bootPrefetch } from "./lib/data.js";

// Start API requests + the route's page chunk in parallel, before mounting.
bootPrefetch(window.location.pathname, window.location.search);

// Static agent-onboarding text in index.html is only for JS-less fetchers
document.getElementById("agent-onboarding")?.remove();

const root = document.getElementById("root");
if (root) {
  render(() => <App />, root);
}
