# Contributing

1. Fork the repository and branch from `main`: `feat/<name>`, `fix/<name>`, `docs/<name>`.
2. One logical change per commit, using [Conventional Commits](https://www.conventionalcommits.org/).
3. Run `make check` and make sure it passes.
4. Open a pull request against `main` using the PR template.

CI (`.github/workflows/ci.yml`) runs type-check, ESLint, Prettier, migrations, `bun test` against Postgres, the production build and a dependency audit.

Never commit `.env` files or secret keys. Report vulnerabilities privately to the maintainers.
