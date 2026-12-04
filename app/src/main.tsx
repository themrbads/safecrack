import "./lib/storage-keys"; // must run before anything reads localStorage
import "./lib/polyfill"; // must run before web3.js loads
import "./lib/sw-register";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { makeRouter } from "./app/routes";
import { initAnalytics } from "./lib/analytics";
import { watchErrors } from "./lib/errors";
import { queryClient } from "./state/game";
import "./tokens.css";
import "./styles.css";

watchErrors();
void initAnalytics();

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={makeRouter()} />
      </QueryClientProvider>
    </StrictMode>,
  );
