import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Local use only. deployments/ and results/ live one level up.
  server: { host: "127.0.0.1", fs: { allow: [".."] } },
});
