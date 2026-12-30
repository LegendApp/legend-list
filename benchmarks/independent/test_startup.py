import unittest

from startup import locate, score


class PresentationTest(unittest.TestCase):
    def setUp(self):
        self.host = [0, 80, 0, 64]
        self.tail = [60, 20, 0, 64]
        self.blank = bytes([255]) * (64 * 80)
        self.content = b''.join(bytes([30 if y % 4 < 2 else 210]) * 64 for y in range(80))
        self.listing = self.content[:60*64] + self.blank[60*64:]

    def detect(self, *frames):
        return score(frames, 64, self.host, self.tail)

    def test_late_row_and_temporary_return(self):
        self.assertEqual(self.detect(self.blank, self.listing, self.content, self.listing,
                                     self.content, self.content), (1, 4, 4))

    def test_no_navigation_or_no_text(self):
        with self.assertRaises(ValueError):
            self.detect(self.content, self.content, self.content)
        with self.assertRaises(ValueError):
            self.detect(self.blank, self.listing, self.listing)

    def test_clipped_tail_during_slide(self):
        width = 64
        host = [0, 200, 0, width]
        rows = [[None, None, None, [top, 72, 0, width]] for top in (24, 96, 112)]
        # A non-periodic pattern for each row, with a 16 pt gap after the last row.
        content = bytes((i*i//13 + i//19) % 256 for i in range(width*184)) + bytes(width*16)

        def translate(dx, dy):
            return b''.join(
                bytes(dx) + content[i:i+width-dx] if i >= 0 else bytes(width)
                for i in range(-dy * width, (200-dy) * width, width)
            )

        for shift in (48, 13, 0):
            with self.subTest(shift=shift):
                frames = [translate(16, shift), translate(8, shift), content, content]
                expected = (0, 2 if shift else 0, shift)
                self.assertEqual(locate(frames, width, host, rows, 0, 2)[:3], expected)

    def test_one_frame_match_is_inconclusive(self):
        rows = [[None, None, None, [y, 20, 0, 64]] for y in (10, 30, 60)]
        with self.assertRaises(ValueError):
            locate([self.blank, self.content, self.blank], 64, self.host, rows, 0, 1)
