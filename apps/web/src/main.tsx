import { AtlasThemeProvider } from "./app/AtlasThemeProvider";
import { Snackbar } from "./components/Snackbar";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import React from "react";
import ReactDOM from "react-dom/client";
import { queryClient } from "./app/query-client";
import { router } from "./app/router";
import "bootstrap/dist/css/bootstrap.min.css";
import "bootstrap-icons/font/bootstrap-icons.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";
import "./dark-theme.css";
import "./ui-consistency.css";
import "./form-fields.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AtlasThemeProvider>
        <RouterProvider router={router} />
        <Snackbar />
      </AtlasThemeProvider>
    </QueryClientProvider>
  </React.StrictMode>
);
