"""Regression tests for the desktop mastery score using isolated SQLite decks."""

import unittest

from database import Database


class DesktopMasteryTests(unittest.TestCase):
    def setUp(self):
        self.db = Database(":memory:")
        self.addCleanup(self.db.close)
        self.user_id = self.db.add_user("Student")
        self.size = len(self.db.get_all_cards("mul"))
        self.assertGreater(self.size, 1)

    def set_deck(self, attempts, correct, streak, average, last, state="learning"):
        self.db.conn.execute(
            """INSERT OR REPLACE INTO user_card_state (
                   user_id, card_id, total_attempts, total_correct, consecutive_correct,
                   rolling_avg_ms, last_response_ms, state
               )
               SELECT ?, id, ?, ?, ?, ?, ?, ? FROM cards WHERE op='mul'""",
            (self.user_id, attempts, correct, streak, average, last, state),
        )

    def score(self):
        return self.db.compute_mastery_score(self.user_id, "mul")

    def test_fast_mistakes_count_as_attempts_but_earn_nothing(self):
        self.assertEqual(self.score(), (0, self.size, 0, 0))
        self.set_deck(3, 0, 0, 600, 500)
        self.assertEqual(self.score(), (0, self.size, 0, self.size))

    def test_missing_times_cannot_earn_speed_or_prove_mastery(self):
        for average, last in ((None, None), (0, 0), (-1, -1), (900, 0), (0, 900)):
            with self.subTest(average=average, last=last):
                self.set_deck(5, 5, 5, average, last)
                self.assertEqual(self.score(), (750, self.size, 0, self.size))

    def test_previous_correct_answers_keep_accuracy_credit_after_a_miss(self):
        self.set_deck(2, 1, 0, 800, 400)
        self.assertEqual(self.score(), (300, self.size, 0, self.size))

    def test_mastered_state_alone_does_not_award_speed_points(self):
        self.set_deck(5, 5, 5, 0, 0, "mastered")
        self.assertEqual(self.score()[0], 750)

    def test_fast_misses_in_rolling_average_cannot_boost_a_slow_answer(self):
        self.set_deck(4, 1, 1, 1400, 5000)
        self.assertEqual(self.score(), (180, self.size, 0, self.size))
        self.set_deck(4, 1, 1, 1400, 1200)
        self.assertEqual(self.score(), (430, self.size, 0, self.size))

    def test_timed_correct_answers_earn_graded_credit(self):
        for ms, expected in ((5000, 630), (3250, 755), (1500, 880)):
            with self.subTest(ms=ms):
                self.set_deck(1, 1, 1, ms, ms)
                self.assertEqual(self.score(), (expected, self.size, 0, self.size))

    def test_full_score_requires_every_fact_to_be_mastered_and_fast(self):
        self.set_deck(5, 5, 5, 1500, 1500, "mastered")
        self.assertEqual(self.score(), (1000, self.size, self.size, self.size))
        self.db.conn.execute(
            """UPDATE user_card_state SET rolling_avg_ms=1501, last_response_ms=1501
               WHERE card_id=?""", (self.db.get_card("mul", 2, 3)["id"],)
        )
        self.assertEqual(self.score()[0], 999)

    def test_unattempted_facts_count_toward_only_their_own_deck(self):
        self.db.upsert_fluency_state(self.user_id, self.db.get_card("mul", 3, 2)["id"], {
            "state": "mastered", "total_attempts": 5, "total_correct": 5,
            "consecutive_correct": 5, "rolling_avg_ms": 800, "last_response_ms": 800,
        })
        self.assertEqual(self.score(), (round(1000 / self.size), self.size, 1, 1))
        self.assertEqual(self.db.compute_mastery_score(self.user_id, "add")[0], 0)
        self.assertEqual(self.db.compute_mastery_score(self.db.add_user("Other"))[0], 0)


if __name__ == "__main__":
    unittest.main()
