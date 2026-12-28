# Contributing to Laterna

Bug reports, ideas, translations and code are all welcome, in English or in French.

## Where to go

- **A question, or help with an install:** [Discussions](https://github.com/LK59/laterna/discussions)
- **A bug or an idea:** [Issues](https://github.com/LK59/laterna/issues/new/choose)
- **A security problem:** [report it privately](SECURITY.md), never in a public issue

## Before writing code

For anything beyond a small fix, open an issue first and say what you have in mind. Some ideas were built and then removed, or
set aside for a reason: [docs/abandons.md](docs/abandons.md) lists them.

## Running it

Everything runs through Docker; Node is not needed on your machine. [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) has the
commands: installing the dependencies, starting the development stack with hot reload, running one test.

The development stack talks to the services you configure. Point it at a test Jellyfin, or set `CINE_BACKGROUND_JOBS=off`, so
that a second copy does not run scheduled work against your real ones.

## Before opening a pull request

Run the same checks as CI, and read the exit code:

```sh
docker run --rm -v "$PWD":/app -w /app node:26-alpine sh -c \
  'set -e; npm run typecheck; npm run lint -- --max-warnings=0; npm test'
```

- **One subject per pull request.** Two small ones are easier to review than a large one.
- **A fix comes with a test** that fails without it, whenever that is possible.
- **Desktop and mobile are two interfaces.** A decision made in one is often made in the other too.
  [DECISIONS.md](DECISIONS.md) (in French) records the shared ones: look there before changing a rule.
- **Displayed text exists in four languages**, in `src/locales/` (`fr`, `en`, `es`, `de`). A translation you are not sure of is
  fine: say so in the pull request.
- **Comments say why**, not what. French and English are both used in the code.
- **Never commit** a `.env` file, the `data/` folder, a key, or a screenshot that shows someone's name or address.

AI-assisted code is accepted; Laterna itself is written that way. You remain responsible for what you submit: read it, run it, and
say in the pull request what you checked yourself.

## Licence

Laterna is under the [GNU AGPL-3.0](LICENSE), and contributions are accepted under the same licence. Your commits keep your name.
