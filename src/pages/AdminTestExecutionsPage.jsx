import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { useAuth } from "../context/useAuth";
import { supabase } from "../lib/supabase";

const statuses = ["Passed", "Failed", "Blocked"];
const executionPageSize = 500;
const latestRpcBatchSize = 500;
const emptyForm = { release_id: "", test_case_id: "", status: "Passed", actual_result: "", execution_notes: "" };
const executionFields = `id, test_case_id, release_id, status, actual_result, execution_notes, executed_by, executed_at, created_at, updated_at, release_test_cases!execution_release_scope_fk!inner(releases!inner(id, application_name, version, is_published), test_cases!inner(id, tc_code, title, is_published, modules!inner(name, is_published)))`;
const mutationLocks = new Set();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getPairKey(releaseId, testCaseId) {
  return `${releaseId}:${testCaseId}`;
}

function getExecutionCursor(record) {
  return { executedAt: record.executed_at, createdAt: record.created_at, id: record.id };
}

function applyExecutionCursor(query, cursor) {
  if (!cursor) return query;
  const { executedAt, createdAt, id } = cursor;
  return query.or(`executed_at.lt.${executedAt},and(executed_at.eq.${executedAt},created_at.lt.${createdAt}),and(executed_at.eq.${executedAt},created_at.eq.${createdAt},id.lt.${id})`);
}

function escapePostgrestSearch(value) {
  return `"*${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}*"`;
}

function applyExecutionFilters(query, filters) {
  let filteredQuery = query;
  if (filters.release_id) filteredQuery = filteredQuery.eq("release_id", filters.release_id);
  if (filters.test_case_id) filteredQuery = filteredQuery.eq("test_case_id", filters.test_case_id);
  if (filters.status) filteredQuery = filteredQuery.eq("status", filters.status);
  if (filters.from) filteredQuery = filteredQuery.gte("executed_at", new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to) {
    const endDate = new Date(`${filters.to}T00:00:00`);
    endDate.setDate(endDate.getDate() + 1);
    filteredQuery = filteredQuery.lt("executed_at", endDate.toISOString());
  }
  const search = filters.search.trim();
  if (search) {
    const pattern = escapePostgrestSearch(search);
    filteredQuery = filteredQuery.or(`tc_code.ilike.${pattern},title.ilike.${pattern}`, { referencedTable: "release_test_cases.test_cases" });
  }
  return filteredQuery;
}

function errorMessage(error, action) {
  if (error?.code === "23502") return "Actual Result wajib diisi.";
  if (error?.code === "23503") return "Release, Test Case, atau identitas Admin tidak valid. Pastikan Test Case masih termasuk scope Release.";
  if (error?.code === "23514") return "Status execution tidak valid. Pilih Passed, Failed, atau Blocked.";
  if (error?.code === "42501") return "Akses ditolak oleh kebijakan database. Periksa sesi Admin dan coba kembali.";
  if (error?.code === "23505") return "Execution yang sama sudah diproses. Muat ulang history sebelum mencoba lagi.";
  console.error(`Failed to ${action} Test Execution:`, error);
  return `Gagal ${action} Test Execution. Silakan coba kembali.`;
}

function formatDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

function TestExecutionForm({ form, setForm, releases, scopeCases, scopeLoading, editing, busy, error, onSubmit, onCancel }) {
  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));
  return (
    <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-6">
      <div className="mb-5"><h2 className="font-semibold text-slate-900">{editing ? "Correct Execution" : "Record Test Execution"}</h2><p className="mt-1 text-xs text-slate-500">{editing ? "Release, Test Case, execution time, and executor remain unchanged." : "A new submission creates a new history record."}</p></div>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="text-sm font-medium text-slate-700">Release <span className="text-[#EE242C]">*</span><select required disabled={editing || busy} value={form.release_id} onChange={(event) => setForm({ ...form, release_id: event.target.value, test_case_id: "" })} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5"><option value="">Select Release</option>{releases.map((release) => <option key={release.id} value={release.id}>{release.application_name} — {release.version}</option>)}</select></label>
          <label className="text-sm font-medium text-slate-700">Test Case in Release Scope <span className="text-[#EE242C]">*</span><select required disabled={editing || busy || !form.release_id || scopeLoading} value={form.test_case_id} onChange={(event) => update("test_case_id", event.target.value)} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5"><option value="">{scopeLoading ? "Loading scope..." : "Select Test Case"}</option>{scopeCases.map((entry) => <option key={entry.test_case_id} value={entry.test_case_id}>{entry.test_cases?.tc_code} — {entry.test_cases?.title}</option>)}</select></label>
          <label className="text-sm font-medium text-slate-700">Status <span className="text-[#EE242C]">*</span><select required disabled={busy} value={form.status} onChange={(event) => update("status", event.target.value)} className="mt-2 w-full rounded-lg border border-[#D1D3D4] bg-white px-3 py-2.5">{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label className="text-sm font-medium text-slate-700 md:row-span-2">Actual Result <span className="text-[#EE242C]">*</span><textarea required rows={5} disabled={busy} value={form.actual_result} onChange={(event) => update("actual_result", event.target.value)} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-slate-700">Execution Notes <span className="font-normal text-slate-400">(optional)</span><textarea rows={3} disabled={busy} value={form.execution_notes} onChange={(event) => update("execution_notes", event.target.value)} className="mt-2 w-full resize-y rounded-lg border border-[#D1D3D4] px-3 py-2.5" /></label>
        </div>
        {error && <p role="alert" className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3 text-sm text-[#EE242C]">{error}</p>}
        <div className="flex gap-2"><button type="submit" disabled={busy} className="rounded-lg bg-[#034694] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Saving..." : editing ? "Save Correction" : "Record Execution"}</button>{editing && <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg border border-[#D1D3D4] px-4 py-2.5 text-sm font-semibold text-slate-700 disabled:opacity-60">Cancel</button>}</div>
      </form>
    </section>
  );
}

function AdminTestExecutionsPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRelease = searchParams.get("release") ?? "";
  const [recordPages, setRecordPages] = useState([]);
  const [latestByPair, setLatestByPair] = useState(() => new Map());
  const [latestLoading, setLatestLoading] = useState(false);
  const [latestError, setLatestError] = useState("");
  const [pageEndCursors, setPageEndCursors] = useState([]);
  const [pageHasMore, setPageHasMore] = useState([]);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [releases, setReleases] = useState([]);
  const [testCases, setTestCases] = useState([]);
  const [scopeCases, setScopeCases] = useState([]);
  const [filters, setFilters] = useState({ search: "", release_id: initialRelease, test_case_id: "", status: "", from: "", to: "" });
  const [form, setForm] = useState({ ...emptyForm, release_id: initialRelease });
  const [editingId, setEditingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState("");
  const [scopeLoading, setScopeLoading] = useState(false);
  const [referenceError, setReferenceError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [formError, setFormError] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const scopeRequestSequence = useRef(0);
  const historyGeneration = useRef(0);
  const latestGeneration = useRef(0);
  const latestCache = useRef(new Map());
  const latestPending = useRef(new Set());
  const latestFailedPairs = useRef(new Map());
  const latestRequestCount = useRef(0);
  const pageRequestBusy = useRef(false);
  const pageNavigationBusy = useRef(false);
  const mounted = useRef(false);
  const [historyReload, setHistoryReload] = useState(0);

  const fetchReferenceData = useCallback(async () => {
    const [releaseResult, caseResult] = await Promise.all([
      supabase.from("releases").select("id, application_name, version").order("created_at", { ascending: false }),
      supabase.from("test_cases").select("id, tc_code, title").order("tc_code", { ascending: true }),
    ]);
    if (releaseResult.error) throw releaseResult.error;
    if (caseResult.error) throw caseResult.error;
    setReleases(releaseResult.data ?? []);
    setTestCases(caseResult.data ?? []);
  }, []);

  const fetchExecutionPage = useCallback(async (cursor) => {
    const query = applyExecutionCursor(applyExecutionFilters(
      supabase.from("test_executions").select(executionFields)
        .order("executed_at", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false }),
      filters,
    ),
      cursor,
    );
    const { data, error } = await query.limit(executionPageSize);
    if (error) throw error;
    return data ?? [];
  }, [filters]);

  const fetchLatestExecutions = useCallback(async (records) => {
    const requestGeneration = latestGeneration.current;
    const pairsByKey = new Map();
    for (const record of records) {
      const { release_id: releaseId, test_case_id: testCaseId } = record;
      if (!uuidPattern.test(releaseId ?? "") || !uuidPattern.test(testCaseId ?? "")) continue;
      const key = getPairKey(releaseId, testCaseId);
      if (!latestCache.current.has(key) && !latestPending.current.has(key)) {
        pairsByKey.set(key, { key, release_id: releaseId, test_case_id: testCaseId });
      }
    }

    const pairs = [...pairsByKey.values()];
    if (!pairs.length) return;

    pairs.forEach(({ key }) => latestPending.current.add(key));
    latestRequestCount.current += 1;
    setLatestLoading(true);

    const batches = [];
    for (let offset = 0; offset < pairs.length; offset += latestRpcBatchSize) {
      batches.push(pairs.slice(offset, offset + latestRpcBatchSize));
    }

    try {
      const results = await Promise.all(batches.map(async (batch) => {
        try {
          const { data, error } = await supabase.rpc("get_latest_test_executions", {
            p_pairs: batch.map(({ release_id, test_case_id }) => ({ release_id, test_case_id })),
          });
          if (error) throw error;

          const batchResults = new Map(batch.map(({ key }) => [key, null]));
          for (const result of data ?? []) {
            const key = getPairKey(result.release_id, result.test_case_id);
            if (batchResults.has(key) && typeof result.execution_id === "string") {
              batchResults.set(key, result.execution_id);
            }
          }
          return { batch, batchResults };
        } catch (error) {
          return { batch, error };
        }
      }));

      if (requestGeneration !== latestGeneration.current) return;

      const resolvedPairs = new Map();
      const failedPairs = [];
      for (const result of results) {
        if (!result.error) {
          for (const [key, executionId] of result.batchResults) resolvedPairs.set(key, executionId);
        } else {
          failedPairs.push(...result.batch);
          console.error("Failed to load latest Test Executions:", result.error);
        }
      }

      for (const [key, executionId] of resolvedPairs) {
        latestCache.current.set(key, executionId);
        latestPending.current.delete(key);
        latestFailedPairs.current.delete(key);
      }
      failedPairs.forEach((pair) => {
        latestPending.current.delete(pair.key);
        latestFailedPairs.current.set(pair.key, pair);
      });

      if (resolvedPairs.size) {
        setLatestByPair((current) => {
          const next = new Map(current);
          for (const [key, executionId] of resolvedPairs) next.set(key, executionId);
          return next;
        });
      }
      setLatestError(latestFailedPairs.current.size
        ? "Gagal memeriksa Latest Execution untuk sebagian pasangan. Coba lagi."
        : "");
    } finally {
      if (requestGeneration === latestGeneration.current) {
        latestRequestCount.current = Math.max(0, latestRequestCount.current - 1);
        setLatestLoading(latestRequestCount.current > 0);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const initializeReferences = async () => {
      try {
        await fetchReferenceData();
        if (mounted.current) setReferenceError("");
      } catch (error) {
        console.error("Failed to load Test Execution references:", error);
        if (mounted.current) setReferenceError("Gagal memuat Release atau Test Case. Periksa akses database dan coba kembali.");
      }
    };
    initializeReferences();
    return () => {
      mounted.current = false;
      historyGeneration.current += 1;
      latestGeneration.current += 1;
    };
  }, [fetchReferenceData]);

  useEffect(() => {
    const generation = historyGeneration.current;
    const initializeHistory = async () => {
      try {
        const page = await fetchExecutionPage(null);
        if (generation !== historyGeneration.current) return;
        setRecordPages([page]);
        setPageEndCursors([page.length ? getExecutionCursor(page[page.length - 1]) : null]);
        setPageHasMore([page.length === executionPageSize]);
        setActivePageIndex(0);
        setHistoryError("");
        void fetchLatestExecutions(page);
      } catch (error) {
        if (generation !== historyGeneration.current) return;
        console.error("Failed to load Test Execution history:", error);
        setHistoryError(error?.code === "42501" ? "Akses ditolak oleh kebijakan database. Pastikan sesi Admin masih aktif." : "Gagal memuat Execution History. Periksa akses database dan coba kembali.");
      } finally {
        if (generation === historyGeneration.current) setLoading(false);
      }
    };
    initializeHistory();
    return () => { historyGeneration.current += 1; };
  }, [fetchExecutionPage, fetchLatestExecutions, filters, historyReload]);

  useEffect(() => {
    pageNavigationBusy.current = false;
  }, [activePageIndex]);

  const resetHistory = () => {
    historyGeneration.current += 1;
    latestGeneration.current += 1;
    latestCache.current.clear();
    latestPending.current.clear();
    latestFailedPairs.current.clear();
    latestRequestCount.current = 0;
    setLatestByPair(new Map());
    setLatestLoading(false);
    setLatestError("");
    pageRequestBusy.current = false;
    pageNavigationBusy.current = false;
    setRecordPages([]);
    setPageEndCursors([]);
    setPageHasMore([]);
    setActivePageIndex(0);
    setLoading(true);
    setLoadingMore(false);
    setHistoryError("");
    setPageError("");
  };

  const updateFilters = (nextFilters) => {
    resetHistory();
    setFilters(nextFilters);
  };

  const refreshHistory = () => {
    resetHistory();
    setHistoryReload((current) => current + 1);
  };

  const goToPreviousPage = () => {
    if (pageNavigationBusy.current || pageRequestBusy.current || loadingMore || activePageIndex === 0) return;
    pageNavigationBusy.current = true;
    setPageError("");
    setActivePageIndex((current) => Math.max(0, current - 1));
  };

  const goToNextPage = async () => {
    if (pageNavigationBusy.current || loadingMore || pageRequestBusy.current) return;
    if (activePageIndex < recordPages.length - 1) {
      pageNavigationBusy.current = true;
      setPageError("");
      setActivePageIndex((current) => current + 1);
      return;
    }
    if (!pageHasMore[activePageIndex] || !pageEndCursors[activePageIndex]) return;

    const generation = historyGeneration.current;
    const cursor = pageEndCursors[activePageIndex];
    pageRequestBusy.current = true;
    setLoadingMore(true);
    setPageError("");
    try {
      const page = await fetchExecutionPage(cursor);
      if (generation !== historyGeneration.current) return;
      if (!page.length) {
        setPageHasMore((current) => current.map((hasMore, index) => index === activePageIndex ? false : hasMore));
        return;
      }
      setRecordPages((current) => [...current.slice(0, activePageIndex + 1), page]);
      setPageEndCursors((current) => [...current.slice(0, activePageIndex + 1), getExecutionCursor(page[page.length - 1])]);
      setPageHasMore((current) => [...current.slice(0, activePageIndex + 1), page.length === executionPageSize]);
      setActivePageIndex((current) => current + 1);
      void fetchLatestExecutions(page);
    } catch (error) {
      if (generation !== historyGeneration.current) return;
      console.error("Failed to load next Test Execution history page:", error);
      setPageError(error?.code === "42501" ? "Akses ditolak oleh kebijakan database saat memuat halaman berikutnya." : "Gagal memuat halaman berikutnya. Coba kembali.");
    } finally {
      if (generation === historyGeneration.current) {
        pageRequestBusy.current = false;
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    const requestId = ++scopeRequestSequence.current;
    const isCurrentRequest = () => active && requestId === scopeRequestSequence.current;
    const loadScope = async () => {
      setScopeCases([]);
      if (!form.release_id || editingId) { setScopeLoading(false); return; }
      setScopeLoading(true);
      try {
        const { data, error } = await supabase.from("release_test_cases").select("test_case_id, test_cases(id, tc_code, title)").eq("release_id", form.release_id).order("created_at", { ascending: true });
        if (error) throw error;
        if (isCurrentRequest()) setScopeCases(data ?? []);
      } catch (error) {
        if (isCurrentRequest()) {
          console.error("Failed to load Release scope for Test Execution:", error);
          setFormError(error?.code === "42501" ? "Tidak dapat membaca Release scope karena akses database ditolak." : "Gagal memuat Release scope. Test Execution belum dapat dibuat.");
          setScopeCases([]);
        }
      } finally { if (isCurrentRequest()) setScopeLoading(false); }
    };
    loadScope();
    return () => {
      active = false;
      if (scopeRequestSequence.current === requestId) scopeRequestSequence.current += 1;
    };
  }, [form.release_id, editingId]);

  const currentPageRecords = useMemo(() => recordPages[activePageIndex] ?? [], [activePageIndex, recordPages]);
  const hasNextPage = activePageIndex < recordPages.length - 1 || Boolean(pageHasMore[activePageIndex]);

  const visibleRecords = currentPageRecords;
  const latestIds = useMemo(() => new Set(visibleRecords
    .filter((record) => latestByPair.get(getPairKey(record.release_id, record.test_case_id)) === record.id)
    .map((record) => record.id)), [latestByPair, visibleRecords]);

  const clearFilters = () => {
    updateFilters({ search: "", release_id: "", test_case_id: "", status: "", from: "", to: "" });
    setSearchParams({}, { replace: true });
  };

  const beginEdit = (record) => {
    setEditingId(record.id);
    setForm({ release_id: record.release_id, test_case_id: record.test_case_id, status: record.status, actual_result: record.actual_result ?? "", execution_notes: record.execution_notes ?? "" });
    setFormError("");
    setFeedback(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const cancelEdit = () => { setEditingId(null); setForm({ ...emptyForm, release_id: filters.release_id }); setFormError(""); };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (busy || !user?.id) { setFormError("Sesi Admin tidak tersedia. Silakan login kembali."); return; }
    const lockKey = editingId ?? `create:${form.release_id}:${form.test_case_id}`;
    if (mutationLocks.has(lockKey)) return;
    const actualResult = form.actual_result.trim();
    if (!statuses.includes(form.status)) { setFormError("Pilih status execution yang tersedia."); return; }
    if (!actualResult) { setFormError("Actual Result wajib diisi."); return; }
    if (!editingId && (!form.release_id || !form.test_case_id || !scopeCases.some((entry) => entry.test_case_id === form.test_case_id))) {
      setFormError("Pilih Test Case yang tercantum dalam scope Release terpilih."); return;
    }
    mutationLocks.add(lockKey);
    setBusy(true); setFormError(""); setFeedback(null);
    const submittedId = editingId;
    try {
      let query;
      if (submittedId) {
        query = supabase.from("test_executions").update({ status: form.status, actual_result: actualResult, execution_notes: form.execution_notes.trim() || null }).eq("id", submittedId).select("id, test_case_id, release_id, status, actual_result, execution_notes, executed_by, executed_at").maybeSingle();
      } else {
        query = supabase.from("test_executions").insert({ release_id: form.release_id, test_case_id: form.test_case_id, status: form.status, actual_result: actualResult, execution_notes: form.execution_notes.trim() || null, executed_by: user.id }).select("id, test_case_id, release_id, status, actual_result, execution_notes, executed_by, executed_at").maybeSingle();
      }
      const { data, error } = await query;
      if (error) throw error;
      const original = submittedId ? recordPages.flat().find((row) => row.id === submittedId) : null;
      if (!data || data.status !== form.status || data.actual_result !== actualResult || data.executed_by !== (original?.executed_by ?? user.id) || (submittedId ? data.id !== submittedId || data.executed_at !== original?.executed_at : data.release_id !== form.release_id || data.test_case_id !== form.test_case_id)) {
        throw new Error("Database tidak mengembalikan record Test Execution yang sesuai.");
      }
      if (!mounted.current) return;
      setFeedback({ type: "success", message: submittedId ? "Execution berhasil dikoreksi. Waktu dan pelaksana awal tetap dipertahankan." : "Execution baru berhasil dicatat." });
      setEditingId(null);
      setForm({ ...emptyForm, release_id: filters.release_id });
      resetHistory();
      setHistoryReload((current) => current + 1);
    } catch (error) {
      if (mounted.current) setFormError(error?.message?.startsWith("Database tidak mengembalikan") ? error.message : errorMessage(error, submittedId ? "mengoreksi" : "mencatat"));
    } finally {
      mutationLocks.delete(lockKey);
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header><p className="text-sm font-semibold text-[#6A7AB5]">Day 7 · Test Execution</p><h1 className="mt-1 text-2xl font-bold text-slate-900">Test Executions</h1><p className="mt-2 text-sm text-slate-500">Create executions within Release scope and retain the full correction history.</p></header>
      {feedback && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700">{feedback.message}</p>}
      {referenceError && <p role="alert" className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3 text-sm text-[#EE242C]">{referenceError}</p>}
      {formError && !editingId && !form.release_id && <p role="alert" className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3 text-sm text-[#EE242C]">{formError}</p>}
      <TestExecutionForm form={form} setForm={setForm} releases={releases} scopeCases={scopeCases} scopeLoading={scopeLoading} editing={Boolean(editingId)} busy={busy} error={formError} onSubmit={handleSubmit} onCancel={cancelEdit} />

      <section className="space-y-4 rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-6">
        <div><h2 className="font-semibold text-slate-900">Execution History</h2><p className="mt-1 text-xs text-slate-500">Latest is calculated per Release and Test Case using execution time, creation time, then ID.</p></div>
        {latestError && <div className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-3"><p role="alert" className="text-sm text-[#EE242C]">{latestError}</p><button type="button" onClick={() => void fetchLatestExecutions([...latestFailedPairs.current.values()])} disabled={latestLoading} className="mt-2 text-sm font-semibold text-[#034694] hover:underline disabled:opacity-50">{latestLoading ? "Checking Latest..." : "Retry Latest check"}</button></div>}
        {latestLoading && <p role="status" className="text-xs text-slate-500">Checking Latest Execution...</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-xs font-medium text-slate-600">Search TC Code or title<input value={filters.search} onChange={(event) => updateFilters({ ...filters, search: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-600">Release<select value={filters.release_id} onChange={(event) => updateFilters({ ...filters, release_id: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] bg-white px-3 py-2 text-sm"><option value="">All Releases</option>{releases.map((release) => <option key={release.id} value={release.id}>{release.application_name} — {release.version}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Test Case<select value={filters.test_case_id} onChange={(event) => updateFilters({ ...filters, test_case_id: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] bg-white px-3 py-2 text-sm"><option value="">All Test Cases</option>{testCases.map((testCase) => <option key={testCase.id} value={testCase.id}>{testCase.tc_code} — {testCase.title}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Status<select value={filters.status} onChange={(event) => updateFilters({ ...filters, status: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] bg-white px-3 py-2 text-sm"><option value="">All Statuses</option>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Executed from<input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => updateFilters({ ...filters, from: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] px-3 py-2 text-sm" /></label>
          <label className="text-xs font-medium text-slate-600">Executed to<input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => updateFilters({ ...filters, to: event.target.value })} className="mt-1 w-full rounded-md border border-[#D1D3D4] px-3 py-2 text-sm" /></label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-slate-500">Page {activePageIndex + 1}{recordPages.length > 1 ? ` of ${recordPages.length} loaded` : ""} · {visibleRecords.length} execution{visibleRecords.length === 1 ? "" : "s"} on this page</p><div className="flex gap-3"><button type="button" onClick={clearFilters} className="text-sm font-semibold text-slate-600 hover:underline">Clear Filters</button><button type="button" onClick={refreshHistory} disabled={loading || loadingMore} className="text-sm font-semibold text-[#034694] hover:underline disabled:opacity-50">{loading ? "Loading..." : "Refresh"}</button></div></div>
        {historyError ? <div><p role="alert" className="text-sm text-[#EE242C]">{historyError}</p><button onClick={refreshHistory} className="mt-2 text-sm font-semibold text-[#034694]">Try again</button></div> : loading ? <p className="py-8 text-center text-sm text-slate-500">Loading Execution History...</p> : visibleRecords.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">No executions match the current filters.</p> : (
          <div className="overflow-x-auto rounded-lg border border-[#D1D3D4]"><table className="w-full min-w-[1100px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Test Case / Release</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Actual Result / Notes</th><th className="px-4 py-3">Executed At / By</th><th className="px-4 py-3">Latest</th><th className="px-4 py-3 text-right">Action</th></tr></thead><tbody className="divide-y divide-slate-100">{visibleRecords.map((record) => <tr key={record.id} className={latestIds.has(record.id) ? "bg-[#034694]/[0.025]" : ""}><td className="max-w-xs px-4 py-4"><p className="font-semibold text-slate-900">{record.release_test_cases?.test_cases?.tc_code} · {record.release_test_cases?.test_cases?.title}</p><p className="mt-1 text-xs text-slate-500">{record.release_test_cases?.releases?.application_name} — {record.release_test_cases?.releases?.version}</p></td><td className="px-4 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${record.status === "Passed" ? "bg-green-50 text-green-700" : record.status === "Failed" ? "bg-[#EE242C]/10 text-[#EE242C]" : "bg-[#DBA111]/10 text-[#8A6500]"}`}>{record.status}</span></td><td className="max-w-sm px-4 py-4"><p className="whitespace-pre-wrap break-words text-slate-700">{record.actual_result}</p><p className="mt-2 whitespace-pre-wrap break-words text-xs text-slate-500">{record.execution_notes || "No notes"}</p></td><td className="px-4 py-4 text-xs text-slate-600"><p>{formatDate(record.executed_at)}</p><p className="mt-1 break-all">{record.executed_by}</p></td><td className="px-4 py-4">{latestIds.has(record.id) && <span className="rounded-full bg-[#034694]/10 px-2.5 py-1 text-xs font-semibold text-[#034694]">Latest</span>}</td><td className="px-4 py-4 text-right"><button type="button" disabled={busy} onClick={() => beginEdit(record)} className="rounded-md border border-[#034694]/20 px-2.5 py-1.5 text-xs font-semibold text-[#034694] disabled:opacity-50">Edit</button></td></tr>)}</tbody></table></div>
        )}
        {pageError && <div><p role="alert" className="text-sm text-[#EE242C]">{pageError}</p><button type="button" onClick={goToNextPage} disabled={loadingMore} className="mt-2 text-sm font-semibold text-[#034694]">Retry Next</button></div>}
        {!historyError && <nav aria-label="Execution history pagination" className="flex items-center justify-center gap-3">
          <button type="button" onClick={goToPreviousPage} disabled={loading || loadingMore || activePageIndex === 0} className="rounded-lg border border-[#D1D3D4] px-4 py-2 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-50">Previous</button>
          <span aria-live="polite" className="text-sm text-slate-600">Page {activePageIndex + 1}</span>
          <button type="button" onClick={goToNextPage} disabled={loading || loadingMore || !hasNextPage} className="rounded-lg border border-[#034694]/20 px-4 py-2 text-sm font-semibold text-[#034694] disabled:cursor-not-allowed disabled:opacity-50">{loadingMore ? "Loading..." : "Next"}</button>
        </nav>}
      </section>
      <p className="text-xs text-slate-500">Editing corrects one record and preserves its original execution timestamp and executor. Execution records cannot be deleted.</p>
      <Link to="/admin/releases" className="inline-flex text-sm font-semibold text-[#034694] hover:underline">Back to Releases</Link>
    </div>
  );
}

export default AdminTestExecutionsPage;
