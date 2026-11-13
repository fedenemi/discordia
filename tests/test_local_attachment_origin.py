"""Exercise private origin authorization and immutable object lifecycle."""

import io
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace


source = (Path(__file__).parents[1] / "local-cdn/server.py").read_text()
namespace = {}
exec(compile(source.split("DATA_DIRECTORY.mkdir(parents=True")[0], "server.py", "exec"), namespace)


class PrivateAttachmentOriginTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        namespace["DATA_DIRECTORY"] = Path(self.directory.name)
        namespace["UPLOAD_CREDENTIAL"] = "test-secret"
        self.handler = object.__new__(namespace["Handler"])
        self.handler.path = (
            "/private/attachments/attachment-12345678-1234-4234-8234-123456789abc.pdf"
        )
        self.handler.headers = {}
        self.handler.connection = SimpleNamespace(settimeout=lambda _: None)
        self.handler.wfile = io.BytesIO()
        self.handler.send_response = lambda status: setattr(self, "status", status)
        self.handler.send_header = lambda *_: None
        self.handler.end_headers = lambda: None

    def upload(self, content=b"%PDF-1.7\n%%EOF"):
        self.handler.headers = {
            "X-Discordia-Cdn-Authorization": "test-secret",
            "Content-Type": "application/pdf",
            "Content-Length": str(len(content)),
        }
        self.handler.rfile = io.BytesIO(content)
        self.handler.do_POST()

    def test_private_lifecycle_and_immutable_upload(self):
        self.handler.do_GET()
        self.assertEqual(self.status, 401)
        self.upload()
        self.assertEqual(self.status, 201)
        self.upload()
        self.assertEqual(self.status, 409)
        self.handler.do_GET()
        self.assertEqual(self.status, 200)
        self.assertEqual(self.handler.wfile.getvalue(), b"%PDF-1.7\n%%EOF")
        self.handler.do_DELETE()
        self.assertEqual(self.status, 204)
        self.handler.do_DELETE()
        self.assertEqual(self.status, 204)
        self.handler.do_GET()
        self.assertEqual(self.status, 404)

    def test_invalid_type_and_path_are_rejected(self):
        self.upload(b"not a pdf")
        self.assertEqual(self.status, 400)
        self.handler.path = "/private/attachments/../../secret.pdf"
        self.handler.do_GET()
        self.assertEqual(self.status, 404)


if __name__ == "__main__":
    unittest.main()
