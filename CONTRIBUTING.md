# Contributing to FireBudget

Thank you for taking the time to help. FireBudget accepts contributions as issues and discussions: bug reports, feature requests and questions. It does not accept code. This page explains how to write a useful report and why the project works this way.

FireBudget is maintained by one developer on a best-effort basis. There is no guaranteed response time, and not every request will be accepted.

## Reporting a bug

Open an issue with the bug report form. Include:

- the FireBudget version, shown under Version in App Settings (the gear at the top of the budget list);
- your macOS version and your Mac's chip (for example M2);
- the steps that lead to the problem, starting from launching the app;
- what you expected to happen and what happened instead;
- any error message, copied as text.

Never attach real financial data: no real transactions, account names, bank or card statements, CSV exports, backups or database files. Issues are public and stay public. Try to reproduce the problem with the sample budget instead: click **New Sample Budget** on the budget list to create one with made-up data. If the problem only appears with your own data, describe its shape (for example "a credit card account with a transfer from a loan account") rather than sharing the data itself. Check screenshots for personal details before posting them.

## Requesting a feature

Open an issue with the feature request form, or start a discussion if the idea is still loose. Describe the problem you have and the workflow you follow today, not the implementation you have in mind. "I pay my rent from two accounts and have to split the transaction by hand every month" is more useful than "add a split button". Say what you do now as a workaround and who else it would help.

## Why there are no pull requests

The project keeps a single copyright holder so that its licensing stays simple. For that reason it does not accept code from outside contributors. Instead, describe the change you want in an issue or discussion, and the maintainer writes the implementation if the request is accepted.

This means:

- Pull requests from outside contributors will be closed with a pointer to this file. Please do not take it personally; it is the same for everyone.
- Code, patches and snippets posted in issues or discussions will not be copied into the codebase. They can still help explain a problem, but the fix will be written from scratch.
- The only pull requests the project uses are dependency updates that Dependabot opens from within the repository. The maintainer reviews and merges them like any other change of their own.

## Building from source and forking

You are free to build, change and run your own copy under the [license](LICENSE). The build steps are in the [README](README.md#build-from-source). Before relying on a change, run the checks from `desktop/`:

```bash
npm run check
```

The budgeting rules the code must keep are in [docs/budgeting-concepts.md](docs/budgeting-concepts.md) and [docs/financial-domain-rules.md](docs/financial-domain-rules.md). Read them before changing anything that touches accounts, transactions, transfers, budgets or imports.

If you distribute a modified version, read [docs/forking.md](docs/forking.md) first. A modified build needs its own name, icon and application identifier, and it must not share the official app's data directory.

## Security issues

Do not report security vulnerabilities in a public issue. Follow [SECURITY.md](SECURITY.md) instead.
