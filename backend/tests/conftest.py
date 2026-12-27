"""Settings for every test, before the app is imported. The test client calls the server "testserver"."""
import os

os.environ["ALLOWED_HOSTS"] = "localhost,127.0.0.1,testserver"
