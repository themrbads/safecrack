import "./storage-keys.js"; // must run before anything reads localStorage
import "./polyfill.js"; // must run before web3.js loads
import "./sw-register.js";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./tokens.css";
import "./styles.css";

createRoot(document.getElementById("root")).render(<App />);
