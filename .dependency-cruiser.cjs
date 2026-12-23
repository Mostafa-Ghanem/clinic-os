module.exports = {
  forbidden: [
    {
      name: "web-cannot-import-api-or-db",
      severity: "error",
      from: { path: "^apps/web/" },
      to: { path: "^apps/api/|^packages/db/" },
    },
    {
      name: "api-cannot-import-web-i18n-or-ui",
      severity: "error",
      from: { path: "^apps/api/" },
      to: { path: "^apps/web/|^packages/i18n/|^packages/ui/" },
    },
    {
      name: "shared-cannot-import-other-workspaces",
      severity: "error",
      from: { path: "^packages/shared/" },
      to: { path: "^apps/|^packages/db/|^packages/i18n/|^packages/ui/" },
    },
    {
      name: "db-cannot-import-other-workspaces",
      severity: "error",
      from: { path: "^packages/db/" },
      to: { path: "^apps/|^packages/shared/|^packages/i18n/|^packages/ui/" },
    },
    {
      name: "i18n-cannot-import-other-workspaces",
      severity: "error",
      from: { path: "^packages/i18n/" },
      to: { path: "^apps/|^packages/shared/|^packages/db/|^packages/ui/" },
    },
    {
      name: "ui-can-only-import-i18n",
      severity: "error",
      from: { path: "^packages/ui/" },
      to: { path: "^apps/|^packages/shared/|^packages/db/|^packages/ui/" },
    },
    {
      name: "routes-cannot-import-repositories",
      severity: "error",
      from: { path: "routes[.]ts$" },
      to: { path: "repo[.]ts$" },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["types", "import", "node", "default"],
      extensions: [".ts", ".tsx", ".js", ".jsx", ".json"],
    },
    doNotFollow: { path: "node_modules" },
    exclude: {
      path: "(?:^|/)(?:\\.turbo|dist|coverage|test-results|playwright-report|fixtures|test-fixtures|__fixtures__)(?:/|$)",
    },
  },
}
