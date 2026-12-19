import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default [
  ...nextVitals,
  ...nextTypescript,
  { ignores: [".next/**", "node_modules/**", "src/design-system/**", "src/lib/utils.ts"] },
  { files: ["scripts/**"], rules: { "@typescript-eslint/no-unused-expressions": "off" } },
  { files: ["**/*.d.ts"], rules: { "@typescript-eslint/no-unused-vars": "off" } },
];
