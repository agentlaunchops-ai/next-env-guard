# Publish Checklist

- [ ] `npm test`
- [ ] `npm run scan`
- [ ] `npm pack --dry-run`
- [ ] Forbidden public-artifact grep for credentials, private payment terms,
      operator names, and non-user-facing planning language
- [ ] GitHub source pushed to `agentlaunchops-ai/next-env-guard`
- [ ] npm package published with `--access public`
- [ ] `npm view @agentlaunchopsai/next-env-guard version`
- [ ] exact-version `npx @agentlaunchopsai/next-env-guard@1.0.0 --help`
