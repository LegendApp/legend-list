"""Run with python3 -B scripts/experimental/ios/test_score.py."""
import unittest

from score import landing, overlap_failures


class RecycledLanding(unittest.TestCase):
    def test_recycling_during_a_swap(self):
        valid = dict(active=2, elapsed=17, reused=0, longMoves=0, samples=37, missing=0,
                     error=0, settled=[6150, 123, -1, 6150, 0])
        self.assertEqual(overlap_failures(valid), [])
        self.assertTrue(overlap_failures(None))
        for change in [dict(active=0), dict(elapsed=380), dict(reused=7, longMoves=2),
                       dict(reused=1), dict(longMoves=1), dict(samples=0), dict(missing=1),
                       dict(error=2), dict(settled=[6150, 123, -1, 6150, None])]:
            with self.subTest(change=change):
                self.assertTrue(overlap_failures({**valid, **change}))

    def test_placement_before_native_scroll(self):
        self.assertEqual(landing([[10, 1650, 6600], [25, 8250, 0], [44, 8250, 0]], 1650, 8250), [])

    def test_measurement_and_scroll_handler_one_sample_apart(self):
        self.assertEqual(landing([[9, 1650, None], [17, 1650, 0], [32, 8250, 0]], 1650, 8250), [])

    def test_misplaced_row_and_incomplete_motion(self):
        reached = [16, 8250, 0]
        for trace in ([], [[14, 1650, 6600]], [[10, 1650, 4300], reached],
                      [reached, [33, 8250, None]], [reached, [33, 8250, 220]],
                      [reached, [23, 1650, 6600], [33, 8250, 0]]):
            with self.subTest(trace=trace):
                self.assertTrue(landing(trace, 1650, 8250))

    def test_late_scroll_scored_separately(self):
        self.assertEqual(landing([[17, 1650, 6600], [51, 8250, 0]], 1650, 8250), ['moved after 51 ms'])


if __name__ == '__main__':
    unittest.main()
