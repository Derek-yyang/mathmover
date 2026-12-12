import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "react-hooks/immutability": "off",
      "react-hooks/purity": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-*/**",
    "online/.next/**",
    "online/runtime/**",
    "online/public/**",
    "online/next-env.d.ts",
    ".next_stuck_*/**",
    "out/**",
    "site/out/**",
    "site/.next/**",
    "site/next-env.d.ts",
    "build/**",
    "next-env.d.ts",
    "public/vendor/geogebra/**",
  ]),
]);

export default eslintConfig;
