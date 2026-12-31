import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../context/useAuth";
import { supabase } from "../lib/supabase";

const severities = ["Low", "Medium", "High", "Critical"];
const statuses = ["Open", "In Progress", "Ready for Retest", "Closed"];
const bugFields = "id, bug_code, title, description, test_case_id, release_id, environment, steps_to_reproduce, expected_result, actual_result, severity, status, reporter_id, assigned_to, resolution, is_published, created_at, updated_at";
const bugPageSize = 25;
const referenceBatchSize = 500;
const boardPageSize = 250;

function getBugCursor(bug) {
  return { createdAt: bug.created_at, id: bug.id };
}

function applyBugFilters(query, { search, severityFilter, releaseFilter, testCaseFilter, statusFilter = "", cursor = null }) {
  if (statusFilter) query = query.eq("status", statusFilter);
  if (severityFilter) query = query.eq("severity", severityFilter);
  if (releaseFilter) query = query.eq("release_id", releaseFilter);
  if (testCaseFilter) query = query.eq("test_case_id", testCaseFilter);

  const normalizedSearch = search.trim();
  const escapedSearch = escapeSearchTerm(normalizedSearch);
  const searchFilters = normalizedSearch
    ? `bug_code.ilike."%${escapedSearch}%",title.ilike."%${escapedSearch}%"`
    : "";
  const cursorFilters = cursor
    ? cursor.createdAt
      ? `created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id}),created_at.is.null`
      : `and(created_at.is.null,id.lt.${cursor.id})`
    : "";

  if (searchFilters && cursorFilters) query = query.or(`and(or(${searchFilters}),or(${cursorFilters}))`);
  else if (searchFilters) query = query.or(searchFilters);
  else if (cursorFilters) query = query.or(cursorFilters);
  return query;
}

function escapeSearchTerm(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

async function fetchAllReferenceRows(createQuery) {
  const rows = [];
  let from = 0;
  let expectedCount = null;
  do {
    const { data, error, count } = await createQuery().range(from, from + referenceBatchSize - 1);
    if (error) throw error;
    const batch = data ?? [];
    if (count === null || count === undefined) {
      throw new Error("Reference row count was not returned; completeness cannot be verified.");
    }
    if (expectedCount !== null && count !== expectedCount) {
      throw new Error("Reference data changed while paging; retry the reference load.");
    }
    expectedCount = count;
    if (!batch.length && from < expectedCount) {
      throw new Error("Reference paging ended before all rows were loaded.");
    }
    rows.push(...batch);
    from += batch.length;
  } while (from < expectedCount);
  return rows;
}

const emptyForm = {
  title: "",
  description: "",
  test_case_id: "",
  release_id: "",
  environment: "",
  steps_to_reproduce: "",
  expected_result: "",
  actual_result: "",
  severity: "",
  status: "Open",
  assigned_to: "",
  resolution: "",
  is_published: false,
};

function formatDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

function getErrorMessage(error, action) {
  if (error?.code === "23502") return "Field wajib belum lengkap. Periksa kembali data Bug.";
  if (error?.code === "23503" && action === "menghapus") {
    return "Bug tidak dapat dihapus karena masih memiliki attachment. Hapus attachment melalui alur yang tersedia setelah fitur tersebut diterapkan.";
  }
  if (error?.code === "23503") return "Test Case, Release, atau assignee tidak valid. Muat ulang referensi dan coba kembali.";
  if (error?.code === "23505") return "Bug Code duplikat ditolak database. Coba kembali dan hubungi Admin jika masalah berulang.";
  if (error?.code === "23514") return "Severity atau status tidak sesuai nilai yang diizinkan.";
  if (error?.code === "42501") return "Akses ditolak oleh kebijakan database. Pastikan sesi Admin masih aktif.";
  console.error(`Failed to ${action} Bug:`, error);
  return `Gagal ${action} Bug. Silakan coba kembali.`;
}

function DetailField({ label, children }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{children || "—"}</dd>
    </div>
  );
}

function AdminBugsPage() {
  const { user } = useAuth();
  const [releases, setReleases] = useState([]);
  const [testCases, setTestCases] = useState([]);
  const [profiles, setProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceError, setReferenceError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingBug, setEditingBug] = useState(null);
  const [saving, setSaving] = useState(false);
  const [mutatingId, setMutatingId] = useState(null);
  const [formError, setFormError] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [viewingBug, setViewingBug] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");
  const [releaseFilter, setReleaseFilter] = useState("");
  const [testCaseFilter, setTestCaseFilter] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCache, setPageCache] = useState([]);
  const [viewMode, setViewMode] = useState("list");
  const [boardData, setBoardData] = useState(null);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState("");
  const [boardRevision, setBoardRevision] = useState(0);
  const [statusMutations, setStatusMutations] = useState({});
  const bugRequestId = useRef(0);
  const referenceRequestId = useRef(0);
  const mutationInProgress = useRef(false);
  const boardRequestId = useRef(0);
  const statusMutationIds = useRef(new Set());

  const filterKey = JSON.stringify([
    search.trim(), statusFilter, severityFilter, releaseFilter, testCaseFilter,
  ]);
  const boardFilterKey = JSON.stringify([search.trim(), severityFilter, releaseFilter, testCaseFilter]);

  const fetchBugs = useCallback(async ({ force = false } = {}) => {
    const requestId = ++bugRequestId.current;
    const currentPage = pageCache[pageIndex];
    if (!force && currentPage?.filterKey === filterKey) return true;

    const cursor = pageIndex > 0 ? pageCache[pageIndex - 1]?.nextCursor : null;
    if (pageIndex > 0 && !cursor) {
      setPageIndex(0);
      setPageCache([]);
      return false;
    }

    setLoading(true);
    setLoadError("");
    try {
      let query = supabase
        .from("bugs")
        .select(bugFields)
        .order("created_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false });
      query = applyBugFilters(query, { search, severityFilter, releaseFilter, testCaseFilter, statusFilter, cursor });

      const { data, error } = await query.limit(bugPageSize + 1);
      if (requestId !== bugRequestId.current) return false;
      if (error) throw error;
      const rows = data ?? [];
      const hasNextPage = rows.length > bugPageSize;
      const records = rows.slice(0, bugPageSize);
      const nextCursor = hasNextPage && records.length
        ? getBugCursor(records[records.length - 1])
        : null;
      setPageCache((current) => {
        if (requestId !== bugRequestId.current) return current;
        const next = current.slice(0, pageIndex);
        next[pageIndex] = { filterKey, records, hasNextPage, nextCursor };
        return next;
      });
      return true;
    } catch (error) {
      if (requestId !== bugRequestId.current) return false;
      console.error("Failed to load Bugs:", error);
      setLoadError(error?.code === "42501"
        ? "Akses ditolak oleh kebijakan database saat memuat Bug. Pastikan sesi Admin masih aktif."
        : "Gagal memuat daftar Bug. Periksa akses database dan coba kembali.");
      return false;
    } finally {
      if (requestId === bugRequestId.current) setLoading(false);
    }
  }, [filterKey, pageCache, pageIndex, releaseFilter, search, severityFilter, statusFilter, testCaseFilter]);

  useEffect(() => {
    if (viewMode !== "board") return undefined;
    const requestId = ++boardRequestId.current;
    let active = true;

    const loadBoard = async () => {
      const records = [];
      let cursor = null;
      try {
        while (active && requestId === boardRequestId.current) {
          let query = supabase
            .from("bugs")
            .select(bugFields)
            .order("created_at", { ascending: false, nullsFirst: false })
            .order("id", { ascending: false });
          query = applyBugFilters(query, { search, severityFilter, releaseFilter, testCaseFilter, cursor });
          const { data, error } = await query.limit(boardPageSize + 1);
          if (!active || requestId !== boardRequestId.current) return;
          if (error) throw error;

          const batch = data ?? [];
          const hasMore = batch.length > boardPageSize;
          const page = hasMore ? batch.slice(0, boardPageSize) : batch;
          records.push(...page);
          if (!hasMore) break;
          if (!page.length) throw new Error("Board paging stopped before all matching Bugs were loaded.");
          cursor = getBugCursor(page[page.length - 1]);
        }

        if (active && requestId === boardRequestId.current) {
          const unsupportedStatus = records.find((bug) => !statuses.includes(bug.status));
          if (unsupportedStatus) {
            throw new Error(`Bug ${unsupportedStatus.bug_code} has an unsupported status: ${unsupportedStatus.status}`);
          }
          setBoardData({ filterKey: boardFilterKey, records });
        }
      } catch (error) {
        if (!active || requestId !== boardRequestId.current) return;
        console.error("Failed to load complete Bug Board:", error);
        setBoardError(error?.code === "42501"
          ? "Akses ditolak oleh kebijakan database saat memuat Board. Pastikan sesi Admin masih aktif."
          : error?.message?.includes("unsupported status")
            ? "Board menemukan Bug dengan status di luar empat status yang didukung. Muat ulang atau periksa data Bug tersebut."
            : "Gagal memuat seluruh Bug untuk Board. Coba muat ulang.");
      } finally {
        if (active && requestId === boardRequestId.current) setBoardLoading(false);
      }
    };

    queueMicrotask(() => {
      if (!active || requestId !== boardRequestId.current) return;
      setBoardLoading(true);
      setBoardError("");
      setBoardData(null);
      loadBoard();
    });
    return () => {
      active = false;
      boardRequestId.current += 1;
    };
  }, [boardFilterKey, boardRevision, releaseFilter, search, severityFilter, testCaseFilter, viewMode]);

  const fetchReferences = useCallback(async () => {
    const requestId = ++referenceRequestId.current;
    setReferenceLoading(true);
    setReferenceError("");
    try {
      const [releaseResult, testCaseResult, profileResult] = await Promise.allSettled([
        fetchAllReferenceRows(() => supabase.from("releases").select("id, application_name, version", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false })),
        fetchAllReferenceRows(() => supabase.from("test_cases").select("id, tc_code, title", { count: "exact" }).order("tc_code", { ascending: true }).order("id", { ascending: true })),
        fetchAllReferenceRows(() => supabase.from("profiles").select("id, full_name", { count: "exact" }).order("full_name", { ascending: true }).order("id", { ascending: true })),
      ]);
      if (requestId !== referenceRequestId.current) return false;
      const failures = [];
      if (releaseResult.status === "fulfilled") setReleases(releaseResult.value);
      else failures.push("Release");
      if (testCaseResult.status === "fulfilled") setTestCases(testCaseResult.value);
      else failures.push("Test Case");
      if (profileResult.status === "fulfilled") setProfiles(profileResult.value);
      else failures.push("Profiles untuk assignee");

      if (failures.length) {
        const queryError = [releaseResult, testCaseResult, profileResult]
          .find((result) => result.status === "rejected").reason;
        console.error("Failed to load Bug form references:", queryError);
        setReferenceError(`Gagal memuat ${failures.join(", ")}. Form Create/Edit dinonaktifkan sampai referensi berhasil dimuat.`);
        return false;
      }
      return true;
    } catch (error) {
      if (requestId !== referenceRequestId.current) return false;
      console.error("Unexpected error while loading Bug references:", error);
      setReferenceError("Terjadi kesalahan saat memuat Release, Test Case, dan assignee.");
      return false;
    } finally {
      if (requestId === referenceRequestId.current) setReferenceLoading(false);
    }
  }, []);

  useEffect(() => {
    let effectIsActive = true;
    queueMicrotask(() => {
      if (!effectIsActive) return;
      fetchBugs();
      fetchReferences();
    });
    return () => {
      effectIsActive = false;
      bugRequestId.current += 1;
      referenceRequestId.current += 1;
    };
  }, [fetchBugs, fetchReferences]);

  const releaseById = useMemo(() => new Map(releases.map((release) => [release.id, release])), [releases]);
  const testCaseById = useMemo(() => new Map(testCases.map((testCase) => [testCase.id, testCase])), [testCases]);
  const profileById = useMemo(() => new Map(profiles.map((profile) => [profile.id, profile])), [profiles]);
  const activePage = pageCache[pageIndex]?.filterKey === filterKey ? pageCache[pageIndex] : null;
  const visibleBugs = activePage?.records ?? [];
  const activeBoard = boardData?.filterKey === boardFilterKey ? boardData : null;
  const boardColumns = useMemo(() => statuses.map((status) => ({
    status,
    bugs: (activeBoard?.records ?? []).filter((bug) => bug.status === status),
  })), [activeBoard]);

  const updateFilters = (changes) => {
    if ("search" in changes) setSearch(changes.search);
    if ("status" in changes) setStatusFilter(changes.status);
    if ("severity" in changes) setSeverityFilter(changes.severity);
    if ("release" in changes) setReleaseFilter(changes.release);
    if ("testCase" in changes) setTestCaseFilter(changes.testCase);
    setPageIndex(0);
    setPageCache([]);
  };

  const changeViewMode = (nextMode) => {
    if (nextMode === viewMode) return;
    if (nextMode === "board" && statusFilter) {
      setStatusFilter("");
      setPageIndex(0);
      setPageCache([]);
    }
    setViewMode(nextMode);
    setFeedback(null);
  };

  const refreshBugs = () => {
    setPageIndex(0);
    setPageCache([]);
    setLoading(true);
    setLoadError("");
  };

  const refreshBoard = () => {
    setBoardData(null);
    setBoardError("");
    setBoardLoading(true);
    setBoardRevision((current) => current + 1);
  };

  const updateBugStatus = async (bug, nextStatus) => {
    if (!statuses.includes(nextStatus) || nextStatus === bug.status || statusMutationIds.current.has(bug.id)) return;
    if (nextStatus === "Closed" && !bug.resolution?.trim()) {
      setFeedback({ type: "error", message: `${bug.bug_code} memerlukan Resolution sebelum ditutup. Edit Bug untuk mengisi Resolution.` });
      return;
    }
    statusMutationIds.current.add(bug.id);
    setStatusMutations((current) => ({ ...current, [bug.id]: true }));
    setFeedback(null);
    try {
      const { data, error } = await supabase
        .from("bugs")
        .update({ status: nextStatus })
        .eq("id", bug.id)
        .select("id, status")
        .maybeSingle();
      if (error) throw error;
      if (!data || data.id !== bug.id || data.status !== nextStatus) {
        throw new Error("Status Bug tidak terkonfirmasi. Muat ulang Board sebelum mencoba kembali.");
      }

      setBoardData((current) => current?.filterKey === boardFilterKey
        ? { ...current, records: current.records.map((record) => record.id === bug.id ? { ...record, status: data.status } : record) }
        : current);
      setViewingBug((current) => current?.id === bug.id ? { ...current, status: data.status } : current);
      setPageIndex(0);
      setPageCache([]);
      setFeedback({ type: "success", message: `${bug.bug_code} dipindahkan ke ${data.status}.` });
    } catch (error) {
      console.error("Failed to update Bug status:", error);
      const message = error?.message?.startsWith("Status Bug tidak terkonfirmasi")
        ? error.message
        : getErrorMessage(error, "mengubah status");
      setFeedback({ type: "error", message });
    } finally {
      statusMutationIds.current.delete(bug.id);
      setStatusMutations((current) => {
        const next = { ...current };
        delete next[bug.id];
        return next;
      });
    }
  };

  const resetForm = () => {
    setFormOpen(false);
    setForm(emptyForm);
    setEditingBug(null);
    setFormError("");
  };

  const startCreate = () => {
    setFormOpen(true);
    setViewingBug(null);
    setFeedback(null);
    setForm(emptyForm);
    setEditingBug(null);
    setFormError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const startEdit = (bug) => {
    setFormOpen(true);
    setViewingBug((current) => current?.id === bug.id ? current : null);
    setFeedback(null);
    setEditingBug(bug);
    setForm({
      title: bug.title ?? "",
      description: bug.description ?? "",
      test_case_id: bug.test_case_id ?? "",
      release_id: bug.release_id ?? "",
      environment: bug.environment ?? "",
      steps_to_reproduce: bug.steps_to_reproduce ?? "",
      expected_result: bug.expected_result ?? "",
      actual_result: bug.actual_result ?? "",
      severity: bug.severity ?? "",
      status: bug.status ?? "Open",
      assigned_to: bug.assigned_to ?? "",
      resolution: bug.resolution ?? "",
      is_published: Boolean(bug.is_published),
    });
    setFormError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (mutationInProgress.current || referenceLoading || referenceError) return;
    setFormError("");
    setFeedback(null);

    const values = {
      title: form.title.trim(),
      description: form.description.trim(),
      test_case_id: form.test_case_id || null,
      release_id: form.release_id || null,
      environment: form.environment.trim(),
      steps_to_reproduce: form.steps_to_reproduce.trim(),
      expected_result: form.expected_result.trim(),
      actual_result: form.actual_result.trim(),
      severity: form.severity,
      status: form.status,
      assigned_to: form.assigned_to || null,
      resolution: form.resolution.trim() || null,
      is_published: Boolean(form.is_published),
    };

    if (!values.title || !values.description || !values.environment || !values.steps_to_reproduce || !values.expected_result || !values.actual_result || !values.severity || !values.status) {
      setFormError("Title, Description, Environment, Steps to Reproduce, Expected Result, Actual Result, Severity, dan Status wajib diisi.");
      return;
    }
    if (!severities.includes(values.severity) || !statuses.includes(values.status)) {
      setFormError("Pilih Severity dan Status yang tersedia.");
      return;
    }
    if (values.status === "Closed" && !values.resolution) {
      setFormError("Resolution wajib diisi saat Bug berstatus Closed.");
      return;
    }
    if (!editingBug && !user?.id) {
      setFormError("Sesi Admin tidak tersedia. Silakan login kembali.");
      return;
    }

    mutationInProgress.current = true;
    setSaving(true);
    try {
      const result = editingBug
        ? await supabase.from("bugs").update(values).eq("id", editingBug.id).select(bugFields).maybeSingle()
        : await supabase.from("bugs").insert({ ...values, reporter_id: user.id }).select(bugFields).single();
      if (result.error) throw result.error;
      if (!result.data) throw new Error("Bug tidak ditemukan atau tidak berhasil diperbarui. Muat ulang data dan coba kembali.");

      resetForm();
      setViewingBug((current) => current?.id === result.data.id ? result.data : current);
      refreshBugs();
      setFeedback({
        type: "success",
        message: `${result.data.bug_code} berhasil ${editingBug ? "diperbarui" : "dibuat"}.`,
      });
    } catch (error) {
      if (error?.message?.startsWith("Bug tidak ditemukan")) {
        setViewingBug((current) => current?.id === editingBug?.id ? null : current);
        setFormOpen(false);
        setEditingBug(null);
        setFormError("");
        setFeedback({ type: "error", message: error.message });
      } else {
        setFormError(getErrorMessage(error, editingBug ? "memperbarui" : "membuat"));
      }
    } finally {
      mutationInProgress.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async (bug) => {
    if (mutationInProgress.current) return;
    const confirmed = window.confirm(`Hapus ${bug.bug_code} — ${bug.title}? Tindakan ini tidak dapat dibatalkan.`);
    if (!confirmed) return;

    mutationInProgress.current = true;
    setMutatingId(bug.id);
    setFeedback(null);
    try {
      const { data, error } = await supabase.from("bugs").delete().eq("id", bug.id).select("id").maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Bug tidak ditemukan atau tidak berhasil dihapus. Muat ulang data dan coba kembali.");
      setViewingBug((current) => current?.id === bug.id ? null : current);
      refreshBugs();
      setFeedback({
        type: "success",
        message: `${bug.bug_code} berhasil dihapus.`,
      });
    } catch (error) {
      const message = error?.message?.startsWith("Bug tidak ditemukan")
        ? error.message
        : getErrorMessage(error, "menghapus");
      if (error?.message?.startsWith("Bug tidak ditemukan")) {
        setViewingBug((current) => current?.id === bug.id ? null : current);
      }
      setFeedback({ type: "error", message });
    } finally {
      mutationInProgress.current = false;
      setMutatingId(null);
    }
  };

  const clearFilters = () => {
    updateFilters({ search: "", status: "", severity: "", release: "", testCase: "" });
  };

  const isEditing = Boolean(editingBug);
  const referencesReady = !referenceLoading && !referenceError;

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <section>
        <p className="text-sm font-semibold text-[#6A7AB5]">Defect Management</p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">Bug Reports</h2>
            <p className="mt-2 text-sm text-slate-500">Record and manage software defects discovered during testing.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={viewMode === "board" ? refreshBoard : refreshBugs} disabled={viewMode === "board" ? boardLoading : loading} className="rounded-lg border border-[#D1D3D4] bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">
              {(viewMode === "board" ? boardLoading : loading) ? "Refreshing..." : "Refresh Data"}
            </button>
            <button type="button" onClick={startCreate} disabled={!referencesReady || saving} className="rounded-lg bg-[#034694] px-4 py-2 text-sm font-semibold text-white hover:bg-[#023574] disabled:cursor-not-allowed disabled:opacity-60">
              Create Bug
            </button>
          </div>
        </div>
        <div className="mt-5 inline-flex rounded-lg border border-[#D1D3D4] bg-white p-1" role="group" aria-label="Bug view">
          <button type="button" aria-pressed={viewMode === "list"} onClick={() => changeViewMode("list")} className={`rounded-md px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#034694] ${viewMode === "list" ? "bg-[#034694] text-white" : "text-slate-700 hover:bg-slate-50"}`}>List</button>
          <button type="button" aria-pressed={viewMode === "board"} onClick={() => changeViewMode("board")} className={`rounded-md px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#034694] ${viewMode === "board" ? "bg-[#034694] text-white" : "text-slate-700 hover:bg-slate-50"}`}>Board</button>
        </div>
      </section>

      {feedback && <p role={feedback.type === "error" ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${feedback.type === "success" ? "border-green-200 bg-green-50 text-green-700" : feedback.type === "warning" ? "border-[#DBA111]/30 bg-[#DBA111]/10 text-[#8A6500]" : "border-[#EE242C]/20 bg-[#EE242C]/5 text-[#EE242C]"}`}>{feedback.message}</p>}

      {referenceError && <div className="rounded-lg border border-[#EE242C]/20 bg-white p-4"><p role="alert" className="text-sm text-[#EE242C]">{referenceError}</p><button type="button" onClick={fetchReferences} disabled={referenceLoading} className="mt-2 text-sm font-semibold text-[#034694] hover:underline">{referenceLoading ? "Loading..." : "Retry reference data"}</button></div>}

      {formOpen && (
        <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-6">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">{isEditing ? `Edit ${editingBug.bug_code}` : "Create Bug"}</h3>
              <p className="mt-1 text-xs text-slate-500">Bug Code is generated by the database. Reporter is assigned from the current Admin session.</p>
            </div>
            <button type="button" onClick={resetForm} disabled={saving} className="text-sm font-semibold text-slate-600 hover:underline">Cancel</button>
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <label className="text-sm font-medium text-slate-700">Title <span className="text-[#EE242C]">*</span><input required value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
              <label className="text-sm font-medium text-slate-700">Environment <span className="text-[#EE242C]">*</span><input required value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })} placeholder="e.g. Staging / Chrome" className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
              <label className="text-sm font-medium text-slate-700">Severity <span className="text-[#EE242C]">*</span><select required value={form.severity} onChange={(event) => setForm({ ...form, severity: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm"><option value="">Select severity</option>{severities.map((severity) => <option key={severity}>{severity}</option>)}</select></label>
              <label className="text-sm font-medium text-slate-700">Status <span className="text-[#EE242C]">*</span><select required value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm">{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
              <label className="text-sm font-medium text-slate-700">Release<select value={form.release_id} onChange={(event) => setForm({ ...form, release_id: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm"><option value="">No Release</option>{form.release_id && !releases.some((release) => release.id === form.release_id) && <option value={form.release_id}>Selected Release unavailable</option>}{releases.map((release) => <option key={release.id} value={release.id}>{release.application_name} — {release.version}</option>)}</select></label>
              <label className="text-sm font-medium text-slate-700">Test Case<select value={form.test_case_id} onChange={(event) => setForm({ ...form, test_case_id: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm"><option value="">No Test Case</option>{form.test_case_id && !testCases.some((testCase) => testCase.id === form.test_case_id) && <option value={form.test_case_id}>Selected Test Case unavailable</option>}{testCases.map((testCase) => <option key={testCase.id} value={testCase.id}>{testCase.tc_code} — {testCase.title}</option>)}</select></label>
              <label className="text-sm font-medium text-slate-700">Assigned To<select value={form.assigned_to} onChange={(event) => setForm({ ...form, assigned_to: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm"><option value="">Unassigned</option>{form.assigned_to && !profiles.some((profile) => profile.id === form.assigned_to) && <option value={form.assigned_to}>Current assignee unavailable</option>}{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.full_name || profile.id}</option>)}</select></label>
              <label className="flex items-center gap-2 self-end pb-3 text-sm font-medium text-slate-700"><input type="checkbox" checked={form.is_published} onChange={(event) => setForm({ ...form, is_published: event.target.checked })} className="h-4 w-4 accent-[#034694]" />Published</label>
            </div>
            <label className="block text-sm font-medium text-slate-700">Description <span className="text-[#EE242C]">*</span><textarea required rows={3} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="text-sm font-medium text-slate-700">Steps to Reproduce <span className="text-[#EE242C]">*</span><textarea required rows={4} value={form.steps_to_reproduce} onChange={(event) => setForm({ ...form, steps_to_reproduce: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
              <label className="text-sm font-medium text-slate-700">Expected Result <span className="text-[#EE242C]">*</span><textarea required rows={4} value={form.expected_result} onChange={(event) => setForm({ ...form, expected_result: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
              <label className="text-sm font-medium text-slate-700">Actual Result <span className="text-[#EE242C]">*</span><textarea required rows={4} value={form.actual_result} onChange={(event) => setForm({ ...form, actual_result: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
              <label className="text-sm font-medium text-slate-700">Resolution{form.status === "Closed" && <span className="text-[#EE242C]"> *</span>}<textarea required={form.status === "Closed"} rows={4} value={form.resolution} onChange={(event) => setForm({ ...form, resolution: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm outline-none focus:border-[#034694] focus:ring-2 focus:ring-[#034694]/15" /></label>
            </div>
            {formError && <p role="alert" className="text-sm text-[#EE242C]">{formError}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={saving || !referencesReady} className="rounded-lg bg-[#034694] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#023574] disabled:cursor-not-allowed disabled:opacity-60">{saving ? "Saving..." : isEditing ? "Save Changes" : "Create Bug"}</button>
              <button type="button" onClick={resetForm} disabled={saving} className="rounded-lg border border-[#D1D3D4] px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
            </div>
          </form>
        </section>
      )}

      {viewingBug && (
        <section className="rounded-xl border border-[#034694]/20 bg-white p-5 sm:p-6">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-sm font-semibold text-[#6A7AB5]">{viewingBug.bug_code}</p><h3 className="mt-1 text-xl font-bold text-slate-900">{viewingBug.title}</h3></div>
            <div className="flex gap-2"><button type="button" onClick={() => startEdit(viewingBug)} disabled={!referencesReady} className="rounded-md border border-[#D1D3D4] px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">Edit</button><button type="button" onClick={() => setViewingBug(null)} className="rounded-md border border-[#D1D3D4] px-3 py-2 text-xs font-semibold text-slate-700">Close</button></div>
          </div>
          <dl className="grid gap-x-8 gap-y-5 md:grid-cols-2 xl:grid-cols-3">
            <DetailField label="Severity">{viewingBug.severity}</DetailField><DetailField label="Status">{viewingBug.status}</DetailField><DetailField label="Environment">{viewingBug.environment}</DetailField>
            <DetailField label="Release">{releaseById.get(viewingBug.release_id)?.application_name ? `${releaseById.get(viewingBug.release_id).application_name} — ${releaseById.get(viewingBug.release_id).version}` : viewingBug.release_id ? "Release unavailable" : "—"}</DetailField>
            <DetailField label="Test Case">{testCaseById.get(viewingBug.test_case_id) ? `${testCaseById.get(viewingBug.test_case_id).tc_code} — ${testCaseById.get(viewingBug.test_case_id).title}` : viewingBug.test_case_id ? "Test Case unavailable" : "—"}</DetailField>
            <DetailField label="Assigned To">{profileById.get(viewingBug.assigned_to)?.full_name || (viewingBug.assigned_to ? "Assignee unavailable" : "Unassigned")}</DetailField>
            <DetailField label="Publication">{viewingBug.is_published ? "Published" : "Unpublished"}</DetailField><DetailField label="Created">{formatDate(viewingBug.created_at)}</DetailField><DetailField label="Updated">{formatDate(viewingBug.updated_at)}</DetailField>
            <DetailField label="Description">{viewingBug.description}</DetailField><DetailField label="Steps to Reproduce">{viewingBug.steps_to_reproduce}</DetailField><DetailField label="Expected Result">{viewingBug.expected_result}</DetailField><DetailField label="Actual Result">{viewingBug.actual_result}</DetailField><DetailField label="Resolution">{viewingBug.resolution}</DetailField><DetailField label="Reporter ID">{viewingBug.reporter_id}</DetailField>
          </dl>
        </section>
      )}

      <section className="overflow-hidden rounded-xl border border-[#D1D3D4] bg-white">
        <div className="border-b border-slate-100 px-5 py-4 sm:px-6"><h3 className="font-semibold text-slate-900">{viewMode === "list" ? "All Bug Reports" : "Filter Bug Reports"}</h3>{viewMode === "list" && <p className="mt-1 text-xs text-slate-500">Page {pageIndex + 1} · {activePage ? `Showing ${visibleBugs.length} Bug${visibleBugs.length === 1 ? "" : "s"}` : "Page data not loaded"}</p>}</div>
        <div className={`grid gap-3 border-b border-slate-100 p-5 sm:grid-cols-2 sm:px-6 ${viewMode === "list" ? "xl:grid-cols-6" : "xl:grid-cols-5"}`}>
          <label className="text-sm font-medium text-slate-700 xl:col-span-2">Search Bug<input type="search" value={search} onChange={(event) => updateFilters({ search: event.target.value })} placeholder="Search by Bug Code or title" className="mt-2 w-full rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm font-normal" /></label>
          {viewMode === "list" && <label className="text-sm font-medium text-slate-700">Status<select value={statusFilter} onChange={(event) => updateFilters({ status: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm font-normal"><option value="">All Statuses</option>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>}
          <label className="text-sm font-medium text-slate-700">Severity<select value={severityFilter} onChange={(event) => updateFilters({ severity: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm font-normal"><option value="">All Severities</option>{severities.map((severity) => <option key={severity}>{severity}</option>)}</select></label>
          <label className="text-sm font-medium text-slate-700">Release<select value={releaseFilter} onChange={(event) => updateFilters({ release: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm font-normal"><option value="">All Releases</option>{releases.map((release) => <option key={release.id} value={release.id}>{release.application_name} — {release.version}</option>)}</select></label>
          <label className="text-sm font-medium text-slate-700">Test Case<select value={testCaseFilter} onChange={(event) => updateFilters({ testCase: event.target.value })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5 text-sm font-normal"><option value="">All Test Cases</option>{testCases.map((testCase) => <option key={testCase.id} value={testCase.id}>{testCase.tc_code} — {testCase.title}</option>)}</select></label>
          <button type="button" onClick={clearFilters} disabled={!search && !statusFilter && !severityFilter && !releaseFilter && !testCaseFilter} className="justify-self-start rounded-lg border border-[#D1D3D4] px-3 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-50 xl:col-span-6">Clear Search & Filters</button>
        </div>

        {viewMode === "list" && <>
        {loading ? <p className="py-10 text-center text-sm text-slate-500">Loading Bug Reports...</p> : loadError ? <div className="p-5"><p role="alert" className="text-sm text-[#EE242C]">{loadError}</p><button type="button" onClick={refreshBugs} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Try again</button></div> : activePage?.records.length === 0 ? <div className="px-5 py-10 text-center"><p className="text-sm text-slate-500">{pageIndex === 0 ? "No Bug Reports match the current search and filters." : "No Bug Reports are available on this page."}</p><button type="button" onClick={clearFilters} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Clear search and filters</button></div> : activePage ? (
          <div className="overflow-x-auto"><table className="w-full min-w-[1050px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3 sm:px-6">Bug</th><th className="px-5 py-3">Severity</th><th className="px-5 py-3">Status</th><th className="px-5 py-3">Release</th><th className="px-5 py-3">Test Case</th><th className="px-5 py-3">Created</th><th className="px-5 py-3 text-right sm:px-6">Actions</th></tr></thead><tbody className="divide-y divide-slate-100">{visibleBugs.map((bug) => {
            const release = releaseById.get(bug.release_id);
            const testCase = testCaseById.get(bug.test_case_id);
            return <tr key={bug.id}><td className="max-w-sm px-5 py-4 sm:px-6"><p className="font-semibold text-slate-900">{bug.title}</p><p className="mt-1 text-xs text-slate-500">{bug.bug_code}</p></td><td className="px-5 py-4"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${bug.severity === "Critical" || bug.severity === "High" ? "bg-[#EE242C]/10 text-[#EE242C]" : "bg-[#DBA111]/10 text-[#8A6500]"}`}>{bug.severity}</span></td><td className="px-5 py-4"><span className="inline-flex rounded-full bg-[#034694]/10 px-2.5 py-1 text-xs font-semibold text-[#034694]">{bug.status}</span></td><td className="px-5 py-4 text-slate-700">{release ? `${release.application_name} — ${release.version}` : "—"}</td><td className="px-5 py-4 text-slate-700">{testCase ? <><span>{testCase.tc_code}</span><span className="block max-w-xs truncate text-xs text-slate-500">{testCase.title}</span></> : "—"}</td><td className="px-5 py-4 text-slate-600">{formatDate(bug.created_at)}</td><td className="px-5 py-4 sm:px-6"><div className="flex justify-end gap-2"><button type="button" onClick={() => { setViewingBug(bug); setFormOpen(false); setEditingBug(null); setFormError(""); }} className="rounded-md border border-[#034694]/20 px-2.5 py-1.5 text-xs font-semibold text-[#034694] hover:bg-[#034694]/5">View</button><button type="button" onClick={() => startEdit(bug)} disabled={saving || !referencesReady} className="rounded-md border border-[#D1D3D4] px-2.5 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-50">Edit</button><button type="button" onClick={() => handleDelete(bug)} disabled={mutatingId !== null} className="rounded-md border border-[#EE242C]/20 px-2.5 py-1.5 text-xs font-semibold text-[#EE242C] disabled:opacity-50">{mutatingId === bug.id ? "Deleting..." : "Delete"}</button></div></td></tr>;
          })}</tbody></table></div>
        ) : null}
        {!loading && !loadError && activePage && (
          <div className="flex items-center justify-between border-t border-slate-100 px-5 py-4 sm:px-6">
            <button type="button" onClick={() => setPageIndex((current) => Math.max(0, current - 1))} disabled={pageIndex === 0} className="rounded-lg border border-[#D1D3D4] px-4 py-2 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50">Previous</button>
            <span className="text-xs text-slate-500">Page {pageIndex + 1}</span>
            <button type="button" onClick={() => setPageIndex((current) => current + 1)} disabled={!activePage.hasNextPage} className="rounded-lg border border-[#034694]/20 px-4 py-2 text-sm font-semibold text-[#034694] disabled:cursor-not-allowed disabled:opacity-50">Next</button>
          </div>
        )}
        </>}
      </section>

      {viewMode === "board" && (
        <section aria-label="Bug Kanban Board" className="space-y-4">
          {boardLoading && <p role="status" className="rounded-lg border border-[#D1D3D4] bg-white p-5 text-sm text-slate-600">Loading all matching Bug Reports...</p>}
          {!boardLoading && boardError && <div className="rounded-lg border border-[#EE242C]/20 bg-white p-5"><p role="alert" className="text-sm text-[#EE242C]">{boardError}</p><button type="button" onClick={refreshBoard} className="mt-3 rounded-md border border-[#034694]/20 px-3 py-2 text-sm font-semibold text-[#034694] hover:bg-[#034694]/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#034694]">Retry Board load</button></div>}
          {!boardLoading && !boardError && activeBoard && activeBoard.records.length === 0 && <p className="rounded-lg border border-[#D1D3D4] bg-white px-5 py-4 text-center text-sm text-slate-500">No Bug Reports match the current search and filters. All four status columns are shown below.</p>}
          {!boardLoading && !boardError && activeBoard && (
            <div className="overflow-x-auto pb-2">
              <div className="grid min-w-[1120px] grid-cols-4 gap-4">
                {boardColumns.map(({ status, bugs }) => (
                  <section key={status} aria-label={`${status}: ${bugs.length} Bugs`} className="min-h-64 rounded-xl border border-[#D1D3D4] bg-slate-50/80 p-3">
                    <header className="mb-3 flex items-center justify-between gap-2 border-b border-[#D1D3D4] pb-3">
                      <h3 className="text-sm font-bold text-slate-800">{status}</h3>
                      <span className="rounded-full bg-[#034694]/10 px-2.5 py-1 text-xs font-bold text-[#034694]" aria-label={`${bugs.length} Bug Reports`}>{bugs.length}</span>
                    </header>
                    <div className="space-y-3">
                      {bugs.length === 0 && <p className="rounded-lg border border-dashed border-[#D1D3D4] bg-white px-3 py-5 text-center text-xs text-slate-500">No Bugs in this status.</p>}
                      {bugs.map((bug) => {
                        const release = releaseById.get(bug.release_id);
                        const testCase = testCaseById.get(bug.test_case_id);
                        const assignee = profileById.get(bug.assigned_to);
                        return (
                          <article key={bug.id} className="rounded-lg border border-[#D1D3D4] bg-white p-3 shadow-sm">
                            <button type="button" onClick={() => { setViewingBug(bug); setFormOpen(false); setEditingBug(null); setFormError(""); }} className="block w-full rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#034694]">
                              <span className="text-xs font-bold text-[#034694]">{bug.bug_code}</span>
                              <span className="mt-1 block break-words text-sm font-semibold text-slate-900">{bug.title}</span>
                            </button>
                            <div className="mt-3 flex flex-wrap items-center gap-2"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${bug.severity === "Critical" || bug.severity === "High" ? "bg-[#EE242C]/10 text-[#EE242C]" : "bg-[#DBA111]/10 text-[#8A6500]"}`}>Severity: {bug.severity}</span></div>
                            <dl className="mt-3 space-y-2 text-xs">
                              <div><dt className="font-semibold text-slate-500">Release</dt><dd className="mt-0.5 break-words text-slate-700">{release ? `${release.application_name} — ${release.version}` : "—"}</dd></div>
                              <div><dt className="font-semibold text-slate-500">Test Case</dt><dd className="mt-0.5 break-words text-slate-700">{testCase ? `${testCase.tc_code} — ${testCase.title}` : "—"}</dd></div>
                              {bug.assigned_to && <div><dt className="font-semibold text-slate-500">Assignee</dt><dd className="mt-0.5 break-words text-slate-700">{assignee?.full_name || "Assignee unavailable"}</dd></div>}
                            </dl>
                            <label className="mt-3 block text-xs font-semibold text-slate-700">Change status
                              <select aria-label={`Change status for ${bug.bug_code}`} value={bug.status} disabled={Boolean(statusMutations[bug.id])} onChange={(event) => updateBugStatus(bug, event.target.value)} className="mt-1 w-full rounded-md border border-[#D1D3D4] bg-white px-2.5 py-2 text-xs font-medium focus:border-[#034694] focus:outline-none focus:ring-2 focus:ring-[#034694]/15 disabled:cursor-wait disabled:opacity-60">
                                {statuses.map((option) => <option key={option} value={option}>{option}</option>)}
                              </select>
                            </label>
                            {statusMutations[bug.id] && <p role="status" className="mt-2 text-xs text-slate-500">Saving status...</p>}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default AdminBugsPage;
