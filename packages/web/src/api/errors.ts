export type ServiceErrorCode =
  | "VALIDATION_ERROR"
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "VERSION_CONFLICT"
  | "INVALID_FOLDER_PATH";

export class ServiceError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413;
  readonly code: ServiceErrorCode;
  readonly data?: Record<string, unknown>;

  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 413,
    code: ServiceErrorCode,
    message: string,
    data?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}
