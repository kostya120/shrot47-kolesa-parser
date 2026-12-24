"""The parser must not fetch arbitrary hosts, even if the URL looks local or prefixed."""

import unittest

from kolesa_parser import UnsafeURL, _KolesaRedirect, is_allowed_kolesa_url


class UrlGuardTest(unittest.TestCase):
    def test_public_kolesa_pages_are_allowed(self):
        for url in (
            "https://kolesa.kz/cars/almaty/",
            "https://www.kolesa.kz/a/show/123456",
            "https://kolesa.kz./cars/",
        ):
            self.assertTrue(is_allowed_kolesa_url(url), url)

    def test_lookalike_and_credential_urls_are_rejected(self):
        for url in (
            "https://kolesa.kz.evil.com/cars/",
            "https://evil.com/kolesa.kz",
            "https://kolesa.kz@evil.com/",
            "https://user:pass@kolesa.kz/cars/",
            "http://kolesa.kz/cars/",
            "https://kolesa.kz:8443/cars/",
            "https://127.0.0.1/",
            "file:///etc/passwd",
            "https://kolesa.kz%00.evil.com/",
            "",
        ):
            self.assertFalse(is_allowed_kolesa_url(url), url)

    def test_redirect_off_host_is_blocked(self):
        with self.assertRaises(UnsafeURL):
            _KolesaRedirect().redirect_request(
                None, None, 302, "Found", {}, "http://127.0.0.1/latest/meta-data/"
            )


if __name__ == "__main__":
    unittest.main()
