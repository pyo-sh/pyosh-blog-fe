export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface ApiError {
  statusCode: number;
  message: string;
  error?: string;
  code?: string;
  invalidReferences?: InvalidAssetReference[];
}

export interface InvalidAssetReference {
  field: "contentMd" | "thumbnailUrl";
  url: string;
  reason:
    | "pending"
    | "expired"
    | "missing"
    | "deleting"
    | "uploading"
    | "invalid";
  placeholderId?: string;
}

export class ApiResponseError extends Error {
  statusCode: number;
  code?: string;
  invalidReferences?: InvalidAssetReference[];

  constructor(error: ApiError) {
    super(error.message);
    this.statusCode = error.statusCode;
    this.code = error.code;
    this.invalidReferences = error.invalidReferences;
    this.name = "ApiResponseError";
  }
}
