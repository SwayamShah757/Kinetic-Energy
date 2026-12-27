"""Web pages from a folder, without its hidden files. A frontend folder can contain .env or .git by mistake."""
from starlette.staticfiles import StaticFiles


class PublicFiles(StaticFiles):
    def lookup_path(self, path):
        if any(part.startswith(".") and part != "." for part in path.replace("\\", "/").split("/")):
            return "", None                 # the same answer as for a file that does not exist
        return super().lookup_path(path)
