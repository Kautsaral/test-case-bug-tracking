import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { supabase } from "../lib/supabase";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emptyScopeSnapshot = Object.freeze({ generation: 0, mutationType: null, mutationToken: null, feedback: null });
const scopeRegistry = new Map();
const scopeRegistryListeners = new Map();

function getScopeKey(releaseId) {
  return releaseId?.toLowerCase() ?? "";
}

function getScopeSnapshot(releaseId) {
  const key = getScopeKey(releaseId);
  if (!scopeRegistry.has(key)) scopeRegistry.set(key, emptyScopeSnapshot);
  return scopeRegistry.get(key);
}

function subscribeToScope(releaseId, listener) {
  const key = getScopeKey(releaseId);
  const listeners = scopeRegistryListeners.get(key) ?? new Set();
  listeners.add(listener);
  scopeRegistryListeners.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) scopeRegistryListeners.delete(key);
  };
}

function updateScopeSnapshot(releaseId, update) {
  const key = getScopeKey(releaseId);
  const current = getScopeSnapshot(releaseId);
  const next = update(current);
  if (next === current) return current;
  scopeRegistry.set(key, next);
  scopeRegistryListeners.get(key)?.forEach((listener) => listener());
  return next;
}

function beginScopeMutation(releaseId, type) {
  const token = Symbol(type);
  let started = false;
  updateScopeSnapshot(releaseId, (current) => {
    if (current.mutationToken) return current;
    started = true;
    return { ...current, mutationType: type, mutationToken: token, feedback: null };
  });
  return started ? token : null;
}

function finishScopeMutation(releaseId, token, feedback) {
  updateScopeSnapshot(releaseId, (current) => {
    if (current.mutationToken !== token) return current;
    return { ...current, mutationType: null, mutationToken: null, feedback };
  });
}

function invalidateScopeFetches(releaseId) {
  return updateScopeSnapshot(releaseId, (current) => ({
    ...current,
    generation: current.generation + 1,
  })).generation;
}

function getScopeMutationError(error, action) {
  if (error?.code === "23505") {
    return "Test Case ini sudah termasuk dalam scope Release tersebut.";
  }
  if (error?.code === "23503") {
    const constraint = `${error.constraint ?? ""} ${error.details ?? ""}`.toLowerCase();
    if (action === "remove" || constraint.includes("execution_release_scope_fk")) {
      return "Test Case tidak dapat dikeluarkan karena sudah memiliki Execution History atau masih direferensikan data terkait.";
    }
    return "Release atau Test Case tidak ditemukan atau tidak dapat dihubungkan.";
  }
  if (error?.code === "42501") {
    return "Akses ditolak oleh kebijakan database. Pastikan sesi Admin masih aktif.";
  }
  console.error(`Failed to ${action} Release Test Case scope:`, error);
  return action === "load"
    ? "Gagal memuat data Test Case scope. Silakan coba kembali."
    : `Gagal ${action === "add" ? "menambahkan" : "mengeluarkan"} Test Case dari scope. Silakan coba kembali.`;
}

function ReleaseTestCaseScopeManager({ releaseId }) {
  const activeReleaseId = useRef(releaseId);
  const mounted = useRef(false);
  const requestSequence = useRef(0);
  const observedGeneration = useRef({ releaseId, generation: getScopeSnapshot(releaseId).generation });
  const skipGenerationRefresh = useRef(null);
  const [includedCases, setIncludedCases] = useState([]);
  const [availableCases, setAvailableCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");

  const subscribe = useCallback((listener) => subscribeToScope(releaseId, listener), [releaseId]);
  const getSnapshot = useCallback(() => getScopeSnapshot(releaseId), [releaseId]);
  const scopeState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const mutationBusy = Boolean(scopeState.mutationToken);

  useLayoutEffect(() => {
    activeReleaseId.current = releaseId;
  }, [releaseId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSequence.current += 1;
    };
  }, []);

  const fetchScope = useCallback(async ({ background = false } = {}) => {
    const requestId = ++requestSequence.current;
    const fetchGeneration = getScopeSnapshot(releaseId).generation;
    const isCurrentRequest = () =>
      mounted.current &&
      activeReleaseId.current === releaseId &&
      requestId === requestSequence.current &&
      fetchGeneration === getScopeSnapshot(releaseId).generation;

    if (!background) {
      setLoading(true);
      setLoadError("");
      setIncludedCases([]);
      setAvailableCases([]);
    }
    setRefreshError("");

    if (!uuidPattern.test(releaseId ?? "")) {
      if (isCurrentRequest()) {
        if (background) setRefreshError("ID Release tidak valid.");
        else {
          setLoadError("ID Release tidak valid.");
          setLoading(false);
        }
      }
      return false;
    }

    try {
      const [scopeResult, testCaseResult] = await Promise.all([
        supabase
          .from("release_test_cases")
          .select("id, release_id, test_case_id, created_at, test_cases(id, tc_code, title, priority, modules(name))")
          .eq("release_id", releaseId)
          .order("created_at", { ascending: true }),
        supabase
          .from("test_cases")
          .select("id, tc_code, title, priority, modules(name)")
          .order("tc_code", { ascending: true }),
      ]);

      if (!isCurrentRequest()) return false;
      if (scopeResult.error) {
        const error = new Error("Scope query failed");
        error.cause = scopeResult.error;
        error.query = "scope";
        throw error;
      }
      if (testCaseResult.error) {
        const error = new Error("Test Case query failed");
        error.cause = testCaseResult.error;
        error.query = "test-cases";
        throw error;
      }

      const nextIncluded = scopeResult.data ?? [];
      const includedIds = new Set(nextIncluded.map((entry) => entry.test_case_id));
      setIncludedCases(nextIncluded);
      setAvailableCases((testCaseResult.data ?? []).filter((testCase) => !includedIds.has(testCase.id)));
      return true;
    } catch (error) {
      if (isCurrentRequest()) {
        const sourceError = error.cause ?? error;
        const subject = error.query === "scope" ? "relasi Release" : error.query === "test-cases" ? "daftar Test Case" : "data scope";
        console.error(`Failed to load ${subject}:`, sourceError);
        if (background) setRefreshError(`Scope berhasil diperbarui, tetapi ${subject} gagal dimuat ulang. Silakan coba refresh.`);
        else setLoadError(`Gagal memuat ${subject}. Periksa akses database dan coba kembali.`);
      }
      return false;
    } finally {
      if (!background && isCurrentRequest()) setLoading(false);
    }
  }, [releaseId]);

  useEffect(() => {
    const initializeScope = async () => {
      await fetchScope();
    };
    initializeScope();
  }, [fetchScope]);

  useEffect(() => {
    const previous = observedGeneration.current;
    observedGeneration.current = { releaseId, generation: scopeState.generation };
    const skipped = skipGenerationRefresh.current;
    if (skipped?.releaseId === releaseId && skipped.generation === scopeState.generation) {
      skipGenerationRefresh.current = null;
      return;
    }
    if (previous.releaseId === releaseId && previous.generation !== scopeState.generation) {
      fetchScope({ background: true });
    }
  }, [fetchScope, releaseId, scopeState.generation]);

  const refreshAfterMutation = async (mutationId) => {
    const nextGeneration = getScopeSnapshot(mutationId).generation + 1;
    if (mounted.current && activeReleaseId.current === mutationId) {
      skipGenerationRefresh.current = { releaseId: mutationId, generation: nextGeneration };
    }
    invalidateScopeFetches(mutationId);
    if (!mounted.current || activeReleaseId.current !== mutationId) return null;
    return fetchScope({ background: true });
  };

  const handleAdd = async (testCase) => {
    const mutationId = releaseId;
    if (!mounted.current || activeReleaseId.current !== mutationId || getScopeSnapshot(mutationId).mutationToken) return;
    const mutationToken = beginScopeMutation(mutationId, "add");
    if (!mutationToken) return;

    let feedback = null;
    try {
      const { data, error } = await supabase
        .from("release_test_cases")
        .insert({ release_id: mutationId, test_case_id: testCase.id })
        .select("id, release_id, test_case_id, created_at")
        .maybeSingle();

      if (error) throw error;
      if (!data || data.release_id !== mutationId || data.test_case_id !== testCase.id) {
        throw new Error("Database tidak mengembalikan relasi Release-Test Case yang sesuai.");
      }

      const refreshed = await refreshAfterMutation(mutationId);
      feedback = refreshed === false
        ? { type: "warning", message: "Test Case berhasil ditambahkan, tetapi daftar scope gagal diperbarui." }
        : { type: "success", message: `${testCase.tc_code} berhasil ditambahkan ke scope Release.` };
    } catch (error) {
      feedback = { type: "error", message: getScopeMutationError(error.cause ?? error, "add") };
    } finally {
      finishScopeMutation(mutationId, mutationToken, feedback);
    }
  };

  const handleRemove = async (scopeEntry) => {
    const mutationId = releaseId;
    if (!mounted.current || activeReleaseId.current !== mutationId || getScopeSnapshot(mutationId).mutationToken) return;
    const mutationToken = beginScopeMutation(mutationId, "remove");
    if (!mutationToken) return;

    let feedback = null;
    let mutationStage = "history-check";
    try {
      const { data: execution, error: executionError } = await supabase
        .from("test_executions")
        .select("id")
        .eq("release_id", mutationId)
        .eq("test_case_id", scopeEntry.test_case_id)
        .limit(1)
        .maybeSingle();

      if (executionError) throw executionError;
      if (execution) {
        feedback = {
          type: "error",
          message: `${scopeEntry.test_cases?.tc_code ?? "Test Case"} tidak dapat dikeluarkan karena sudah memiliki Execution History.`,
        };
        return;
      }

      const confirmed = window.confirm(`Remove ${scopeEntry.test_cases?.tc_code ?? "this Test Case"} from this Release scope?`);
      if (!confirmed) return;

      mutationStage = "remove";
      const { data, error } = await supabase
        .from("release_test_cases")
        .delete()
        .eq("id", scopeEntry.id)
        .eq("release_id", mutationId)
        .eq("test_case_id", scopeEntry.test_case_id)
        .select("id, release_id, test_case_id")
        .maybeSingle();

      if (error) throw error;
      if (!data || data.id !== scopeEntry.id || data.release_id !== mutationId || data.test_case_id !== scopeEntry.test_case_id) {
        throw new Error("Relasi scope tidak ditemukan atau tidak berhasil dihapus.");
      }

      const refreshed = await refreshAfterMutation(mutationId);
      feedback = refreshed === false
        ? { type: "warning", message: "Relasi scope berhasil dihapus, tetapi daftar gagal diperbarui." }
        : { type: "success", message: `${scopeEntry.test_cases?.tc_code ?? "Test Case"} berhasil dikeluarkan dari scope Release.` };
    } catch (error) {
      feedback = {
        type: "error",
        message: mutationStage === "history-check"
          ? "Execution History tidak dapat diverifikasi. Relasi tidak dihapus; coba kembali setelah koneksi pulih."
          : getScopeMutationError(error, "remove"),
      };
    } finally {
      finishScopeMutation(mutationId, mutationToken, feedback);
    }
  };

  const snapshotFeedback = scopeState.feedback;

  return (
    <section className="space-y-5 rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
      <div>
        <p className="text-sm font-semibold text-[#6A7AB5]">Release Scope</p>
        <h2 className="mt-1 text-xl font-bold text-slate-900">Test Cases in this Release</h2>
        <p className="mt-1 text-sm text-slate-500">Manage included Test Cases. Execution History is preserved and prevents removal from scope.</p>
      </div>

      {snapshotFeedback && (
        <p role={snapshotFeedback.type === "error" ? "alert" : "status"} className={`rounded-lg border p-3 text-sm ${snapshotFeedback.type === "success" ? "border-green-200 bg-green-50 text-green-700" : snapshotFeedback.type === "warning" ? "border-[#DBA111]/30 bg-[#DBA111]/10 text-[#8A6500]" : "border-[#EE242C]/20 bg-[#EE242C]/5 text-[#EE242C]"}`}>
          {snapshotFeedback.message}
        </p>
      )}

      {loading ? (
        <div className="flex min-h-28 items-center justify-center"><p className="text-sm text-slate-500">Loading Release scope...</p></div>
      ) : loadError ? (
        <div className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-4">
          <p role="alert" className="text-sm text-[#EE242C]">{loadError}</p>
          <button type="button" onClick={() => fetchScope()} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Try again</button>
        </div>
      ) : (
        <>
          {refreshError && (
            <div className="rounded-lg border border-[#DBA111]/30 bg-[#DBA111]/10 p-4">
              <p role="alert" className="text-sm text-[#8A6500]">{refreshError}</p>
              <button type="button" onClick={() => fetchScope({ background: true })} className="mt-2 text-sm font-semibold text-[#034694] hover:underline">Refresh scope</button>
            </div>
          )}

          <ScopeTable
            title="Included Test Cases"
            description={`${includedCases.length} Test Case${includedCases.length === 1 ? "" : "s"} in this Release scope`}
            rows={includedCases}
            emptyMessage="No Test Cases are included in this Release yet."
            mutationBusy={mutationBusy}
            actionLabel={scopeState.mutationType === "remove" ? "Removing..." : "Remove"}
            onAction={handleRemove}
            getTestCase={(entry) => entry.test_cases}
          />

          <ScopeTable
            title="Available Test Cases"
            description={`${availableCases.length} Test Case${availableCases.length === 1 ? "" : "s"} available to add`}
            rows={availableCases}
            emptyMessage="All available Test Cases are already included in this Release."
            mutationBusy={mutationBusy}
            actionLabel={scopeState.mutationType === "add" ? "Adding..." : "Add"}
            onAction={handleAdd}
            getTestCase={(testCase) => testCase}
          />
        </>
      )}
    </section>
  );
}

function ScopeTable({ title, description, rows, emptyMessage, mutationBusy, actionLabel, onAction, getTestCase }) {
  return (
    <div className="overflow-hidden rounded-lg border border-[#D1D3D4]">
      <div className="border-b border-slate-100 px-4 py-3">
        <h3 className="font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 text-xs text-slate-500">{description}</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500">{emptyMessage}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[660px] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3">TC Code</th>
                <th scope="col" className="px-4 py-3">Title</th>
                <th scope="col" className="px-4 py-3">Module</th>
                <th scope="col" className="px-4 py-3">Priority</th>
                <th scope="col" className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => {
                const testCase = getTestCase(row);
                if (!testCase) return null;
                return (
                  <tr key={testCase.id}>
                    <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-800">{testCase.tc_code}</td>
                    <td className="max-w-sm px-4 py-3 text-slate-700">{testCase.title}</td>
                    <td className="px-4 py-3 text-slate-700">{testCase.modules?.name ?? "Module unavailable"}</td>
                    <td className="px-4 py-3"><span className="inline-flex rounded-full bg-[#DBA111]/10 px-2.5 py-1 text-xs font-semibold text-[#8A6500]">{testCase.priority}</span></td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => onAction(row)}
                        disabled={mutationBusy}
                        className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${title === "Included Test Cases" ? "border-[#D1D3D4] text-slate-700 hover:bg-slate-50" : "border-[#034694]/20 text-[#034694] hover:bg-[#034694]/5"}`}
                      >
                        {actionLabel}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ReleaseTestCaseScopeManager;
