const API_BASE = import.meta.env.VITE_API_URL || "/api";
let csrfToken;

async function request(path, init) {
  const method = init?.method ?? "GET";
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers = {
    Accept: "application/json",
    ...(!isFormData ? { "Content-Type": "application/json" } : {}),
    ...init?.headers,
  };
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) {
    csrfToken ??= await loadCsrfToken();
    headers["X-XSRF-TOKEN"] = csrfToken;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "same-origin",
    headers,
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const message =
      typeof payload === "object" && payload !== null && "message" in payload
        ? String(payload.message)
        : typeof payload === "object" && payload !== null && "detail" in payload
          ? String(payload.detail)
          : `Request failed (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (response.status === 204) return null;
  return response.json();
}

async function requestBlob(path) {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "same-origin",
    headers: { Accept: "application/octet-stream" },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const message =
      typeof payload === "object" && payload !== null && "message" in payload
        ? String(payload.message)
        : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return response.blob();
}

async function loadCsrfToken() {
  const response = await fetch(`${API_BASE}/auth/csrf`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Could not prepare a secure request (${response.status})`);
  }
  const payload = await response.json();
  return payload.csrfToken;
}

const visualPath = (student, assessment) =>
  `/students/${encodeURIComponent(student)}/visual-assessments${assessment ? `/${encodeURIComponent(assessment)}` : ""}`;

export const api = {
  visualHistory: (student) => request(visualPath(student)),
  practiceHistory: (student, query) => request(visualPath(student, "practice") + "/history?" + query),
  generatePractice: (student, query) => request(visualPath(student, "practice") + "?" + query, { method: "POST" }),
  updatePractice: (student, plan, factor, change) => request(
    visualPath(student, "practice") + "/" + encodeURIComponent(plan) + "/" + encodeURIComponent(factor),
    { method: "POST", body: JSON.stringify(change) }),
  visualAssessment: (student, id) => request(visualPath(student, id)),
  visualArtwork: (student, id) => requestBlob(`${visualPath(student, id)}/artwork`),
  visualSourceArtwork: (student, id) => requestBlob(`${visualPath(student, id)}/source-artwork`),
  visualWorksheet: (student, id) => requestBlob(`${visualPath(student, id)}/worksheet`),
  createVisualAssessment: (student, form) => request(visualPath(student), { method: "POST", body: form }),
  saveVisualScores: (student, id, review, payload) => request(
    `${visualPath(student, id)}/${review ? "review" : "teacher-scores"}`,
    { method: "POST", body: JSON.stringify(payload) },
  ),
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
  logout: () => request("/auth/logout", { method: "POST" }),
  students: () => request("/students"),
  createStudent: (name, grade) =>
    request("/students", {
      method: "POST",
      body: JSON.stringify({ name, grade }),
    }),
  profile: (studentId) =>
    request(`/students/${studentId}/profile`),
  records: (studentId) =>
    request(`/students/${studentId}/records`),
  addRecord: (
    studentId,
    record,
  ) =>
    request(`/students/${studentId}/records`, {
      method: "POST",
      body: JSON.stringify(record),
    }),
  recommendations: (studentId) =>
    request(`/students/${studentId}/recommendations`),
  generateRecommendation: (studentId) =>
    request(`/students/${studentId}/recommendations`, {
      method: "POST",
    }),
  reviewRecommendation: (
    id,
    review,
  ) =>
    request(`/recommendations/${id}`, {
      method: "PATCH",
      body: JSON.stringify(review),
    }),
  content: () => request("/content"),
  uploadContent: (formData) =>
    request("/content", {
      method: "POST",
      body: formData,
    }),
  downloadContent: (id) => requestBlob(`/content/${encodeURIComponent(id)}/download`),
  deleteContent: (id) =>
    request(`/content/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
