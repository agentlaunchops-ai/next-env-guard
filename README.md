# Next Env Guard

Next Env Guard scans Next.js projects for environment variable exposure mistakes
before they reach browser bundles or CI releases.

It checks for:

- public `NEXT_PUBLIC_` env variable names that look secret-bearing
- client components reading non-public `process.env` keys
- `next.config.js` `env` entries that are bundled into browser code
- tracked non-example dotenv files
- dynamic `process.env` access in client components

## Install

```sh
npm install -g @agentlaunchopsai/next-env-guard
```

## Use

```sh
next-env-guard .
next-env-guard . --json
next-env-guard . --sarif
next-env-guard . --no-fail
npx @agentlaunchopsai/next-env-guard .
```

By default it scans dotenv files, Next.js config files, and JavaScript or
TypeScript source recursively while skipping dependency and generated-output
directories.

## CI

```yaml
name: next-env-guard
on:
  pull_request:
  push:
    branches: [main]

jobs:
  scan:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - run: npx -y @agentlaunchopsai/next-env-guard . --sarif --no-fail > next-env-guard.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: next-env-guard.sarif
```

## Rules

| Rule | Check |
| --- | --- |
| `NEG001` | Public Next.js env variable name looks secret-bearing |
| `NEG002` | Client component reads a non-public `process.env` key |
| `NEG003` | `next.config` `env` value is bundled into browser code |
| `NEG004` | Non-example dotenv file is tracked by git |
| `NEG005` | Client component uses dynamic `process.env` access |

## License

MIT
