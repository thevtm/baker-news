# Baker News - Backend

See the [project README](../README.md) for setup, running and tests.

## Credentials

Credentials (for example `database_url`) are stored encrypted with [schluessel](https://www.npmjs.com/package/schluessel),
one file per environment: `credentials.<NODE_ENV>.json.enc`, decrypted by `credentials.<NODE_ENV>.key`.
The keys are committed because this is a local development project. Don't reuse them for anything real.

To edit them (opens `$EDITOR`):

```sh
NODE_ENV=development deno run -A npm:schluessel edit
NODE_ENV=test deno run -A npm:schluessel edit
```

Set the `DATABASE_URL_OVERRIDE` environment variable to use a different database URL without editing the credentials.
