"""One error shape for the whole API: {"error": "message for people", "code": "FOR_CODE"}."""


class ApiError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class PoseError(Exception):
    """A pose job failed. The message is safe to show to the user. can_resume: the remote job may still finish."""

    def __init__(self, message, can_resume=False):
        super().__init__(message)
        self.can_resume = can_resume


class Cancelled(Exception):
    """The analysis or its account was deleted while the job ran."""
