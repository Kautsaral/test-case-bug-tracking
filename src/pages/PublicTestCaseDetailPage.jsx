import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import PublicLayout from "../layouts/PublicLayout";
import { supabase } from "../lib/supabase";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const executionStatuses = ["Passed", "Failed", "Blocked"];
const executionPageSize = 500;

function getExecutionCursor(execution) {
  return { executedAt: execution.executed_at, createdAt: execution.created_at, id: execution.id };
}

function applyExecutionCursor(query, cursor) {
  if (!cursor) return query;
  const { executedAt, createdAt, id } = cursor;
  return query.or(`executed_at.lt.${executedAt},and(executed_at.eq.${executedAt},created_at.lt.${createdAt}),and(executed_at.eq.${executedAt},created_at.eq.${createdAt},id.lt.${id})`);
}

function formatExecutionDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
}

function DetailField({ label, children }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </dt>
      <dd className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">
        {children}
      </dd>
    </div>
  );
}

function PublicTestCaseDetailPage() {
  const { id } = useParams();
  const [testCase, setTestCase] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [stateId, setStateId] = useState(null);
  const activeRequestId = useRef(0);
  const [executions, setExecutions] = useState([]);
  const [executionLoading, setExecutionLoading] = useState(true);
  const [executionError, setExecutionError] = useState("");
  const [executionStateId, setExecutionStateId] = useState(null);
  const [executionHasMore, setExecutionHasMore] = useState(false);
  const [executionLoadingMore, setExecutionLoadingMore] = useState(false);
  const [executionPageError, setExecutionPageError] = useState("");
  const activeExecutionRequestId = useRef(0);
  const executionCursor = useRef(null);
  const executionPageBusy = useRef(false);

  const fetchTestCase = useCallback(async () => {
    const requestId = ++activeRequestId.current;
    setStateId(id);
    setTestCase(null);
    setLoadError("");
    setNotFound(false);

    if (!uuidPattern.test(id ?? "")) {
      setLoading(false);
      setNotFound(true);
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("test_cases")
        .select(`
          id, tc_code, title, description, priority,
          pre_conditions, steps, expected_result, modules!inner(name)
        `)
        .eq("id", id)
        .eq("is_published", true)
        .eq("modules.is_published", true)
        .maybeSingle();

      if (requestId !== activeRequestId.current) return;
      if (error) throw error;

      if (!data) {
        setNotFound(true);
        return;
      }

      setTestCase(data);
    } catch (error) {
      if (requestId !== activeRequestId.current) return;
      console.error("Failed to load public Test Case detail:", error);
      setLoadError("Gagal memuat detail Test Case publik. Silakan coba kembali.");
    } finally {
      if (requestId === activeRequestId.current) {
        setLoading(false);
      }
    }
  }, [id]);

  const fetchPublicExecutions = useCallback(async () => {
    const requestId = ++activeExecutionRequestId.current;
    setExecutionStateId(id);
    setExecutions([]);
    setExecutionError("");
    setExecutionPageError("");
    setExecutionLoadingMore(false);
    setExecutionHasMore(false);
    executionCursor.current = null;
    executionPageBusy.current = false;

    if (!uuidPattern.test(id ?? "")) {
      setExecutionLoading(false);
      return;
    }

    setExecutionLoading(true);
    try {
      const query = applyExecutionCursor(
        supabase
          .from("test_executions")
          .select(`
            id, test_case_id, release_id, status, actual_result,
            execution_notes, executed_at, created_at,
            release_test_cases!execution_release_scope_fk!inner(
              releases!inner(application_name, version, is_published),
              test_cases!inner(id, is_published, modules!inner(is_published))
            )
          `)
          .eq("test_case_id", id)
          .eq("release_test_cases.releases.is_published", true)
          .eq("release_test_cases.test_cases.is_published", true)
          .eq("release_test_cases.test_cases.modules.is_published", true)
          .in("status", executionStatuses)
          .order("executed_at", { ascending: false })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false }),
        null,
      );
      const { data, error } = await query.limit(executionPageSize);
      if (requestId !== activeExecutionRequestId.current) return;
      if (error) throw error;
      const page = data ?? [];
      setExecutions(page);
      executionCursor.current = page.length ? getExecutionCursor(page[page.length - 1]) : null;
      setExecutionHasMore(page.length === executionPageSize);
    } catch (error) {
      if (requestId !== activeExecutionRequestId.current) return;
      console.error("Failed to load public Test Execution history:", error);
      setExecutionError("Gagal memuat Execution History publik. Silakan coba kembali.");
    } finally {
      if (requestId === activeExecutionRequestId.current) setExecutionLoading(false);
    }
  }, [id]);

  const loadMorePublicExecutions = useCallback(async () => {
    if (executionPageBusy.current || executionLoadingMore || !executionHasMore || !executionCursor.current) return;
    const requestId = activeExecutionRequestId.current;
    const cursor = executionCursor.current;
    executionPageBusy.current = true;
    setExecutionLoadingMore(true);
    setExecutionPageError("");
    try {
      const query = applyExecutionCursor(
        supabase
          .from("test_executions")
          .select(`
            id, test_case_id, release_id, status, actual_result,
            execution_notes, executed_at, created_at,
            release_test_cases!execution_release_scope_fk!inner(
              releases!inner(application_name, version, is_published),
              test_cases!inner(id, is_published, modules!inner(is_published))
            )
          `)
          .eq("test_case_id", id)
          .eq("release_test_cases.releases.is_published", true)
          .eq("release_test_cases.test_cases.is_published", true)
          .eq("release_test_cases.test_cases.modules.is_published", true)
          .in("status", executionStatuses)
          .order("executed_at", { ascending: false })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false }),
        cursor,
      );
      const { data, error } = await query.limit(executionPageSize);
      if (requestId !== activeExecutionRequestId.current) return;
      if (error) throw error;
      const page = data ?? [];
      setExecutions((current) => [...current, ...page]);
      if (page.length) executionCursor.current = getExecutionCursor(page[page.length - 1]);
      setExecutionHasMore(page.length === executionPageSize);
    } catch (error) {
      if (requestId !== activeExecutionRequestId.current) return;
      console.error("Failed to load next public Test Execution history page:", error);
      setExecutionPageError("Gagal memuat halaman berikutnya. Silakan coba kembali.");
    } finally {
      if (requestId === activeExecutionRequestId.current) {
        executionPageBusy.current = false;
        setExecutionLoadingMore(false);
      }
    }
  }, [executionHasMore, executionLoadingMore, id]);

  useEffect(() => {
    let effectIsActive = true;
    queueMicrotask(() => {
      if (effectIsActive) fetchTestCase();
    });

    return () => {
      effectIsActive = false;
      activeRequestId.current += 1;
    };
  }, [fetchTestCase]);

  useEffect(() => {
    let effectIsActive = true;
    queueMicrotask(() => {
      if (effectIsActive) fetchPublicExecutions();
    });

    return () => {
      effectIsActive = false;
      activeExecutionRequestId.current += 1;
    };
  }, [fetchPublicExecutions]);

  const isCurrentRouteState = stateId === id;

  return (
    <PublicLayout>
      <div className="mx-auto max-w-5xl space-y-6">
        <Link
          to="/test-cases"
          className="inline-flex items-center text-sm font-semibold text-[#034694] hover:underline"
        >
          ← Back to Test Cases
        </Link>

        {loading || !isCurrentRouteState ? (
          <section className="flex min-h-64 items-center justify-center rounded-xl border border-[#D1D3D4] bg-white">
            <p className="text-sm text-slate-500">Loading Test Case...</p>
          </section>
        ) : loadError ? (
          <section className="rounded-xl border border-[#EE242C]/20 bg-white p-5">
            <p role="alert" className="text-sm text-[#EE242C]">{loadError}</p>
            {uuidPattern.test(id ?? "") && (
              <button
                type="button"
                onClick={fetchTestCase}
                className="mt-3 text-sm font-semibold text-[#034694] hover:underline"
              >
                Try again
              </button>
            )}
          </section>
        ) : notFound ? (
          <section className="rounded-xl border border-[#D1D3D4] bg-white px-5 py-12 text-center">
            <h1 className="text-lg font-semibold text-slate-900">Test Case not available</h1>
            <p className="mt-2 text-sm text-slate-500">
              This Test Case does not exist or is not available for public viewing.
            </p>
          </section>
        ) : testCase ? (
          <>
            <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
              <p className="text-sm font-semibold text-[#6A7AB5]">{testCase.tc_code}</p>
              <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
                {testCase.title}
              </h1>
              <dl className="mt-7 grid gap-x-8 gap-y-6 sm:grid-cols-2">
                <DetailField label="Module">{testCase.modules?.name ?? "Module unavailable"}</DetailField>
                <DetailField label="Priority">
                  <span className="inline-flex rounded-full bg-[#DBA111]/10 px-2.5 py-1 text-xs font-semibold text-[#8A6500]">
                    {testCase.priority}
                  </span>
                </DetailField>
                <DetailField label="Description">
                  {testCase.description?.trim() || "No description provided."}
                </DetailField>
                <DetailField label="Pre-conditions">
                  {testCase.pre_conditions?.trim() || "No pre-conditions provided."}
                </DetailField>
              </dl>
            </section>

            <section className="rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
              <h2 className="text-lg font-semibold text-slate-900">Test Scenario</h2>
              <dl className="mt-6 space-y-6">
                <DetailField label="Steps">{testCase.steps}</DetailField>
                <DetailField label="Expected Result">{testCase.expected_result}</DetailField>
              </dl>
            </section>

            <section className="space-y-4 rounded-xl border border-[#D1D3D4] bg-white p-5 sm:p-7">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">Execution History</h2>
                <p className="mt-1 text-sm text-slate-500">Published executions for this Test Case.</p>
              </div>
              {executionLoading || executionStateId !== id ? (
                <p className="py-6 text-center text-sm text-slate-500">Loading Execution History...</p>
              ) : executionError ? (
                <div className="rounded-lg border border-[#EE242C]/20 bg-[#EE242C]/5 p-4">
                  <p role="alert" className="text-sm text-[#EE242C]">{executionError}</p>
                  <button type="button" onClick={fetchPublicExecutions} className="mt-3 text-sm font-semibold text-[#034694] hover:underline">Try again</button>
                </div>
              ) : executions.length === 0 ? (
                <p className="rounded-lg bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">No published executions are available for this Test Case.</p>
              ) : (
                <ol className="space-y-3">
                  {executions.map((execution) => (
                    <li key={execution.id} className="rounded-lg border border-[#D1D3D4] p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold text-slate-900">{execution.release_test_cases?.releases?.application_name} · Version {execution.release_test_cases?.releases?.version}</p>
                          <p className="mt-1 text-xs text-slate-500">Executed {formatExecutionDate(execution.executed_at)}</p>
                        </div>
                        <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${execution.status === "Passed" ? "bg-green-50 text-green-700" : execution.status === "Failed" ? "bg-[#EE242C]/10 text-[#EE242C]" : "bg-[#DBA111]/10 text-[#8A6500]"}`}>{execution.status}</span>
                      </div>
                      <div className="mt-4 space-y-3">
                        <DetailField label="Actual Result">{execution.actual_result}</DetailField>
                        {execution.execution_notes?.trim() && <DetailField label="Execution Notes">{execution.execution_notes}</DetailField>}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              {executionPageError && <div><p role="alert" className="text-sm text-[#EE242C]">{executionPageError}</p><button type="button" onClick={loadMorePublicExecutions} disabled={executionLoadingMore} className="mt-2 text-sm font-semibold text-[#034694] hover:underline">Retry next page</button></div>}
              {!executionError && !executionLoading && executionStateId === id && executionHasMore && <div className="text-center"><button type="button" onClick={loadMorePublicExecutions} disabled={executionLoadingMore} className="rounded-lg border border-[#034694]/20 px-4 py-2 text-sm font-semibold text-[#034694] disabled:opacity-50">{executionLoadingMore ? "Loading more..." : "Load more executions"}</button></div>}
            </section>
          </>
        ) : null}
      </div>
    </PublicLayout>
  );
}

export default PublicTestCaseDetailPage;
