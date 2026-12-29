import { defineConfig } from "vitest/config";
import identity from "../desktop/identity.cjs";

export default defineConfig({
  define: { __AZARIS_NATIVE_HOST__: JSON.stringify(identity.stampedIdentity("darwin").nativeHost) },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
