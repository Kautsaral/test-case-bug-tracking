import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import PublicLayout from "../layouts/PublicLayout";
import { supabase } from "../lib/supabase";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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
          </>
        ) : null}
      </div>
    </PublicLayout>
  );
}

export default PublicTestCaseDetailPage;
