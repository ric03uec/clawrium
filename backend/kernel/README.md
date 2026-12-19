# Clawrium kernel

This directory follows the reference platform's backend boundary without copying its product-specific services:

- `cmd/clawrium-server/` wires the process and registered apps.
- `apps/health/` owns the health HTTP boundary.
- `system/crypto/` owns installation-key lifecycle primitives.
- future apps own their own routes, migrations, queries, and data access; shared system code remains independent of app tables.
