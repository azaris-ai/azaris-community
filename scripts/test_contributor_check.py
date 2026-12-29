import unittest

from scripts import contributor_check as check


def comment(login, body, role="NONE"):
    return {"user": {"login": login}, "body": body, "author_association": role}


def commit(login, name="Sam"):
    return {"author": {"login": login} if login else None, "commit": {"author": {"name": name}}}


class ContributorCheckTests(unittest.TestCase):
    asked = check.statement()

    def left(self, commits, comments, role="NONE"):
        return check.missing({"user": {"login": "ada"}, "author_association": role}, commits, comments, self.asked)

    def test_every_author_agrees_from_their_own_account(self):
        commits = [commit("ada"), commit("bo")]
        self.assertEqual(self.left(commits, []), ["ada", "bo"])
        self.assertEqual(self.left(commits, [comment("ada", self.asked)]), ["bo"])
        self.assertEqual(self.left(commits, [comment("ada", "> " + self.asked), comment("bo", "Hi!\n\n" + self.asked)]), [])

    def test_somebody_elses_word_does_not_count(self):
        self.assertEqual(self.left([commit("ada")], [comment("bo", self.asked)]), ["ada"])
        self.assertEqual(self.left([commit("ada")], [comment("ada", "I agree")]), ["ada"])

    def test_a_commit_without_an_account_holds_it_up(self):
        self.assertEqual(self.left([commit(None, "Kim")], [comment("ada", self.asked)]), ["commit author Kim"])

    def test_members_are_left_out(self):
        self.assertEqual(self.left([commit("ada")], [], "MEMBER"), [])
        self.assertEqual(self.left([commit("ada")], [], "CONTRIBUTOR"), ["ada"])

    def test_the_pull_request_form_asks_for_the_same_words(self):
        form = (check.ROOT / ".github/pull_request_template.md").read_text(encoding="utf-8")
        self.assertIn(check.words(self.asked), check.words(form))


if __name__ == "__main__":
    unittest.main()
