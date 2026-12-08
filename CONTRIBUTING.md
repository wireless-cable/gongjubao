# Contributing to GongJuBao

The code of GongJuBao is written by Claude, under the direction of the maintainer. Pull requests are welcome.
Each one is reviewed.

Everyone who takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Report a bug

Open a [new issue](https://github.com/wireless-cable/gongjubao/issues/new/choose) and select the bug form. Fill in the
version of the extension, VS Code, Git and your operating system, the steps, what you expected, and what
happened. Remove tokens, passwords and private paths from anything that you paste.

## Propose a feature

Open a [new issue](https://github.com/wireless-cable/gongjubao/issues/new/choose) and select the feature form.
Describe the problem first, then the change that you want.

## Report a security problem

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Report an accessibility barrier

See [ACCESSIBILITY.md](ACCESSIBILITY.md).

## Propose a change

1. Fork the repository and make a branch.
2. Make the change. Add or change the tests for it.
3. Update the documentation as [DEVELOPING.md](DEVELOPING.md) says (the functionality reference and the
   requirements).
4. Run `npm run check`. It must pass. GitHub runs no checks on a pull request, so this local check is the gate
   before every push.
5. Open a pull request. Fill in the checklist in the pull request template.

For the build, the debugger and the tests, read [DEVELOPING.md](DEVELOPING.md).
