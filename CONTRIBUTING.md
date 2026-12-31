# Contributing to Azaris Community

Thanks for helping. A small team reviews every change, so small and well-tested pull requests get in fastest. Following these rules doesn't guarantee a review or a merge.

## What to send

| Change | What to do |
| --- | --- |
| Bug fix, documentation fix | Open a pull request. For a larger fix, link an issue that shows the bug. |
| Feature, new integration or AI provider, redesign, new dependency, large refactor | Open an issue first and wait for a maintainer to agree. Without that, we may close the pull request. |
| Security problem | Report it privately. See [SECURITY.md](SECURITY.md#report-a-vulnerability). |

You can also help without code: confirm a bug on the latest version, point out a duplicate, or test an open pull request and say what you saw.

## Rules for a pull request

These apply to drafts too.

1. **One problem.** Include the tests and documentation that fix needs. Send cleanup and other fixes separately.
2. **Show that it works.** Say what you did and what you saw. "Tests pass" is not enough.
3. **Show UI changes in pictures.** Every UI change needs before and after screenshots in the pull request, plus a short video if it's about motion. We don't review a UI change without them.
4. **Run the checks.** Run `make setup` once and `make verify` before you submit. Add `make check-mac` if you changed the Mac code. The [developer guide](README.md#developer-guide) has the rest.
5. **Use made-up data** in tests, demos and screenshots. Keep keys, personal data and private Cloud code out.
6. **Say what it costs.** Name anything that gets slower, restarts, is removed or changes by default, and anything you couldn't test.
7. **Agree to the contributor agreement** below, in a comment.
8. **Keep it current.** Have at most three pull requests open, and resolve conflicts with `main`. We may close one that has waited on you for 14 days. You can ask us to reopen it.

## Using AI tools

AI-written code is welcome. You are responsible for it: read it, run it and be able to explain it. Name the tool and model in the pull request. Coding agents must follow [AGENTS.md](AGENTS.md).

Don't send bulk or unreviewed automated pull requests, issues or comments. We close them and may block the account.

## Contributor agreement v1

Azaris Community shares code with paid Azaris Cloud. This agreement lets Azaris LLC use accepted contributions in both products. You keep ownership of your work. The text of a version never changes. A change gets a new number and covers only contributions made under it.

1. **What it covers.** Your contribution is the original work you submit in a pull request for which you accept this agreement: code, documentation, designs, tests and later changes in that pull request. It leaves out material you clearly mark as somebody else’s.
2. **License to everyone.** You offer your contribution to Community under the [project license](LICENSE).
3. **License to Azaris LLC.** You also grant Azaris LLC and its successors a separate worldwide, perpetual, nonexclusive, royalty-free, irrevocable copyright license. It can be transferred with the business and sublicensed through multiple tiers. It covers using, reproducing, modifying, preparing derivative works of, publicly displaying, publicly performing, distributing, hosting and selling your contribution, alone or as part of other work, under any terms, including proprietary terms. That includes paid products and hosted services such as Azaris Cloud, with no duty to publish their source. The Commons Clause does not restrict this separate grant.
4. **Patents.** You grant Azaris LLC, its successors and sublicensees, and the users of their products and services a worldwide, perpetual, nonexclusive, royalty-free, irrevocable patent license to make, have made, use, offer to sell, sell, import and otherwise transfer your contribution and the products and services that include it. It covers the patent claims you can license that your contribution necessarily infringes, alone or combined with Azaris Community or a product or service of Azaris LLC that includes it. It ends for anyone who starts a patent lawsuit claiming that your contribution infringes a patent.
5. **Your right to give it.** You confirm that you may make these grants. If your employer, a client or somebody else owns rights in the work, you have their permission, and you say so in the pull request. Tell us if you learn that any of this was wrong.
6. **Other people’s work.** You name any third-party material and its terms in the pull request. This agreement does not relicense it, nor the separately licensed [Honcho changes](integrations/honcho/README.md). It covers only rights you can grant.
7. **AI tools.** You may use them if their terms allow these grants. Say in the pull request which parts were largely written by one, and check them yourself for copied code and confidential information.

You give your contribution as is, without a warranty. Azaris LLC does not have to accept or use it.

## Recording agreement

Every author of a pull request posts this statement as a comment there, from their own account. Nobody can accept for somebody else.

> I agree to the Azaris Community Contributor Agreement v1 in CONTRIBUTING.md for my contributions to this pull request, and I have the right to make its grants.

The **Contributor agreement** check looks for it. If a company owns the work, somebody who may sign for it writes to [Azaris LLC](mailto:azaris@azaris.ai) first.

Maintainers do not merge an outside contribution, or copy it into Cloud, before every author has agreed and any company permission is on file. Keep the pull request and the comments with the review record. A commit sign-off alone does not establish this agreement.

Contact [Azaris LLC](mailto:azaris@azaris.ai) for company agreements or licensing questions.
