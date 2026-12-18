# Contributing

Thanks for wanting to help. Here is the short version.

1. **Open an issue first.** Describe the bug or idea so we can agree on the approach before you spend time on code.
2. **Keep pull requests small.** One change per PR is easier to review and faster to merge.
3. **Use conventional commits.** For example `fix: handle empty input` or `feat: add dark mode`. PR titles should follow the same style.
4. **Run the project's checks** (see below) before you push.
5. **Be kind.** Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## Development

You need Node 24, pnpm 12, Python 3 and [uv](https://docs.astral.sh/uv/). Work from the repository root.

```sh
pnpm install --frozen-lockfile
node scripts/init-local.mjs
pnpm --filter @sharedmind/api exec wrangler d1 migrations apply DB --local
pnpm dev                 # http://localhost:8787
```

Checks (the same ones CI runs in `.github/workflows/check.yml`):

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:vault
pnpm build
pnpm plugin && git diff --exit-code artifacts   # plugin bundles must be committed
pnpm --filter @sharedmind/web exec playwright install chromium
pnpm --filter @sharedmind/web test:browser
```

## License

By contributing, you agree that your contribution is dual licensed as MIT OR Apache-2.0 (see [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE)), without any additional terms or conditions.
