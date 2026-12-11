class ApiError(Exception):
  """Base class for errors that map to an HTTP response."""

  status_code: int = 500
  code: str = "InternalServerError"
  message: str = "Internal server error occurred."

  def __init__(self, message: str | None = None, details: dict | None = None) -> None:
    super().__init__(message or self.message)
    self.message = message or self.message
    self.details = details or {}


class UnauthorizedError(ApiError):
  status_code = 401
  code = "Unauthorized"
  message = "Authentication is required."


class BadRequestError(ApiError):
  status_code = 400
  code = "BadRequest"
  message = "Request contains invalid parameters."


class NotFoundError(ApiError):
  status_code = 404
  code = "NotFound"
  message = "Resource not found."


class PayloadTooLargeError(ApiError):
  status_code = 413
  code = "PayloadTooLarge"
  message = "Request payload is too large."


class ConflictError(ApiError):
  status_code = 409
  code = "Conflict"
  message = "The resource is in use."
