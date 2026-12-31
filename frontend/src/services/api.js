
const API_BASE = import.meta.env.VITE_API_URL || "/api";


async function request(path, init) {
  const method = init?.method ?? "GET";
  const isFormData =
    typeof FormData !== "undefined" &&
    init?.body instanceof FormData;

  const headers = {
    Accept: "application/json",
    ...(!isFormData
      ? { "Content-Type": "application/json" }
      : {}),
    ...init?.headers,
  };

  // Always obtain a fresh CSRF token before modifying data.
if (["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) {
  const freshCsrfToken = await loadCsrfToken();

  headers["X-XSRF-TOKEN"] = freshCsrfToken;
}

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "same-origin",
    headers,
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);

    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload
        ? String(payload.message)
        : typeof payload === "object" &&
          payload !== null &&
          "detail" in payload
          ? String(payload.detail)
          : `Request failed (${response.status})`;

    throw new Error(message);
  }

  if (response.status === 204) return null;

  return response.json();
}

async function requestBlob(path, accept = "application/octet-stream") {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "same-origin",
    headers: {
      Accept: accept,
    },
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);

    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload
        ? String(payload.message)
        : `Request failed (${response.status})`;

    throw new Error(message);
  }

  return response.blob();
}

async function loadCsrfToken() {
  const response = await fetch(`${API_BASE}/auth/csrf`, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Could not prepare a secure request (${response.status})`
    );
  }

  const payload = await response.json();

  return payload.csrfToken;
}

export const api = {
  // ==========================================
  // AUTHENTICATION
  // ==========================================

  register: (account) =>
    request("/auth/register", {
      method: "POST",
      body: JSON.stringify(account),
    }),

  login: (credentials) =>
    request("/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    }),

  currentUser: () => request("/auth/me"),

  logout: () =>
    request("/auth/logout", {
      method: "POST",
    }),

  // ==========================================
  // STUDENT MANAGEMENT
  // ==========================================

  students: () => request("/students"),

  // Preview next automatically generated index
  nextStudentIndex: () =>
    request("/students/next-index"),

  // Create student using name only
  // Index number and Grade 1 are assigned by backend
  createStudent: (name) =>
    request("/students", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  // Delete student and associated learning data
  deleteStudent: (studentId) =>
    request(`/students/${encodeURIComponent(studentId)}`, {
      method: "DELETE",
    }),

  // ==========================================
  // STUDENT PROFILE
  // ==========================================

  profile: (studentId) =>
    request(`/students/${encodeURIComponent(studentId)}/profile`),

  // ==========================================
  // LEARNING RECORDS
  // ==========================================

  records: (studentId) =>
    request(`/students/${encodeURIComponent(studentId)}/records`),

  addRecord: (studentId, record) =>
    request(`/students/${encodeURIComponent(studentId)}/records`, {
      method: "POST",
      body: JSON.stringify(record),
    }),

  // ==========================================
  // LEARNING RECOMMENDATIONS
  // ==========================================

  recommendations: (studentId) =>
    request(`/students/${encodeURIComponent(studentId)}/recommendations`),

  generateRecommendation: (studentId) =>
    request(`/students/${encodeURIComponent(studentId)}/recommendations`, {
      method: "POST",
    }),

  reviewRecommendation: (id, review) =>
    request(`/recommendations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(review),
    }),

  // ==========================================
  // EXAMINATIONS
  // ==========================================

  examinations: () => request("/examinations"),

  createExamination: (examination) =>
    request("/examinations", {
      method: "POST",
      body: JSON.stringify(examination),
    }),

  createExamFromKey: (formData) =>
    request("/examinations/scan-answer-key", {
      method: "POST",
      body: formData,
    }),

  createExamFromAnswerSheet: (formData) =>
    request("/examinations/answer-sheet", {
      method: "POST",
      body: formData,
    }),

  deleteContent: (id) =>
    request(`/content/${encodeURIComponent(id)}`, { method: "DELETE" }),

  downloadContent: (id) =>
    requestBlob(`/content/${encodeURIComponent(id)}/download`),

  examSubmissions: (examinationId) =>
    request(`/examinations/${encodeURIComponent(examinationId)}/submissions`),

  uploadExamSubmissions: (examinationId, formData) =>
    request(`/examinations/${encodeURIComponent(examinationId)}/submissions`, {
      method: "POST",
      body: formData,
    }),

  autoMarkSubmissions: (examinationId, formData) =>
    request(`/examinations/${encodeURIComponent(examinationId)}/submissions/auto`, {
      method: "POST",
      body: formData,
    }),

  examOriginal: (examinationId, submissionId) =>
    requestBlob(`/examinations/${encodeURIComponent(examinationId)}/submissions/${encodeURIComponent(submissionId)}/original`, "application/pdf, image/*"),

  deleteExamSubmission: (examinationId, submissionId) =>
    request(`/examinations/${encodeURIComponent(examinationId)}/submissions/${encodeURIComponent(submissionId)}`, {
      method: "DELETE",
    }),

  confirmExamSubmission: (examinationId, submissionId, confirmation) =>
    request(`/examinations/${encodeURIComponent(examinationId)}/submissions/${encodeURIComponent(submissionId)}/confirm`, {
      method: "POST",
      body: JSON.stringify(confirmation),
    }),

  // ==========================================
  // CONTENT MANAGEMENT
  // ==========================================

  content: () => request("/content"),

  uploadContent: (formData) =>
    request("/content", {
      method: "POST",
      body: formData,
    }),

  downloadContent: (id) =>
    requestBlob(
      `/content/${encodeURIComponent(id)}/download`
    ),

  weeklyReport: (weekStart, timeZone) => {
    const query = new URLSearchParams({ weekStart, timeZone });
    return requestBlob(
      `/reports/weekly-review?${query}`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  },

  deleteContent: (id) =>
    request(`/content/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};
